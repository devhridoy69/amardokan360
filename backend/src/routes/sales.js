'use strict';
const crypto=require('crypto');
const {q,one,tx}=require('../db');
const {requireAuth,requirePerm,requireAnyPerm,requireExcRet,resolveBranch,branchScope}=require('../middleware');
const {clean,reqId,id,notFound,bad,HttpError,audit,like,paging,pageOut,dateRange,
 ledger,customerDue,defaultAccountId,resolveAccountId,ledgerAccountId,
 moneyBranch,assertMoneyDeleteBranch,deleteCause,logDeleted}=require('../helpers');
const {can}=require('../permissions');
const {cents,taka}=require('../money');
const amountOf=(v,unit,baseC)=>unit==='%'?Math.round(baseC*(Number(v)||0)/100):cents(v);
async function loyalty(conn){
 const s=await one(`SELECT v FROM settings WHERE k='loyalty'`,[],conn).catch(()=>null);
 let cfg={enabled:true,money_amount:100,points:1,validity_days:365,expiry_date:null};
 if(s)try{cfg={...cfg,...JSON.parse(s.v)};}catch{}
 return cfg;}
async function buildLines(conn,branchId,items,isDraft,extraAvail={}){
 const merged=new Map();
 for(const it of items){const pid=reqId(it.product_id,'Product');
  const qty=Number(it.qty);if(!(qty>0)||qty>100000)throw bad('Invalid quantity');
  const cur=merged.get(pid)||{product_id:pid,qty:0,discount:it.discount,description:it.description};
  cur.qty+=qty;merged.set(pid,cur);}
 const lines=[];let subtotalC=0,costC=0;
 for(const it of [...merged.values()].sort((a,b)=>a.product_id-b.product_id)){
  const row=await one(`SELECT p.name,p.sell_price,p.buy_price,bs.qty,bs.discount
   FROM products p LEFT JOIN branch_stock bs
     ON bs.product_id=p.id AND bs.branch_id=?
   WHERE p.id=? AND p.status='active' FOR UPDATE`,[branchId,it.product_id],conn);
  if(!row)throw bad('A product is not available in this branch');
  if(Number(row.qty||0)+(extraAvail[it.product_id]||0)<it.qty){
   const available=Number(row.qty||0)+(extraAvail[it.product_id]||0);
   throw new HttpError(400,available<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
    available<=0
     ?`Out of stock: ${row.name} — available 0`
     :`Not enough stock for ${row.name} — available ${available}, requested ${it.qty}`,
    {product_id:it.product_id,product_name:row.name,available,requested:it.qty});}
  const discount=it.discount!==undefined?Number(it.discount):Number(row.discount||0);
  const maxDisc=cents(row.sell_price)-cents(row.buy_price);
  if(cents(discount)<0||cents(discount)>maxDisc)
   throw bad(`Discount for ${row.name} cannot take price below Purchase Price`);
  const priceC=cents(row.sell_price)-cents(discount);
  const lineC=Math.round(priceC*it.qty);
  lines.push({...it,name:row.name,rate:Number(row.sell_price),discount,
   price:taka(priceC),buy_price:Number(row.buy_price),line_total:taka(lineC)});
  subtotalC+=lineC;costC+=Math.round(cents(row.buy_price)*it.qty);}
 return{lines,subtotalC,costC};}
