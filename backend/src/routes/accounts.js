'use strict';
const crypto=require('crypto');
const {q,one,tx}=require('../db');
const {requireAuth,requirePerm,requireAnyPerm,resolveBranch,branchScope}=require('../middleware');
const {clean,reqStr,reqId,id,notFound,bad,forbidden,audit,like,paging,pageOut,dateRange,
 ledger,supplierDue,resolveAccountId,ledgerAccountId,
 moneyBranch,assertMoneyDeleteBranch,deleteCause,logDeleted}=require('../helpers');
const {cents,taka}=require('../money');
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 // Purchase: stock in, supplier due, ledger out — one transaction.
 app.post('/purchases',{preHandler:requirePerm('purchase','create')},async(req,reply)=>{
  const branchId=resolveBranch(req,req.body.branch_id,{required:true});
  const b=req.body;if(!Array.isArray(b.items)||!b.items.length)throw bad('Purchase items required');
  const date=/^\d{4}-\d{2}-\d{2}$/.test(b.purchase_date||'')?b.purchase_date:new Date().toISOString().slice(0,10);
  const out=await tx(async conn=>{
   let supplier=null;
   if(b.supplier_id){supplier=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,[b.supplier_id],conn);
    if(!supplier)throw bad('Supplier not found');}
   let subtotalC=0;const lines=[];
   for(const it of b.items){const pid=reqId(it.product_id,'Product');
    const qty=Number(it.qty);if(!(qty>0))throw bad('Invalid quantity');
    const p=await one(`SELECT * FROM products WHERE id=? FOR UPDATE`,[pid],conn);
    if(!p)throw bad('Product not found');
    const buy=it.buy_price!==undefined?Number(it.buy_price):Number(p.buy_price);
    const sell=it.sell_price!==undefined?Number(it.sell_price):Number(p.sell_price);
    if(!(buy>=0)||!(sell>=0))throw bad(`Invalid price for ${p.name}`);
    if(cents(sell)<cents(buy))throw bad(`Sales Price cannot be less than Purchase Price for ${p.name}`);
    const itemDiscount=it.discount!==undefined?Number(it.discount):0;
    if(!(itemDiscount>=0)||cents(itemDiscount)>cents(sell)-cents(buy))
     throw bad(`Discount cannot take Sell Price below Purchase Price for ${p.name} — maximum discount is ${taka(cents(sell)-cents(buy))}`);
    subtotalC+=Math.round(cents(buy)*qty);
    lines.push({product_id:pid,name:p.name,buy_price:buy,sell_price:sell,qty,
     discount:itemDiscount,note:clean(it.note,255)||null,
     total_buy_price:taka(Math.round(cents(buy)*qty)),
     total_sell_price:taka(Math.round(cents(sell)*qty)),
     line_total:taka(Math.round(cents(buy)*qty))});}
   const discountC=Math.min(cents(b.discount||0),subtotalC);
   const totalC=Math.max(0,subtotalC-discountC+cents(b.vat||0)+cents(b.transport||0));
   const paymentC=cents(b.payment??0); // empty payment = full supplier due
   if(paymentC<0||paymentC>totalC+(supplier?cents(await supplierDue(supplier.id,conn)):0))
    throw bad('Payment cannot exceed purchase total + supplier due');
   const appliedC=Math.min(paymentC,totalC);const dueC=totalC-appliedC;
   if(dueC>0&&!supplier)throw bad('Select supplier for due purchase');
   const accountId=await resolveAccountId(conn,b.account_id,branchId);
   const prevDue=supplier?await supplierDue(supplier.id,conn):0;
   const dueDate=/^\d{4}-\d{2}-\d{2}$/.test(b.due_collection_date||'')?b.due_collection_date:null;
   const r=await q(`INSERT INTO purchases(purchase_no,challan_no,supplier_note,
     due_collection_date,expense_category,purchase_group,previous_due,branch_id,supplier_id,supplier_name,
     account_id,subtotal,discount,vat,transport,total_amount,payment,due,purchase_date,status,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [`TMP-${crypto.randomBytes(8).toString('hex')}`,clean(b.challan_no,40)||null,
     clean(b.supplier_note,255)||null,dueDate,clean(b.expense_category,80)||null,clean(b.purchase_group,80)||null,prevDue,
     branchId,supplier?.id||null,
     supplier?.company_name||clean(b.supplier_name,160),accountId,taka(subtotalC),
     taka(discountC),b.vat||0,b.transport||0,taka(totalC),taka(appliedC),taka(dueC),
     date,'completed',req.user.id],conn);
   const purchaseNo=`PUR-${1000+r.insertId}`;
   const challanNo=clean(b.challan_no,40)||`CH-${1000+r.insertId}`;
   await q(`UPDATE purchases SET purchase_no=?,challan_no=? WHERE id=?`,
     [purchaseNo,challanNo,r.insertId],conn);
   for(const l of lines){
    await q(`INSERT INTO purchase_items(purchase_id,product_id,product_name,buy_price,sell_price,qty,discount,note,line_total)
      VALUES(?,?,?,?,?,?,?,?,?)`,[r.insertId,l.product_id,l.name,l.buy_price,l.sell_price,l.qty,l.discount,l.note,l.line_total],conn);
    await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES(?,?,?,?)
      ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty),discount=VALUES(discount)`,[branchId,l.product_id,l.qty,l.discount],conn);
    await q(`UPDATE products SET buy_price=?,sell_price=? WHERE id=?`,
     [l.buy_price,l.sell_price,l.product_id],conn);
    // Master price changed: no branch discount may take final below buy.
    await q(`UPDATE branch_stock SET discount=LEAST(discount,?) WHERE product_id=?`,
     [taka(Math.max(0,cents(l.sell_price)-cents(l.buy_price))),l.product_id],conn);}
   if(supplier&&paymentC>totalC){ // extra pays old supplier due, oldest first
    let left=paymentC-totalC;
    const openPay=Math.min(left,cents(supplier.opening_due));
    if(openPay>0){await q(`UPDATE suppliers SET opening_due=opening_due-? WHERE id=?`,
      [taka(openPay),supplier.id],conn);left-=openPay;}
    if(left>0){const olds=await q(`SELECT id,due FROM purchases WHERE supplier_id=?
      AND status='completed' AND due>0 AND id!=? ORDER BY purchase_date,id FOR UPDATE`,
      [supplier.id,r.insertId],conn);
     for(const o of olds){if(left<=0)break;const pay=Math.min(left,cents(o.due));
      await q(`UPDATE purchases SET payment=payment+?,due=due-? WHERE id=?`,
       [taka(pay),taka(pay),o.id],conn);left-=pay;}}}
   await ledger(conn,{accountId,branchId,type:'purchase',amount:-taka(paymentC),
    refType:'purchase',refId:r.insertId,date,userId:req.user.id});
   return{id:r.insertId,purchase_no:purchaseNo,challan_no:challanNo,previous_due:prevDue,total_amount:taka(totalC),
    payment:taka(paymentC),due:taka(dueC),items:lines};});
  await audit(req,'Purchase',out.purchase_no,branchId);reply.code(201);return{ok:true,...out};});
 // Purchase edit price sync: row Buy/Sell updates product master everywhere
 // (list/POS/barcode/reports/stock value/profit read master), branch
 // discounts clamp to the new margin, purchase totals/due recompute.
 app.put('/purchases/:id/prices',{preHandler:requireAnyPerm(
  [['purchase','edit'],['purchaseinvoicelist','edit']])},async req=>{
  const pid=reqId(req.params.id,'Purchase');
  const items=Array.isArray(req.body.items)?req.body.items:[];
  if(!items.length)throw bad('Purchase items required');
  const out=await tx(async conn=>{
   const pur=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,[pid],conn);
   if(!pur)throw notFound('Purchase not found');
   resolveBranch(req,pur.branch_id);
   if(pur.status==='deleted')throw bad('Purchase already deleted');
   for(const it of items){
    const prodId=reqId(it.product_id,'Product');
    const row=await one(`SELECT pi.id,p.name FROM purchase_items pi
     JOIN products p ON p.id=pi.product_id
     WHERE pi.purchase_id=? AND pi.product_id=? FOR UPDATE`,[pid,prodId],conn);
    if(!row)throw bad('Product is not in this purchase');
    const buy=Number(it.buy_price),sell=Number(it.sell_price);
    const disc=Number(it.discount||0);
    if(!(buy>=0)||!(sell>=0))throw bad(`Invalid price for ${row.name}`);
    if(cents(sell)<cents(buy))
     throw bad(`Sales Price cannot be less than Purchase Price for ${row.name}`);
    if(!(disc>=0)||cents(disc)>cents(sell)-cents(buy))
     throw bad(`Discount cannot take Sell Price below Purchase Price for ${row.name}`);
    await q(`UPDATE purchase_items SET buy_price=?,sell_price=?,discount=?,
     line_total=ROUND(?*qty,2) WHERE id=?`,[buy,sell,disc,buy,row.id],conn);
    await q(`UPDATE products SET buy_price=?,sell_price=? WHERE id=?`,
     [buy,sell,prodId],conn);
    await q(`UPDATE branch_stock SET discount=LEAST(discount,?) WHERE product_id=?`,
     [taka(Math.max(0,cents(sell)-cents(buy))),prodId],conn);
    await q(`UPDATE branch_stock SET discount=? WHERE branch_id=? AND product_id=?`,
     [disc,pur.branch_id,prodId],conn);}
   const sub=await one(`SELECT COALESCE(SUM(line_total),0) s FROM purchase_items
    WHERE purchase_id=?`,[pid],conn);
   const totalC=Math.max(0,cents(sub.s)-cents(pur.discount)
    +cents(pur.vat)+cents(pur.transport));
   const dueC=Math.max(0,totalC-cents(pur.payment));
   await q(`UPDATE purchases SET subtotal=?,total_amount=?,due=? WHERE id=?`,
    [taka(cents(sub.s)),taka(totalC),taka(dueC),pid],conn);
   return{id:pid,total_amount:taka(totalC),due:taka(dueC)};});
  await audit(req,'Purchase Price Sync',String(pid));return{ok:true,...out};});
 app.get('/purchases',{preHandler:requirePerm('purchaseinvoicelist','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'p.branch_id');
  const p=paging(req.query);const where=[scope.sql,`p.status!='deleted'`];const args=[...scope.params];
  if(req.query.from||req.query.to){const{from,to}=dateRange(req.query);
   where.push('p.purchase_date BETWEEN ? AND ?');args.push(from,to);}
  if(id(req.query.supplier_id)){where.push('p.supplier_id=?');args.push(id(req.query.supplier_id));}
  if(req.query.search){where.push('(p.purchase_no LIKE ? OR p.supplier_name LIKE ?)');
   const l=like(req.query.search);args.push(l,l);}
  const total=(await one(`SELECT COUNT(*) c FROM purchases p WHERE ${where.join(' AND ')}`,args)).c;
  const rows=await q(`SELECT p.*,b.name branch_name,u.full_name created_by_name
   FROM purchases p JOIN branches b ON b.id=p.branch_id
   LEFT JOIN users u ON u.id=p.created_by
   WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return{...pageOut(rows,total,p),purchases:rows};});
 app.get('/purchases/:id',{preHandler:requirePerm('purchaseinvoicelist','view')},async req=>{
  const purchase=await one(`SELECT p.*,b.name branch_name FROM purchases p
   JOIN branches b ON b.id=p.branch_id WHERE p.id=?`,[reqId(req.params.id,'Purchase')]);
  if(!purchase)throw notFound('Purchase not found');
  resolveBranch(req,purchase.branch_id);
  purchase.items=await q(`SELECT * FROM purchase_items WHERE purchase_id=?`,[purchase.id]);
  return{purchase};});
 app.delete('/purchases/:id',{preHandler:requirePerm('purchaseinvoicelist','delete')},async req=>{
  const pid=reqId(req.params.id,'Purchase');const cause=deleteCause(req);
  await tx(async conn=>{
   const p=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,[pid],conn);
   if(!p)throw notFound('Purchase not found');resolveBranch(req,p.branch_id);
   if(p.status==='deleted')throw bad('Purchase already deleted');
   if(p.status==='returned')throw bad('Fully returned purchase cannot be deleted');
   const items=await q(`SELECT * FROM purchase_items WHERE purchase_id=?`,[pid],conn);
   for(const it of items){
    // Only the not-yet-returned remainder is still in stock; returned qty
    // was already deducted by the return, deducting it again loses stock.
    const remain=Number(it.qty)-Number(it.returned_qty||0);
    if(remain<=0)continue;
    const st=await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
     [p.branch_id,it.product_id],conn);
    if(!st||Number(st.qty)<remain)
     throw bad(`Stock already sold, cannot delete purchase of ${it.product_name}`);
    await q(`UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,
     [remain,p.branch_id,it.product_id],conn);}
   await q(`UPDATE purchases SET status='deleted' WHERE id=?`,[pid],conn);
   await ledger(conn,{accountId:await ledgerAccountId(conn,p.account_id,p.branch_id),
    branchId:p.branch_id,type:'purchase_delete',
    amount:Number(p.payment),refType:'purchase',refId:pid,userId:req.user.id});
   await logDeleted(conn,req,{branchId:p.branch_id,type:'purchase',recordId:pid,
    recordNo:p.purchase_no,party:p.supplier_name,amount:p.total_amount,due:p.due,cause,
    detail:`Purchase ${p.purchase_no} — total ${p.total_amount}, paid ${p.payment}, due ${p.due}, date ${p.purchase_date||''}`});});
  await audit(req,'Purchase Delete',String(pid));return{ok:true};});
 app.post('/purchases/:id/return',{preHandler:requirePerm('purchaseinvoicelist','edit')},async req=>{
  const pid=reqId(req.params.id,'Purchase');
  const reqItems=Array.isArray(req.body.items)?req.body.items:[];
  if(!reqItems.length)throw bad('Return items required');
  const out=await tx(async conn=>{
   const pur=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,[pid],conn);
   if(!pur)throw notFound('Purchase not found');
   resolveBranch(req,pur.branch_id);
   if(pur.status!=='completed')throw bad('Only completed purchase can be returned');
   const items=await q(`SELECT * FROM purchase_items WHERE purchase_id=? FOR UPDATE`,[pid],conn);
   const byProduct={};items.forEach(it=>{byProduct[it.product_id]=it});
   // aggregate duplicate lines, validate against purchased-returned and branch stock
   const want={};
   for(const r of reqItems){const prodId=reqId(r.product_id,'Product');
    const qty=Number(r.qty);if(!(qty>0))throw bad('Invalid return quantity');
    want[prodId]=(want[prodId]||0)+qty;}
   let retSubtotalC=0;const lines=[];
   for(const prodId of Object.keys(want).map(Number).sort((a,b)=>a-b)){
    const it=byProduct[prodId];
    if(!it)throw bad('Returned product is not in this purchase');
    const qty=want[prodId];
    const left=Number(it.qty)-Number(it.returned_qty||0);
    if(qty>left+0.0001)
     throw bad(`Return quantity exceeds purchased quantity for ${it.product_name}`);
    const st=await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
     [pur.branch_id,prodId],conn);
    if(!st||Number(st.qty)<qty-0.0001)
     throw bad(`Stock already sold: ${it.product_name} — branch stock ${st?Number(st.qty):0}`);
    retSubtotalC+=Math.round(cents(it.buy_price)*qty);
    lines.push({it,qty});}
   const subtotalC=cents(pur.subtotal),totalC=cents(pur.total_amount);
   for(const l of lines){
    await q(`UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,
     [l.qty,pur.branch_id,l.it.product_id],conn);
    await q(`UPDATE purchase_items SET returned_qty=returned_qty+? WHERE id=?`,
     [l.qty,l.it.id],conn);l.it.returned_qty=Number(l.it.returned_qty||0)+l.qty;}
   const fullyReturned=items.every(it=>Number(it.returned_qty||0)>=Number(it.qty)-0.0001);
   // Scale every money component (discount/VAT/transport) by the share of
   // goods remaining, so a full return refunds the whole bill incl.
   // VAT/transport and partial returns stay proportional. Remaining
   // components are the base, so repeated partial returns compose.
   const newSubtotalC=Math.max(0,subtotalC-retSubtotalC);
   const share=subtotalC>0?newSubtotalC/subtotalC:0;
   const newDiscountC=fullyReturned?0:Math.round(cents(pur.discount)*share);
   const newVatC=fullyReturned?0:Math.round(cents(pur.vat)*share);
   const newTransportC=fullyReturned?0:Math.round(cents(pur.transport)*share);
   const newTotalC=fullyReturned?0:Math.max(0,
    newSubtotalC-newDiscountC+newVatC+newTransportC);
   const retValueC=Math.max(0,totalC-newTotalC);
   let paymentC=cents(pur.payment);
   const refundC=Math.max(0,paymentC-newTotalC);paymentC-=refundC;
   const dueC=Math.max(0,newTotalC-paymentC);
   await q(`UPDATE purchases SET subtotal=?,discount=?,vat=?,transport=?,
     total_amount=?,payment=?,due=?,
     returned_amount=returned_amount+?,return_date=CURDATE(),status=? WHERE id=?`,
    [taka(fullyReturned?0:newSubtotalC),taka(newDiscountC),taka(newVatC),
     taka(newTransportC),taka(newTotalC),taka(paymentC),taka(dueC),
     taka(retValueC),fullyReturned?'returned':'completed',pid],conn);
   if(refundC>0)await ledger(conn,{accountId:await ledgerAccountId(conn,pur.account_id,pur.branch_id),
    branchId:pur.branch_id,
    type:'purchase_return',amount:taka(refundC),refType:'purchase',refId:pid,
    userId:req.user.id});
   return{purchase_no:pur.purchase_no,returned:taka(retValueC),refund:taka(refundC),
    total_amount:taka(newTotalC),payment:taka(paymentC),due:taka(dueC),
    status:fullyReturned?'returned':'completed',
    supplier_due:pur.supplier_id?await supplierDue(pur.supplier_id,conn):dueC};});
  await audit(req,'Purchase Return',out.purchase_no);return{ok:true,...out};});
 app.post('/supplier-payments',{preHandler:requirePerm('supplierpayment','create')},async(req,reply)=>{
  const supplierId=reqId(req.body.supplier_id,'Supplier');
  const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Payment amount required');
  const branchId=await moneyBranch(req,req.body.branch_id,[req.body.account_id]);
  const date=req.body.date||new Date().toISOString().slice(0,10);
  const out=await tx(async conn=>{
   const s=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,[supplierId],conn);
   if(!s)throw notFound('Supplier not found');
   const due=await supplierDue(supplierId,conn);
   if(amountC>cents(due))throw bad(`Payment cannot exceed supplier due ${due}`);
   const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
   const r=await q(`INSERT INTO supplier_payments(supplier_id,branch_id,account_id,purchase_id,
     amount,payment_date,note,created_by) VALUES(?,?,?,?,?,?,?,?)`,
    [supplierId,branchId,accountId,id(req.body.purchase_id),taka(amountC),date,
     clean(req.body.note),req.user.id],conn);
   let left=amountC;
   const openPay=Math.min(left,cents(s.opening_due));
   if(openPay>0){await q(`UPDATE suppliers SET opening_due=opening_due-? WHERE id=?`,
     [taka(openPay),supplierId],conn);left-=openPay;}
   if(left>0){const olds=await q(`SELECT id,due FROM purchases WHERE supplier_id=?
     AND status='completed' AND due>0 ORDER BY purchase_date,id FOR UPDATE`,[supplierId],conn);
    for(const o of olds){if(left<=0)break;const pay=Math.min(left,cents(o.due));
     await q(`UPDATE purchases SET payment=payment+?,due=due-? WHERE id=?`,
      [taka(pay),taka(pay),o.id],conn);left-=pay;}}
   await ledger(conn,{accountId,branchId,type:'supplier_payment',amount:-taka(amountC),
    refType:'supplier_payment',refId:r.insertId,date,userId:req.user.id});
   return{id:r.insertId,amount:taka(amountC),current_due:await supplierDue(supplierId,conn)};});
  await audit(req,'Supplier Payment',String(supplierId),branchId);reply.code(201);return out;});
 app.get('/supplier-payments',{preHandler:requirePerm('supplierpayment','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'sp.branch_id');
  const rows=await q(`SELECT sp.*,s.company_name supplier_name,u.full_name created_by_name
   FROM supplier_payments sp JOIN suppliers s ON s.id=sp.supplier_id
   LEFT JOIN users u ON u.id=sp.created_by WHERE ${scope.sql}
   ORDER BY sp.id DESC LIMIT 200`,scope.params);
  return{data:rows};});
 // Account visibility scope: own assigned branch accounts + global
 // (branch_id NULL) accounts; Admin without a branch filter sees all.
 // Ledger/balance sums follow the same branch scope so a global
 // account's balance never reveals other branches' cash movement.
 function accountScope(req){
  if(req.branchId)return{
   acc:{sql:`(a.branch_id=? OR a.branch_id IS NULL)`,params:[req.branchId]},
   led:{sql:`l.branch_id=?`,params:[req.branchId]}};
  if(req.user.role==='admin')return{
   acc:{sql:'1=1',params:[]},led:{sql:'1=1',params:[]}};
  if(!req.user.branch_ids.length)return{
   acc:{sql:`a.branch_id IS NULL`,params:[]},led:{sql:'1=0',params:[]}};
  const ph=req.user.branch_ids.map(()=>'?').join(',');
  return{acc:{sql:`(a.branch_id IN (${ph}) OR a.branch_id IS NULL)`,
    params:[...req.user.branch_ids]},
   led:{sql:`l.branch_id IN (${ph})`,params:[...req.user.branch_ids]}};}
 // Entity gate for account edit/delete: branch account = assigned
 // branch only; global account = Admin only (it serves every branch).
 function assertAccountEntity(req,cur){
  if(cur.branch_id)resolveBranch(req,cur.branch_id);
  else if(req.user.role!=='admin')
   throw forbidden('Only Admin can edit or delete a global account');}
 // Accounts + balance from opening + ledger (single source)
 app.get('/accounts',{preHandler:requirePerm('newaccount','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const scope=accountScope(req);
  const rows=await q(`SELECT a.*,a.opening_balance+COALESCE((SELECT SUM(l.amount)
    FROM cash_ledger l WHERE l.account_id=a.id AND l.type NOT IN ('advance_booking','advance_refund') AND ${scope.led.sql}),0) balance
   FROM accounts a WHERE a.status='active' AND ${scope.acc.sql} ORDER BY a.id`,
   [...scope.led.params,...scope.acc.params]);
  return{data:rows,accounts:rows};});
 app.post('/accounts',{preHandler:requirePerm('newaccount','create')},async(req,reply)=>{
  // A branch account can only be created for an assigned branch;
  // no branch_id keeps the existing global-account design.
  const branchId=req.body.branch_id!=null&&req.body.branch_id!==''
   ?resolveBranch(req,req.body.branch_id,{required:true}):null;
  try{const r=await q(`INSERT INTO accounts(name,type,opening_balance,branch_id) VALUES(?,?,?,?)`,
    [reqStr(req.body.name,'Account name',100),clean(req.body.type,40)||'cash',
     Number(req.body.opening_balance)||0,branchId]);
   await audit(req,'Account Create',req.body.name,branchId);reply.code(201);return{id:r.insertId};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw bad('Account name already exists');throw e;}});
 app.put('/accounts/:id',{preHandler:requirePerm('newaccount','edit')},async req=>{
  const aid=reqId(req.params.id,'Account');
  const cur=await one(`SELECT * FROM accounts WHERE id=?`,[aid]);
  if(!cur)throw notFound('Account not found');
  assertAccountEntity(req,cur);
  await q(`UPDATE accounts SET name=?,type=?,status=? WHERE id=?`,
   [clean(req.body.name,100)||cur.name,clean(req.body.type,40)||cur.type,
    req.body.status||cur.status,aid]);
  await audit(req,'Account Update',cur.name,cur.branch_id);return{ok:true};});
 app.delete('/accounts/:id',{preHandler:requirePerm('newaccount','delete')},async req=>{
  const aid=reqId(req.params.id,'Account');
  const cur=await one(`SELECT * FROM accounts WHERE id=?`,[aid]);
  if(!cur)throw notFound('Account not found');
  assertAccountEntity(req,cur);
  const bal=await one(`SELECT ?+COALESCE((SELECT SUM(amount) FROM cash_ledger
    WHERE account_id=? AND type NOT IN ('advance_booking','advance_refund')),0) balance`,[Number(cur.opening_balance)||0,aid]);
  if(Math.abs(Number(bal.balance))>0.004)
   throw bad(`This account has a balance of ৳${Number(bal.balance).toFixed(2)} — it cannot be deleted`);
  await q(`UPDATE accounts SET status='inactive' WHERE id=?`,[aid]);
  await audit(req,'Account Delete',String(aid),cur.branch_id);return{ok:true};});
 app.post('/expenses',{preHandler:requirePerm('expense','create')},async(req,reply)=>{
  const branchId=await moneyBranch(req,req.body.branch_id,[req.body.account_id]);
  const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Expense amount required');
  const date=req.body.date||new Date().toISOString().slice(0,10);
  const out=await tx(async conn=>{
   const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
   const r=await q(`INSERT INTO expenses(branch_id,account_id,title,category,subcategory,
     amount,expense_date,created_by) VALUES(?,?,?,?,?,?,?,?)`,
    [branchId,accountId,reqStr(req.body.title,'Expense title',160),
     clean(req.body.category,80),clean(req.body.subcategory,80),taka(amountC),date,req.user.id],conn);
   await ledger(conn,{accountId,branchId,type:'expense',amount:-taka(amountC),
    refType:'expense',refId:r.insertId,date,userId:req.user.id});
   return{id:r.insertId};});
  await audit(req,'Expense',req.body.title,branchId);reply.code(201);return out;});
 app.get('/expenses',{preHandler:requirePerm('expense','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'e.branch_id');
  const p=paging(req.query);const where=[scope.sql,`e.status='active'`];const args=[...scope.params];
  if(req.query.from||req.query.to){const{from,to}=dateRange(req.query);
   where.push('e.expense_date BETWEEN ? AND ?');args.push(from,to);}
  const total=(await one(`SELECT COUNT(*) c FROM expenses e WHERE ${where.join(' AND ')}`,args)).c;
  const rows=await q(`SELECT e.*,b.name branch_name,u.full_name created_by_name
   FROM expenses e LEFT JOIN branches b ON b.id=e.branch_id
   LEFT JOIN users u ON u.id=e.created_by
   WHERE ${where.join(' AND ')} ORDER BY e.id DESC LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return{...pageOut(rows,total,p),expenses:rows};});
 app.delete('/expenses/:id',{preHandler:requirePerm('expense','delete')},async req=>{
  const eid=reqId(req.params.id,'Expense');const cause=deleteCause(req);
  await tx(async conn=>{
   const e=await one(`SELECT * FROM expenses WHERE id=? FOR UPDATE`,[eid],conn);
   if(!e||e.status==='deleted')throw notFound('Expense not found');
   assertMoneyDeleteBranch(req,e.branch_id);
   await q(`UPDATE expenses SET status='deleted' WHERE id=?`,[eid],conn);
   await ledger(conn,{accountId:await ledgerAccountId(conn,e.account_id,e.branch_id),
    branchId:e.branch_id,type:'expense_delete',
    amount:Number(e.amount),refType:'expense',refId:eid,userId:req.user.id});
   await logDeleted(conn,req,{branchId:e.branch_id,type:'expense',recordId:eid,
    recordNo:'EXP-'+eid,party:e.category||e.title,amount:e.amount,cause,
    detail:`Expense ${e.title}${e.category?' ('+e.category+')':''} — ${e.amount}, date ${e.expense_date||''}`});});
  await audit(req,'Expense Delete',String(eid));return{ok:true};});
 app.post('/transfers',{preHandler:requirePerm('transfer','create')},async(req,reply)=>{
  const fromId=reqId(req.body.from_account_id,'From account');
  const toId=reqId(req.body.to_account_id,'To account');
  if(fromId===toId)throw bad('From and To account cannot be same');
  const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Transfer amount required');
  const branchId=await moneyBranch(req,req.body.branch_id,[fromId,toId]);
  const date=req.body.date||new Date().toISOString().slice(0,10);
  const out=await tx(async conn=>{
   // Both sides must be active accounts, otherwise one ledger leg would
   // land on a dead account and balances would silently desync.
   await resolveAccountId(conn,fromId,branchId);
   await resolveAccountId(conn,toId,branchId);
   const r=await q(`INSERT INTO transfers(from_account_id,to_account_id,branch_id,amount,
     transfer_date,note,created_by) VALUES(?,?,?,?,?,?,?)`,
    [fromId,toId,branchId,taka(amountC),date,clean(req.body.note),req.user.id],conn);
   await ledger(conn,{accountId:fromId,branchId,type:'transfer_out',amount:-taka(amountC),
    refType:'transfer',refId:r.insertId,date,userId:req.user.id});
   await ledger(conn,{accountId:toId,branchId,type:'transfer_in',amount:taka(amountC),
    refType:'transfer',refId:r.insertId,date,userId:req.user.id});
   return{id:r.insertId};});
  await audit(req,'Transfer',String(amountC/100),branchId);reply.code(201);return out;});
 app.delete('/supplier-payments/:id',{preHandler:requirePerm('supplierpayment','delete')},
  async req=>{
  const spid=reqId(req.params.id,'Supplier payment');const cause=deleteCause(req);
  await tx(async conn=>{
   const sp=await one(`SELECT sp.*,s.company_name supplier_name FROM supplier_payments sp
    LEFT JOIN suppliers s ON s.id=sp.supplier_id WHERE sp.id=? FOR UPDATE`,[spid],conn);
   if(!sp)throw notFound('Supplier payment not found');
   assertMoneyDeleteBranch(req,sp.branch_id);
   // Reverse the allocation: due goes back to completed purchases
   // (newest first), remainder back to supplier opening due. Total
   // supplier due + cash ledger net exactly to before the payment.
   let left=cents(sp.amount);
   const olds=await q(`SELECT id,payment FROM purchases WHERE supplier_id=?
     AND status='completed' AND payment>0 ORDER BY purchase_date DESC,id DESC
     FOR UPDATE`,[sp.supplier_id],conn);
   for(const o of olds){if(left<=0)break;
    const back=Math.min(left,cents(o.payment));
    await q(`UPDATE purchases SET payment=payment-?,due=due+? WHERE id=?`,
     [taka(back),taka(back),o.id],conn);left-=back;}
   if(left>0)await q(`UPDATE suppliers SET opening_due=opening_due+? WHERE id=?`,
    [taka(left),sp.supplier_id],conn);
   await ledger(conn,{accountId:await ledgerAccountId(conn,sp.account_id,sp.branch_id),
    branchId:sp.branch_id,type:'supplier_payment_delete',amount:Number(sp.amount),
    refType:'supplier_payment',refId:spid,userId:req.user.id});
   await q(`DELETE FROM supplier_payments WHERE id=?`,[spid],conn);
   await logDeleted(conn,req,{branchId:sp.branch_id,type:'supplier_payment',
    recordId:spid,recordNo:'SP-'+spid,party:sp.supplier_name,amount:sp.amount,cause,
    detail:`Supplier payment ${sp.amount} to ${sp.supplier_name||'supplier'} on ${sp.payment_date||''}`});});
  await audit(req,'Supplier Payment Delete',String(spid));return{ok:true};});
 app.delete('/transfers/:id',{preHandler:requirePerm('transfer','delete')},async req=>{
  const tid=reqId(req.params.id,'Transfer');const cause=deleteCause(req);
  await tx(async conn=>{
   const t=await one(`SELECT t.*,fa.name from_name,ta.name to_name FROM transfers t
    LEFT JOIN accounts fa ON fa.id=t.from_account_id
    LEFT JOIN accounts ta ON ta.id=t.to_account_id WHERE t.id=? FOR UPDATE`,[tid],conn);
   if(!t)throw notFound('Transfer not found');
   assertMoneyDeleteBranch(req,t.branch_id);
   await ledger(conn,{accountId:t.from_account_id,branchId:t.branch_id,
    type:'transfer_delete',amount:Number(t.amount),refType:'transfer',
    refId:tid,userId:req.user.id});
   await ledger(conn,{accountId:t.to_account_id,branchId:t.branch_id,
    type:'transfer_delete',amount:-Number(t.amount),refType:'transfer',
    refId:tid,userId:req.user.id});
   await q(`DELETE FROM transfers WHERE id=?`,[tid],conn);
   await logDeleted(conn,req,{branchId:t.branch_id,type:'transfer',recordId:tid,
    recordNo:'TR-'+tid,party:`${t.from_name||''} to ${t.to_name||''}`,
    amount:t.amount,cause,
    detail:`Transfer ${t.amount} from ${t.from_name||'account'} to ${t.to_name||'account'} on ${t.transfer_date||''}`});});
  await audit(req,'Transfer Delete',String(tid));return{ok:true};});
 app.get('/statement',{preHandler:requirePerm('statement','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'l.branch_id');
  const{from,to}=dateRange(req.query);const p=paging(req.query);
  const where=[`l.entry_date BETWEEN ? AND ?`,scope.sql,`l.type NOT IN ('advance_booking','advance_refund')`]; // advance isolationconst args=[from,to,...scope.params];
  const accountId=id(req.query.account_id);
  if(accountId){
   // Filtering by another branch's account is not allowed; global ok.
   const acc=await one(`SELECT branch_id FROM accounts WHERE id=?`,[accountId]);
   if(!acc)throw notFound('Account not found');
   if(acc.branch_id&&((req.branchId&&Number(acc.branch_id)!==Number(req.branchId))
     ||(req.user.role!=='admin'
       &&!req.user.branch_ids.includes(Number(acc.branch_id)))))
    throw forbidden('You can only access your assigned branch');
   where.push('l.account_id=?');args.push(accountId);}
  // Opening balance follows the exact same branch scope as the rows:
  // opening_balance of in-scope accounts (own branch + global; the
  // filtered account even if inactive) plus in-scope ledger before
  // `from`. Other branches' cash never enters the opening figure.
  const accScope=accountScope(req);
  const ledScope=branchScope(req,'l2.branch_id');
  const opening=await one(`SELECT COALESCE(SUM(a.opening_balance),0)+
    COALESCE((SELECT SUM(l2.amount) FROM cash_ledger l2
      WHERE l2.type NOT IN ('advance_booking','advance_refund') AND l2.entry_date<? AND ${ledScope.sql}
      ${accountId?'AND l2.account_id=?':''}),0) bal
   FROM accounts a WHERE ${accountId?'a.id=?':`a.status='active' AND ${accScope.acc.sql}`}`,
   accountId?[from,...ledScope.params,accountId,accountId]
    :[from,...ledScope.params,...accScope.acc.params]);
  const rows=await q(`SELECT l.*,a.name account_name,b.name branch_name,u.full_name created_by_name
   FROM cash_ledger l JOIN accounts a ON a.id=l.account_id
   LEFT JOIN branches b ON b.id=l.branch_id LEFT JOIN users u ON u.id=l.created_by
   WHERE ${where.join(' AND ')} ORDER BY l.entry_date,l.id LIMIT ? OFFSET ?`,
   [...args,p.limit,p.offset]);
  let bal=cents(opening.bal);
  for(const r of rows){bal+=cents(r.amount);r.running_balance=taka(bal);}
  const totals=await one(`SELECT COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) total_in,
    COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) total_out
   FROM cash_ledger l WHERE ${where.join(' AND ')}`,args);
  return{from,to,opening_balance:taka(cents(opening.bal)),...totals,
   closing_balance:taka(cents(opening.bal)+cents(totals.total_in)-cents(totals.total_out)),
   data:rows};});
};