async function deductStock(conn,branchId,lines,sign=1){
 for(const l of lines)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
   VALUES(?,?,?,0) ON DUPLICATE KEY UPDATE qty=qty-VALUES(qty)`,
  [branchId,l.product_id,sign*l.qty],conn);}
// Draft reserve adjust: move branch_stock from old draft items to new lines.
async function adjustReserve(conn,oldBranch,oldItems,newBranch,newLines){
 const oldMap={},newMap={};
 for(const it of oldItems)oldMap[it.product_id]=(oldMap[it.product_id]||0)+Number(it.qty);
 for(const l of newLines)newMap[l.product_id]=(newMap[l.product_id]||0)+Number(l.qty);
 if(oldBranch===newBranch){
  for(const pid of new Set([...Object.keys(oldMap),...Object.keys(newMap)])){
   const diff=(newMap[pid]||0)-(oldMap[pid]||0);
   if(diff)await deductStock(conn,newBranch,[{product_id:Number(pid),qty:diff}],1);}
 }else{
  await deductStock(conn,oldBranch,Object.entries(oldMap).map(([pid,qty])=>({product_id:Number(pid),qty})),-1);
  await deductStock(conn,newBranch,newLines,1);}}
async function applyExtraToDue(conn,customerId,extraC,excludeInvoiceId){
 // Extra payment beyond bill: opening due first, then oldest invoice due.
 let left=extraC;
 const cust=await one(`SELECT opening_due FROM customers WHERE id=? FOR UPDATE`,[customerId],conn);
 const openPay=Math.min(left,cents(cust.opening_due));
 if(openPay>0){await q(`UPDATE customers SET opening_due=opening_due-? WHERE id=?`,
   [taka(openPay),customerId],conn);left-=openPay;}
 if(left>0){const invs=await q(`SELECT id,due FROM invoices WHERE customer_id=?
   AND status='completed' AND due>0 AND id!=? ORDER BY sale_date,id FOR UPDATE`,
   [customerId,excludeInvoiceId||0],conn);
  for(const inv of invs){if(left<=0)break;
   const pay=Math.min(left,cents(inv.due));
   await q(`UPDATE invoices SET payment=payment+?,due=due-? WHERE id=?`,
    [taka(pay),taka(pay),inv.id],conn);left-=pay;}}
 return extraC-left;}
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/sales/next-invoice',{preHandler:requirePerm('newinvoice','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const r=await one(`SELECT COALESCE(MAX(id),0)+1 next_id FROM invoices`);
  return{next_invoice_no:`INV-${1000+Number(r.next_id)}`};});
 const saleSchema={body:{type:'object',required:['items'],additionalProperties:true,properties:{
  branch_id:{type:'integer'},status:{type:'string',enum:['completed','draft']},
  customer_id:{type:['integer','null']},account_id:{type:['integer','null']},
  bill_discount:{type:'number',minimum:0},discount_value:{type:'number',minimum:0},
  discount_unit:{type:'string',enum:['tk','%']},vat:{type:'number',minimum:0},
  vat_percent:{type:'number',minimum:0,maximum:100},transport:{type:'number',minimum:0},
  transport_value:{type:'number',minimum:0},transport_unit:{type:'string',enum:['tk','%']},
  points_used:{type:'integer',minimum:0},payment:{type:'number',minimum:0},
  receive:{type:'number',minimum:0},
  items:{type:'array',minItems:1,maxItems:500,items:{type:'object',
   required:['product_id','qty'],additionalProperties:true,properties:{
   product_id:{type:'integer'},qty:{type:'number',exclusiveMinimum:0},
   discount:{type:'number',minimum:0}}}}}}};
 async function createSale(req,reply){
  const branchId=resolveBranch(req,req.body.branch_id,{required:true});
  const b=req.body;const isDraft=b.status==='draft';
  const saleDate=b.sale_date||new Date().toISOString().slice(0,10);
  const invoice=await tx(async conn=>{
   let customer=null,previousDue=0;
   if(b.customer_id){customer=await one(`SELECT * FROM customers WHERE id=? AND status='active' FOR UPDATE`,
     [b.customer_id],conn);
    if(!customer)throw bad('Selected customer not found');
    previousDue=await customerDue(customer.id,conn);}
   const pointsUsed=isDraft?0:(b.points_used||0);
   if(pointsUsed>0&&(!customer||pointsUsed>customer.points))
    throw bad('Customer does not have that many points');
   let resumeDraft=null,resumeItems=[];
   if(!isDraft&&b.draft_id){
    resumeDraft=await one(`SELECT * FROM invoices WHERE id=? AND status='draft' FOR UPDATE`,
     [reqId(b.draft_id,'Draft')],conn);
    if(!resumeDraft)throw bad('Draft not found');
    resolveBranch(req,resumeDraft.branch_id);
    if(req.user.role==='staff'&&Number(resumeDraft.created_by)!==Number(req.user.id))
     throw new HttpError(403,'FORBIDDEN','You can only complete your own draft');
    resumeItems=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[resumeDraft.id],conn);}
   const extraAvail={};
   if(resumeDraft&&resumeDraft.stock_reserved&&resumeDraft.branch_id===branchId)
    for(const it of resumeItems)extraAvail[it.product_id]=(extraAvail[it.product_id]||0)+Number(it.qty);
   const {lines,subtotalC,costC}=await buildLines(conn,branchId,b.items,isDraft,extraAvail);
   let billDiscountC=b.discount_value!==undefined
    ?amountOf(b.discount_value,b.discount_unit,subtotalC):cents(b.bill_discount||0);
   billDiscountC=Math.min(billDiscountC,Math.max(0,subtotalC-costC));
   const transportC=b.transport_value!==undefined
    ?amountOf(b.transport_value,b.transport_unit,subtotalC):cents(b.transport||0);
   const vatC=b.vat_percent!==undefined
    ?amountOf(b.vat_percent,'%',Math.max(0,subtotalC-billDiscountC)):cents(b.vat||0);
   const totalC=Math.max(0,subtotalC-billDiscountC+vatC+transportC-pointsUsed*100);
   let paymentC=isDraft?cents(b.payment||0):cents(b.payment??taka(totalC));
   const appliedC=Math.min(paymentC,totalC);
   const dueC=totalC-appliedC;
   if(!isDraft&&dueC>0&&!customer)throw bad('Walking customer cannot keep due — take full payment');
   if(!isDraft&&paymentC>totalC+cents(previousDue))
    throw bad(`Payment is too much: entered ৳${taka(paymentC).toFixed(2)}, but Total Bill ৳${taka(totalC).toFixed(2)} + Previous Due ৳${Number(previousDue).toFixed(2)} = maximum ৳${taka(totalC+cents(previousDue)).toFixed(2)} (extra ৳${taka(paymentC-totalC-cents(previousDue)).toFixed(2)}). Correct the payment and save again.`);
   const receiveC=cents(b.receive||0);
   const changeC=Math.max(0,receiveC-paymentC);
   const loy=await loyalty(conn);
   const pointsEarned=!isDraft&&customer&&loy.enabled&&loy.money_amount>0
    ?Math.floor(taka(totalC)/loy.money_amount)*loy.points:0;
   // Completed sale must have a valid active account (cash ledger sync);
   // a draft moves no money, so it may keep a null account when none exists,
   // but a supplied account is still validated.
   const accountId=isDraft&&!id(b.account_id)
    ?await defaultAccountId(conn,branchId)
    :await resolveAccountId(conn,b.account_id,branchId);
   // Draft creation reserves stock; completing a resumed draft only moves
   // the difference, so reserved qty is never deducted twice.
   if(isDraft)await deductStock(conn,branchId,lines,1);
   else if(resumeDraft){
    // Legacy draft (created before stock reserve) holds no reserve:
    // deduct the full sale qty instead of only the difference.
    if(resumeDraft.stock_reserved)
     await adjustReserve(conn,resumeDraft.branch_id,resumeItems,branchId,lines);
    else await deductStock(conn,branchId,lines,1);
    await q(`DELETE FROM invoice_items WHERE invoice_id=?`,[resumeDraft.id],conn);
    await q(`DELETE FROM invoices WHERE id=?`,[resumeDraft.id],conn);}
   else await deductStock(conn,branchId,lines,1);
   const r=await q(`INSERT INTO invoices(invoice_no,branch_id,customer_id,customer_name,
     customer_mobile,customer_address,created_by,account_id,subtotal,discount,vat,transport,
     total_bill,cost_total,payment,due,receive,change_amount,points_earned,points_used,
     previous_due,account,payment_method,customer_note,due_collection_date,sale_date,status,stock_reserved)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [`TMP-${crypto.randomBytes(10).toString('hex')}`,branchId,customer?.id||null,
     customer?.name||clean(b.customer_name,120)||'Walking Customer',
     customer?.mobile||clean(b.customer_mobile,30),customer?.address||clean(b.customer_address),
     req.user.id,accountId,taka(subtotalC),taka(billDiscountC),taka(vatC),taka(transportC),
     taka(totalC),taka(costC),taka(appliedC),taka(dueC),taka(receiveC),taka(changeC),
     pointsEarned,pointsUsed,previousDue,clean(b.account,60)||'cash',
     clean(b.payment_method,60)||'COD',clean(b.customer_note,500),
     b.due_collection_date||null,saleDate,isDraft?'draft':'completed',isDraft?1:0],conn);
   const invoiceNo=`INV-${1000+r.insertId}`;
   await q(`UPDATE invoices SET invoice_no=? WHERE id=?`,[invoiceNo,r.insertId],conn);
   for(const l of lines)await q(`INSERT INTO invoice_items(invoice_id,product_id,product_name,
     description,rate,discount,price,buy_price,qty,line_total) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [r.insertId,l.product_id,l.name,clean(l.description),l.rate,l.discount,l.price,
     l.buy_price,l.qty,l.line_total],conn);
   let customerPoints=customer?customer.points:0;
   if(customer&&!isDraft){
    if(paymentC>totalC)await applyExtraToDue(conn,customer.id,paymentC-totalC,r.insertId);
    customerPoints=customer.points-pointsUsed+pointsEarned;
    await q(`UPDATE customers SET points=? WHERE id=?`,[customerPoints,customer.id],conn);
    if(pointsEarned>0){const exp=loy.expiry_date||(loy.validity_days>0
      ?new Date(Date.now()+loy.validity_days*864e5).toISOString().slice(0,10):null);
     await q(`INSERT INTO point_lots(customer_id,invoice_id,points,remaining,expires_at)
       VALUES(?,?,?,?,?)`,[customer.id,r.insertId,pointsEarned,pointsEarned,exp],conn);
     await q(`INSERT INTO point_history(customer_id,type,points,balance,source,created_by)
       VALUES(?,?,?,?,?,?)`,[customer.id,'earned',pointsEarned,customerPoints,invoiceNo,req.user.id],conn);}}
   if(!isDraft)await ledger(conn,{accountId,branchId,type:'sale',amount:taka(paymentC),
     refType:'invoice',refId:r.insertId,date:saleDate,userId:req.user.id});
   return{id:r.insertId,invoice_no:invoiceNo,branch_id:branchId,
    status:isDraft?'draft':'completed',customer_id:customer?.id||null,
    customer_name:customer?.name||clean(b.customer_name,120)||'Walking Customer',
    customer_mobile:customer?.mobile||clean(b.customer_mobile,30)||'',
    customer_address:customer?.address||clean(b.customer_address)||'',
    subtotal:taka(subtotalC),discount:taka(billDiscountC),vat:taka(vatC),
    transport:taka(transportC),total_bill:taka(totalC),payment:taka(paymentC),
    due:taka(dueC),previous_due:previousDue,
    total_due:customer?await customerDue(customer.id,conn):taka(dueC),
    receive:taka(receiveC),change_amount:taka(changeC),points_earned:pointsEarned,
    points_used:pointsUsed,customer_points:customerPoints,account_id:accountId,
    account:clean(b.account,60)||'cash',payment_method:clean(b.payment_method,60)||'COD',
    sale_date:saleDate,items:lines,created_at:new Date().toISOString()};});
  await audit(req,isDraft?'Sale Draft':'Sale',invoice.invoice_no,branchId);
  reply.code(201);return{invoice};}
 app.post('/sales',{preHandler:requirePerm('newinvoice','create'),schema:saleSchema},createSale);
 app.post('/invoices',{preHandler:requirePerm('newinvoice','create'),schema:saleSchema},createSale);
 // Invoice list gate by status: deleted = Recycle Bin view only,
 // draft = Draft List view (staff: own drafts only), everything else =
 // Invoice List view. 'all' never leaks deleted, and draft rows inside
 // 'all' follow the same draft gate.
 app.get('/invoices',async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'i.branch_id');
  const p=paging(req.query);const where=[scope.sql];const args=[...scope.params];
  const status=req.query.status;
  const deny=()=>{throw new HttpError(403,'FORBIDDEN','Permission required — ask Admin');};
  const draftGate=()=>{
   if(!can(req.user,'draftlist','view'))deny();
   if(req.user.role==='staff'){where.push('i.created_by=?');args.push(req.user.id);}};
  if(status==='deleted'){
   if(!can(req.user,'recyclebin','view'))deny();
   where.push(`i.status='deleted'`);}
  else if(status==='draft'){draftGate();where.push(`i.status='draft'`);}
  else if(status==='all'){
   if(!can(req.user,'invoicelist','view'))deny();
   where.push(`i.status!='deleted'`);
   if(!can(req.user,'draftlist','view'))where.push(`i.status!='draft'`);
   else if(req.user.role==='staff'){
    where.push(`(i.status!='draft' OR i.created_by=?)`);args.push(req.user.id);}}
  else{
   if(!can(req.user,'invoicelist','view'))deny();
   where.push('i.status=?');
   args.push(['completed','returned'].includes(status)?status:'completed');}
  if(req.query.from||req.query.to){const{from,to}=dateRange(req.query);
   where.push('i.sale_date BETWEEN ? AND ?');args.push(from,to);}
  if(id(req.query.user_id)){where.push('i.created_by=?');args.push(id(req.query.user_id));}
  if(id(req.query.customer_id)){where.push('i.customer_id=?');args.push(id(req.query.customer_id));}
  if(req.query.search){where.push('(i.invoice_no LIKE ? OR i.customer_name LIKE ? OR i.customer_mobile LIKE ?)');
   const l=like(req.query.search);args.push(l,l,l);}
  const total=(await one(`SELECT COUNT(*) c FROM invoices i WHERE ${where.join(' AND ')}`,args)).c;
  const invoices=await q(`SELECT i.*,b.name branch_name,u.full_name created_by_name
   FROM invoices i JOIN branches b ON b.id=i.branch_id
   LEFT JOIN users u ON u.id=i.created_by
   WHERE ${where.join(' AND ')} ORDER BY i.id DESC LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return{invoices,...pageOut(invoices,total,p),data:undefined};});
 async function getInvoice(req,invoiceId,conn){
  const inv=await one(`SELECT i.*,b.name branch_name FROM invoices i
   JOIN branches b ON b.id=i.branch_id WHERE i.id=?`,[invoiceId],conn);
  if(!inv)throw notFound('Invoice not found');
  resolveBranch(req,inv.branch_id);return inv;}
 app.get('/invoices/:id',async req=>{
  const invoice=await getInvoice(req,reqId(req.params.id,'Invoice'));
  // Same status gate as the list: a deleted/draft invoice detail is
  // not readable with plain Invoice List view.
  const deny=()=>{throw new HttpError(403,'FORBIDDEN','Permission required — ask Admin');};
  if(invoice.status==='deleted'){
   if(!can(req.user,'recyclebin','view'))deny();}
  else if(invoice.status==='draft'){
   if(!can(req.user,'draftlist','view'))deny();
   if(req.user.role==='staff'&&Number(invoice.created_by)!==Number(req.user.id))
    throw new HttpError(403,'FORBIDDEN','You can only view your own draft');}
  else if(!can(req.user,'invoicelist','view'))deny();
  invoice.items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[invoice.id]);
  invoice.payments=await q(`SELECT * FROM invoice_payments WHERE invoice_id=? ORDER BY id`,[invoice.id]);
  return{invoice};});
 app.get('/drafts',{preHandler:requirePerm('draftlist','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'i.branch_id');
  const own=req.user.role==='staff'?` AND i.created_by=${Number(req.user.id)}`:'';
  const rows=await q(`SELECT i.*,u.full_name created_by_name FROM invoices i
   LEFT JOIN users u ON u.id=i.created_by
   WHERE i.status='draft' AND ${scope.sql}${own} ORDER BY i.id DESC LIMIT 200`,scope.params);
  return{data:rows,drafts:rows};});
 app.put('/drafts/:id',{preHandler:requirePerm('draftlist','edit'),schema:saleSchema},async req=>{
  const draftId=reqId(req.params.id,'Draft');const b=req.body;
  const out=await tx(async conn=>{
   const dr=await one(`SELECT * FROM invoices WHERE id=? AND status='draft' FOR UPDATE`,[draftId],conn);
   if(!dr)throw notFound('Draft not found');
   resolveBranch(req,dr.branch_id);
   if(req.user.role==='staff'&&Number(dr.created_by)!==Number(req.user.id))
    throw new HttpError(403,'FORBIDDEN','You can only edit your own draft');
   const branchId=resolveBranch(req,b.branch_id||dr.branch_id,{required:true});
   let customer=null;
   if(b.customer_id){customer=await one(`SELECT * FROM customers WHERE id=? AND status='active'`,[b.customer_id],conn);
    if(!customer)throw bad('Selected customer not found');}
   const oldItems=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[draftId],conn);
   const extraAvail={};
   if(dr.stock_reserved&&dr.branch_id===branchId)for(const it of oldItems)
    extraAvail[it.product_id]=(extraAvail[it.product_id]||0)+Number(it.qty);
   const {lines,subtotalC,costC}=await buildLines(conn,branchId,b.items,true,extraAvail);
   // Legacy draft holds no reserve yet: deduct full qty now and mark
   // reserved, so a later delete releases exactly what was taken.
   if(dr.stock_reserved)await adjustReserve(conn,dr.branch_id,oldItems,branchId,lines);
   else await deductStock(conn,branchId,lines,1);
   let billDiscountC=b.discount_value!==undefined
    ?amountOf(b.discount_value,b.discount_unit,subtotalC):cents(b.bill_discount||0);
   billDiscountC=Math.min(billDiscountC,Math.max(0,subtotalC-costC));
   const transportC=b.transport_value!==undefined
    ?amountOf(b.transport_value,b.transport_unit,subtotalC):cents(b.transport||0);
   const vatC=b.vat_percent!==undefined
    ?amountOf(b.vat_percent,'%',Math.max(0,subtotalC-billDiscountC)):cents(b.vat||0);
   const totalC=Math.max(0,subtotalC-billDiscountC+vatC+transportC);
   const paymentC=cents(b.payment||0),appliedC=Math.min(paymentC,totalC);
   const accountId=id(b.account_id)?await resolveAccountId(conn,b.account_id,branchId):dr.account_id;
   await q(`UPDATE invoices SET branch_id=?,customer_id=?,customer_name=?,customer_mobile=?,
     customer_address=?,account_id=?,subtotal=?,discount=?,vat=?,transport=?,total_bill=?,
     cost_total=?,payment=?,due=?,receive=?,change_amount=?,customer_note=?,
     due_collection_date=?,stock_reserved=1 WHERE id=?`,
    [branchId,customer?.id||null,customer?.name||clean(b.customer_name,120)||'Walking Customer',
     customer?.mobile||clean(b.customer_mobile,30),customer?.address||clean(b.customer_address),
     accountId,taka(subtotalC),taka(billDiscountC),taka(vatC),taka(transportC),taka(totalC),
     taka(costC),taka(appliedC),taka(totalC-appliedC),taka(cents(b.receive||0)),
     taka(Math.max(0,cents(b.receive||0)-paymentC)),clean(b.customer_note,500),
     b.due_collection_date||null,draftId],conn);
   await q(`DELETE FROM invoice_items WHERE invoice_id=?`,[draftId],conn);
   for(const l of lines)await q(`INSERT INTO invoice_items(invoice_id,product_id,product_name,
     description,rate,discount,price,buy_price,qty,line_total) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [draftId,l.product_id,l.name,clean(l.description),l.rate,l.discount,l.price,
     l.buy_price,l.qty,l.line_total],conn);
   return{id:draftId,invoice_no:dr.invoice_no,branch_id:branchId,total_bill:taka(totalC)};});
  await audit(req,'Sale Draft Update',out.invoice_no,out.branch_id);
  return{ok:true,...out};});
 app.delete('/drafts/:id',{preHandler:requirePerm('draftlist','delete')},async req=>{
  const inv=await getInvoice(req,reqId(req.params.id,'Draft'));
  if(inv.status!=='draft')throw bad('Only draft can be deleted here');
  if(req.user.role==='staff'&&Number(inv.created_by)!==Number(req.user.id))
   throw new HttpError(403,'FORBIDDEN','You can only delete your own draft');
  await tx(async conn=>{
   // Release only a reserve that was actually taken. Legacy drafts
   // (before stock reserve existed) must delete cleanly without
   // inflating branch stock.
   if(inv.stock_reserved){const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[inv.id],conn);
    await deductStock(conn,inv.branch_id,items.map(it=>({product_id:it.product_id,qty:Number(it.qty)})),-1);}
   await q(`DELETE FROM invoice_items WHERE invoice_id=?`,[inv.id],conn);
   await q(`DELETE FROM invoices WHERE id=?`,[inv.id],conn);});
  await audit(req,'Draft Delete',inv.invoice_no,inv.branch_id);return{ok:true};});
 app.post('/invoices/:id/return',{preHandler:requireExcRet('return')},async req=>{
  const invId=reqId(req.params.id,'Invoice');
  const out=await tx(async conn=>{
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');
   resolveBranch(req,inv.branch_id);
   if(inv.status!=='completed')throw bad('Only completed invoice can be returned');
   const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[invId],conn);
   for(const it of items){const back=Number(it.qty)-Number(it.returned_qty);
    if(back>0)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
      VALUES(?,?,?,0) ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)`,
     [inv.branch_id,it.product_id,back],conn);
    await q(`UPDATE invoice_items SET returned_qty=qty WHERE id=?`,[it.id],conn);}
   const refund=Number(inv.payment);
   await q(`UPDATE invoices SET status='returned',return_date=CURDATE(),returned_by=?,
     returned_amount=total_bill,due=0 WHERE id=?`,[req.user.id,invId],conn);
   await ledger(conn,{accountId:await ledgerAccountId(conn,inv.account_id,inv.branch_id),
    branchId:inv.branch_id,type:'sale_return',
    amount:-refund,refType:'invoice',refId:invId,userId:req.user.id});
   if(inv.customer_id)await q(`UPDATE customers SET points=GREATEST(0,points-?+?)
     WHERE id=?`,[inv.points_earned,inv.points_used,inv.customer_id],conn);
   return{invoice_no:inv.invoice_no,refund,due_cancelled:Number(inv.due)};});
  await audit(req,'Sale Return',out.invoice_no);return{ok:true,...out};});
 app.post('/invoices/:id/exchange',{preHandler:requireExcRet('exchange')},async req=>{
  const invId=reqId(req.params.id,'Invoice');
  const returned=Array.isArray(req.body.returned_items)?req.body.returned_items:[];
  const newItems=Array.isArray(req.body.new_items)?req.body.new_items:[];
  if(!returned.length)throw bad('Select returned product');
  if(!newItems.length)
   throw bad('Add a new product to exchange.');
  const out=await tx(async conn=>{
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');
   resolveBranch(req,inv.branch_id);
   if(inv.status!=='completed')throw bad('Only completed invoice can be exchanged');
   // Remaining line value before this exchange (net of earlier returns).
   const beforeItems=await q(`SELECT * FROM invoice_items WHERE invoice_id=? FOR UPDATE`,
    [invId],conn);
   const lineOldC=beforeItems.reduce((a,it)=>a+Math.round(
    cents(it.price)*(Number(it.qty)-Number(it.returned_qty))),0);
   const buyOldC=beforeItems.reduce((a,it)=>a+Math.round(
    cents(it.buy_price)*(Number(it.qty)-Number(it.returned_qty))),0);
   let returnedC=0,returnedCostC=0;
   const wantRet={};
   for(const r of returned){const pid=reqId(r.product_id,'Product');
    const qty=Number(r.qty);if(!(qty>0))throw bad('Invalid return quantity');
    wantRet[pid]=(wantRet[pid]||0)+qty;}
   for(const pid of Object.keys(wantRet).map(Number).sort((a,b)=>a-b)){
    // A product can appear on several lines (original + earlier exchange);
    // consume return qty across lines oldest first.
    let qtyLeft=wantRet[pid];const rows=beforeItems.filter(it=>it.product_id===pid);
    if(!rows.length)throw bad('Returned product is not in this invoice');
    const left=rows.reduce((a,it)=>a+Number(it.qty)-Number(it.returned_qty),0);
    if(qtyLeft>left+0.0001)
     throw bad(`Return quantity exceeds sold quantity for ${rows[0].product_name}`);
    for(const it of rows){if(qtyLeft<=0)break;
     const take=Math.min(qtyLeft,Number(it.qty)-Number(it.returned_qty));
     if(take<=0)continue;qtyLeft-=take;
     returnedC+=Math.round(cents(it.price)*take);
     returnedCostC+=Math.round(cents(it.buy_price)*take);
     await q(`UPDATE invoice_items SET returned_qty=returned_qty+? WHERE id=?`,[take,it.id],conn);}
    await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES(?,?,?,0)
      ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)`,[inv.branch_id,pid,wantRet[pid]],conn);}
   let newC=0,newCostC=0;let lines=[];
   if(newItems.length){const built=await buildLines(conn,inv.branch_id,newItems,false);
    lines=built.lines;newC=built.subtotalC;newCostC=built.costC;
    await deductStock(conn,inv.branch_id,lines,1);
    for(const l of lines)await q(`INSERT INTO invoice_items(invoice_id,product_id,product_name,
      description,rate,discount,price,buy_price,qty,line_total) VALUES(?,?,?,?,?,?,?,?,?,?)`,
     [invId,l.product_id,l.name,clean(l.description),l.rate,l.discount,l.price,l.buy_price,l.qty,l.line_total],conn);}
   // Same net-invoice model as the screen/receipt (excTotals): bill
   // discount and VAT scale with the remaining line value, transport and
   // points used stay fixed. Diff is new bill minus old bill, so refund /
   // extra / due / profit match what the customer was shown.
   const lineNewC=Math.max(0,lineOldC-returnedC+newC);
   const costC=Math.max(0,buyOldC-returnedCostC+newCostC);
   let discountC=lineOldC>0?Math.round(cents(inv.discount)*lineNewC/lineOldC):0;
   discountC=Math.min(discountC,Math.max(0,lineNewC-costC));
   const vatC=lineOldC>0?Math.round(cents(inv.vat)*lineNewC/lineOldC):0;
   const billCalcC=Math.max(0,lineNewC-discountC+cents(inv.transport)+vatC
    -(inv.points_used||0)*100);
   // Anchor to the invoice total (same as screen excTotals): diff is only
   // this exchange's delta vs the no-change baseline, so an earlier
   // exchange's returned value never re-enters the difference.
   const discountOldC=Math.min(cents(inv.discount),
    Math.max(0,lineOldC-buyOldC));
   const billBaseC=Math.max(0,lineOldC-discountOldC+cents(inv.transport)
    +cents(inv.vat)-(inv.points_used||0)*100);
   const diffC=billCalcC-billBaseC;
   const totalC=Math.max(0,cents(inv.total_bill)+diffC);
   let paymentC=cents(inv.payment);let refundC=0,extraC=0;
   // Settlement is automatic: due invoice adjusts due, paid invoice cash.
   const settleMode=cents(inv.due)>0?'due':'cash';
   if(settleMode!=='due'){
    if(diffC<0){refundC=Math.min(-diffC,paymentC);paymentC-=refundC;}
    if(diffC>0){extraC=diffC;paymentC+=extraC;}}
   else if(totalC<paymentC){refundC=paymentC-totalC;paymentC-=refundC;}
   const dueC=Math.max(0,totalC-paymentC);
   if(dueC>0&&!inv.customer_id)throw bad('Walking customer cannot keep due');
   const loy=await loyalty(conn);
   const pointsEarned=inv.customer_id&&loy.enabled&&loy.money_amount>0
    ?Math.floor(taka(totalC)/loy.money_amount)*loy.points:0;
   await q(`UPDATE invoices SET subtotal=?,discount=?,vat=?,total_bill=?,
     cost_total=?,payment=?,due=?,points_earned=?,
     returned_amount=returned_amount+?,return_date=CURDATE(),returned_by=? WHERE id=?`,
    [taka(lineNewC),taka(discountC),taka(vatC),taka(totalC),taka(costC),
     taka(paymentC),taka(dueC),pointsEarned,taka(returnedC),req.user.id,invId],conn);
   if(inv.customer_id&&pointsEarned!==inv.points_earned)
    await q(`UPDATE customers SET points=GREATEST(0,points+?) WHERE id=?`,
     [pointsEarned-inv.points_earned,inv.customer_id],conn);
   if(refundC||extraC){
    const exchAccountId=await ledgerAccountId(conn,inv.account_id,inv.branch_id);
    if(refundC)await ledger(conn,{accountId:exchAccountId,branchId:inv.branch_id,
     type:'exchange_refund',amount:-taka(refundC),refType:'invoice',refId:invId,userId:req.user.id});
    if(extraC)await ledger(conn,{accountId:exchAccountId,branchId:inv.branch_id,
     type:'exchange_payment',amount:taka(extraC),refType:'invoice',refId:invId,userId:req.user.id});}
   return{invoice_no:inv.invoice_no,settle:settleMode,returned:taka(returnedC),new_value:taka(newC),
    difference:taka(diffC),refund:taka(refundC),extra_paid:taka(extraC),
    total_bill:taka(totalC),due:taka(dueC)};});
  await audit(req,'Exchange',out.invoice_no);
  return{ok:true,...out};});
 app.delete('/invoices/:id',{preHandler:requirePerm('invoicelist','delete')},async req=>{
  const invId=reqId(req.params.id,'Invoice');const cause=deleteCause(req);
  await tx(async conn=>{
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');resolveBranch(req,inv.branch_id);
   if(inv.status==='deleted')throw bad('Invoice already deleted');
   // Only a completed invoice holds stock/cash/points to reverse. A draft
   // never moved anything and a returned invoice was already refunded and
   // restocked by the return, so deleting those changes status only.
   // deleted_from_status remembers the exact status for restore.
   if(inv.status==='draft'&&inv.stock_reserved){
    const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[invId],conn);
    await deductStock(conn,inv.branch_id,items.map(it=>({product_id:it.product_id,qty:Number(it.qty)})),-1);}
   if(inv.status==='completed'){
    const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[invId],conn);
    for(const it of items){const back=Number(it.qty)-Number(it.returned_qty);
     if(back>0)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
       VALUES(?,?,?,0) ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)`,
      [inv.branch_id,it.product_id,back],conn);}
    await ledger(conn,{accountId:await ledgerAccountId(conn,inv.account_id,inv.branch_id),
     branchId:inv.branch_id,type:'invoice_delete',
     amount:-Number(inv.payment),refType:'invoice',refId:invId,userId:req.user.id});
    if(inv.customer_id)await q(`UPDATE customers SET points=GREATEST(0,points-?+?) WHERE id=?`,
     [inv.points_earned,inv.points_used,inv.customer_id],conn);}
   await q(`UPDATE invoices SET status='deleted',deleted_from_status=? WHERE id=?`,
    [inv.status,invId],conn);
   await logDeleted(conn,req,{branchId:inv.branch_id,
    type:Number(inv.due)>0?'due_invoice':'invoice',recordId:invId,
    recordNo:inv.invoice_no,party:inv.customer_name,amount:inv.total_bill,
    due:inv.due,cause,
    detail:`Invoice ${inv.invoice_no} (${inv.status}) — total ${inv.total_bill}, paid ${inv.payment}, due ${inv.due}, date ${inv.sale_date||''}`});});
  await audit(req,'Invoice Delete',String(invId));return{ok:true};});
 app.delete('/invoices/:id/permanent',{preHandler:requirePerm('recyclebin','delete')},
  async req=>{
  const invId=reqId(req.params.id,'Invoice');const cause=deleteCause(req);
  await tx(async conn=>{
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');resolveBranch(req,inv.branch_id);
   if(inv.status!=='deleted')
    throw bad('Only a deleted invoice in the Recycle Bin can be deleted permanently');
   // Stock/cash/points were already reversed by the first delete;
   // permanent delete only removes the record itself.
   await q(`DELETE FROM invoice_payments WHERE invoice_id=?`,[invId],conn);
   await q(`DELETE FROM invoice_items WHERE invoice_id=?`,[invId],conn);
   await q(`DELETE FROM invoices WHERE id=?`,[invId],conn);
   await logDeleted(conn,req,{branchId:inv.branch_id,type:'invoice_permanent',
    recordId:invId,recordNo:inv.invoice_no,party:inv.customer_name,
    amount:inv.total_bill,due:inv.due,cause,
    detail:`Invoice ${inv.invoice_no} permanently deleted from Recycle Bin — total ${inv.total_bill}, paid ${inv.payment}, due ${inv.due}`});});
  await audit(req,'Invoice Permanent Delete',String(invId));return{ok:true};});
 app.post('/invoices/:id/restore',{preHandler:requirePerm('recyclebin','delete')},async req=>{
  const invId=reqId(req.params.id,'Invoice');
  const restoredStatus=await tx(async conn=>{
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');resolveBranch(req,inv.branch_id);
   if(inv.status!=='deleted')throw bad('Only deleted invoice can be restored');
   const prev=inv.deleted_from_status;
   // Deleted before status tracking existed: the pre-delete status is
   // unknown, and guessing 'completed' could resurrect a returned/draft
   // invoice as a sale and double-count cash. Block it; the invoice
   // stays deleted and its stock/cash already match that state.
   if(!['completed','draft','returned'].includes(prev))
    throw bad('This invoice was deleted before restore status tracking, so it cannot be restored safely — ask Admin to check it manually');
   if(prev==='completed'){
    // Reverse exactly what delete reversed: stock out, cash in, points.
    const items=await q(`SELECT ii.*,bs.qty stock FROM invoice_items ii
      LEFT JOIN branch_stock bs ON bs.branch_id=? AND bs.product_id=ii.product_id
      WHERE ii.invoice_id=? ORDER BY ii.product_id FOR UPDATE`,[inv.branch_id,invId],conn);
    for(const it of items){const need=Number(it.qty)-Number(it.returned_qty);
     if(need>0&&Number(it.stock||0)<need)throw bad(`Not enough stock to restore ${it.product_name}`);}
    for(const it of items){const need=Number(it.qty)-Number(it.returned_qty);
     if(need>0)await q(`UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,
      [need,inv.branch_id,it.product_id],conn);}
    await ledger(conn,{accountId:await ledgerAccountId(conn,inv.account_id,inv.branch_id),
     branchId:inv.branch_id,type:'invoice_restore',
     amount:Number(inv.payment),refType:'invoice',refId:invId,userId:req.user.id});
    if(inv.customer_id)await q(`UPDATE customers SET points=GREATEST(0,points+?-?) WHERE id=?`,
     [inv.points_earned,inv.points_used,inv.customer_id],conn);}
   if(prev==='draft'){
    const items=await q(`SELECT ii.*,bs.qty stock FROM invoice_items ii
      LEFT JOIN branch_stock bs ON bs.branch_id=? AND bs.product_id=ii.product_id
      WHERE ii.invoice_id=? ORDER BY ii.product_id FOR UPDATE`,[inv.branch_id,invId],conn);
    for(const it of items)if(Number(it.stock||0)<Number(it.qty))
     throw bad(`Not enough stock to restore draft ${it.product_name}`);
    await deductStock(conn,inv.branch_id,items.map(it=>({product_id:it.product_id,qty:Number(it.qty)})),1);
    await q(`UPDATE invoices SET stock_reserved=1 WHERE id=?`,[invId],conn);}
   // Returned restore is status-only: no stock, cash or points move,
   // so a returned invoice can never become a completed sale again.
   await q(`UPDATE invoices SET status=?,deleted_from_status=NULL WHERE id=?`,
    [prev,invId],conn);
   return prev;});
  await audit(req,'Invoice Restore',String(invId));
  return{ok:true,status:restoredStatus};});
 // Due collection: allocate opening -> oldest invoice, ledger sync.
 app.post('/collections',{preHandler:requireAnyPerm([['customerdue','create'],['customerlist','create']])},async(req,reply)=>{
  const customerId=reqId(req.body.customer_id,'Customer');
  const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Collection amount required');
  const branchId=await moneyBranch(req,req.body.branch_id,[req.body.account_id]);
  const date=req.body.date||new Date().toISOString().slice(0,10);
  const out=await tx(async conn=>{
   const cust=await one(`SELECT * FROM customers WHERE id=? FOR UPDATE`,[customerId],conn);
   if(!cust)throw notFound('Customer not found');
   const due=await customerDue(customerId,conn);
   if(amountC>cents(due))throw bad(`Collection cannot exceed customer due ${due}`);
   const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
   const r=await q(`INSERT INTO collections(customer_id,branch_id,account_id,amount,
     collection_date,note,created_by,previous_due,remaining_due)
     VALUES(?,?,?,?,?,?,?,?,?)`,
    [customerId,branchId,accountId,taka(amountC),date,clean(req.body.note),req.user.id,
     due,taka(cents(due)-amountC)],conn);
   let left=amountC;
   const openPay=Math.min(left,cents(cust.opening_due));
   if(openPay>0){await q(`UPDATE customers SET opening_due=opening_due-? WHERE id=?`,
     [taka(openPay),customerId],conn);left-=openPay;}
   if(left>0){const invs=await q(`SELECT id,due FROM invoices WHERE customer_id=?
     AND status='completed' AND due>0 ORDER BY sale_date,id FOR UPDATE`,[customerId],conn);
    for(const inv of invs){if(left<=0)break;const pay=Math.min(left,cents(inv.due));
     await q(`UPDATE invoices SET payment=payment+?,due=due-? WHERE id=?`,
      [taka(pay),taka(pay),inv.id],conn);
     await q(`INSERT INTO invoice_payments(invoice_id,collection_id,amount) VALUES(?,?,?)`,
      [inv.id,r.insertId,taka(pay)],conn);left-=pay;}}
   await ledger(conn,{accountId,branchId,type:'collection',amount:taka(amountC),
    refType:'collection',refId:r.insertId,date,userId:req.user.id});
   return{id:r.insertId,amount:taka(amountC),current_due:await customerDue(customerId,conn)};});
  await audit(req,'Collection',String(customerId),branchId);reply.code(201);return out;});
 app.delete('/collections/:id',{preHandler:requirePerm('customerdue','delete')},
  async req=>{
  const colId=reqId(req.params.id,'Collection');const cause=deleteCause(req);
  await tx(async conn=>{
   const col=await one(`SELECT c.*,cu.name customer_name FROM collections c
    LEFT JOIN customers cu ON cu.id=c.customer_id WHERE c.id=? FOR UPDATE`,[colId],conn);
   if(!col)throw notFound('Collection not found');
   assertMoneyDeleteBranch(req,col.branch_id);
   const allocs=await q(`SELECT ip.*,i.status FROM invoice_payments ip
     JOIN invoices i ON i.id=ip.invoice_id WHERE ip.collection_id=? FOR UPDATE`,
    [colId],conn);
   if(allocs.some(a=>a.status!=='completed'))
    throw bad('This collection is applied to a returned/deleted invoice — it cannot be deleted');
   let allocatedC=0;
   for(const a of allocs){allocatedC+=cents(a.amount);
    await q(`UPDATE invoices SET payment=payment-?,due=due+? WHERE id=?`,
     [a.amount,a.amount,a.invoice_id],conn);}
   const openingBackC=cents(col.amount)-allocatedC;
   if(openingBackC>0)await q(
    `UPDATE customers SET opening_due=opening_due+? WHERE id=?`,
    [taka(openingBackC),col.customer_id],conn);
   await ledger(conn,{accountId:await ledgerAccountId(conn,col.account_id,col.branch_id),
    branchId:col.branch_id,type:'collection_delete',amount:-Number(col.amount),
    refType:'collection',refId:colId,userId:req.user.id});
   await q(`DELETE FROM invoice_payments WHERE collection_id=?`,[colId],conn);
   await q(`DELETE FROM collections WHERE id=?`,[colId],conn);
   await logDeleted(conn,req,{branchId:col.branch_id,type:'due_collection',
    recordId:colId,recordNo:'COL-'+colId,party:col.customer_name,
    amount:col.amount,due:col.remaining_due,cause,
    detail:`Due collection ${col.amount} from ${col.customer_name||'customer'} on ${col.collection_date||''} — previous due ${col.previous_due??''}, remaining due ${col.remaining_due??''}`});});
  await audit(req,'Collection Delete',String(colId));return{ok:true};});
 app.get('/collections',{preHandler:requireAnyPerm([['customerdue','view'],['todaysdue','view'],['customerlist','view']])},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'c.branch_id');
  const p=paging(req.query);
  const rows=await q(`SELECT c.*,cu.name customer_name,cu.mobile customer_mobile,
    u.full_name created_by_name FROM collections c
    JOIN customers cu ON cu.id=c.customer_id LEFT JOIN users u ON u.id=c.created_by
    WHERE ${scope.sql} ORDER BY c.id DESC LIMIT ? OFFSET ?`,[...scope.params,p.limit,p.offset]);
  return{data:rows,collections:rows};});
};
