'use strict';
const {dhakaToday}=require('../dhaka-date');
const crypto=require('crypto');
const {q,one,tx}=require('../db');
const {requireAuth,requirePerm,requireAnyPerm,resolveBranch,branchScope,newEntityBranch,assertEntityBranch}=require('../middleware');
const {clean,reqStr,reqId,id,notFound,bad,forbidden,audit,like,paging,pageOut,dateRange,
 ledger,supplierDue,resolveAccountId,ledgerAccountId,
 moneyBranch,assertMoneyDeleteBranch,deleteCause,logDeleted}=require('../helpers');
const {cents,taka}=require('../money');
const {can}=require('../permissions');
const canSeeCost=u=>u.role==='superadmin'||can(u,'costprice','view');
const {idemBegin,idemComplete}=require('../idempotency');
const {assertDatesOpen}=require('../locked');
const {allocateSupplier,reverseAllocations,allocRows,supplierBranchDueC}=require('../allocations');
const {addBranchStock,addWarehouseStock,capRackAssignments,warehouseQty}=require('../stock-location');
async function purchaseWarehouse(conn,warehouseId,branchId){
 if(!warehouseId)return null;
 const w=await one(`SELECT * FROM warehouses WHERE id=? AND status='active' FOR UPDATE`,[warehouseId],conn);
 if(!w)throw bad('Warehouse not found');
 if(Number(w.branch_id)!==Number(branchId))throw bad('Warehouse does not belong to the selected branch');
 return w;}
// Purchase money fields: negative discount/VAT/transport is rejected
// outright (never clamped into an inflated/deflated supplier due).
function purchaseMoneyC(b,pur){
 const pick=(k,def)=>b[k]!==undefined?b[k]:def;
 const out={};
 for(const [k,label] of [['discount','Discount'],['vat','VAT'],['transport','Transport']]){
  const v=pick(k,pur?pur[k]:0);
  const n=Number(v==null||v==='' ?0:v);
  if(!Number.isFinite(n)||n<0)
   throw bad(`${label} cannot be negative — enter 0 or a positive amount`);
  out[k+'C']=cents(n);}
 return out;}
// Per-product purchase Discount = product selling discount for the
// selected Purchase Branch (branch_stock.discount), separate from the
// supplier total-bill discount. Absent field (old cached client)
// preserves the current branch discount — never resets it to 0.
// Changing it needs Multi Shop Discount create/edit permission;
// submitting the unchanged value (or the saved value on edit) is fine.
async function resolveItemDiscount(conn,req,branchId,product,buy,sell,raw,oldDiscount){
 const maxC=Math.max(0,cents(sell)-cents(buy));
 const cur=await one(`SELECT discount FROM branch_stock
  WHERE branch_id=? AND product_id=? FOR UPDATE`,[branchId,product.id],conn);
 const currentC=cur?cents(cur.discount):0;
 if(raw===undefined||raw===null||raw==='')
  return{discount:taka(Math.min(currentC,maxC)),apply:true};
 const n=Number(raw);
 if(!Number.isFinite(n)||n<0||cents(n)>maxC)
  throw bad(`Discount cannot take Sell Price below Purchase Price for ${product.name} — maximum discount is ${taka(maxC)}`);
 const unchanged=cents(n)===currentC
  ||(oldDiscount!==undefined&&cents(n)===cents(oldDiscount));
 if(!unchanged&&!can(req.user,'multishopdiscount','create')
   &&!can(req.user,'multishopdiscount','edit'))
  throw forbidden('Multi Shop Discount permission required to change product discount — ask Admin to grant it');
 // Edit with the saved discount but no discount permission must not
 // revert a newer branch discount set after that purchase.
 const apply=unchanged&&oldDiscount!==undefined&&cents(n)!==currentC
  &&!can(req.user,'multishopdiscount','create')
  &&!can(req.user,'multishopdiscount','edit')?false:true;
 return{discount:taka(cents(n)),apply};}
async function setBranchDiscount(conn,branchId,productId,discount){
 await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
  VALUES(?,?,0,?) ON DUPLICATE KEY UPDATE discount=VALUES(discount)`,
  [branchId,productId,discount],conn);}
async function branchAccountId(conn,accountId,branchId){
 if(!accountId)return accountId;
 const a=await one(`SELECT id,branch_id FROM accounts WHERE id=?`,[accountId],conn);
 if(!a||!a.branch_id||Number(a.branch_id)===Number(branchId))return accountId;
 const alt=await one(`SELECT id FROM accounts WHERE status='active'
  AND (branch_id=? OR branch_id IS NULL)
  ORDER BY (branch_id=?) DESC,id LIMIT 1`,[branchId,branchId],conn);
 if(!alt)throw bad('Default account belongs to another branch — create or select an account for this branch');
 return alt.id;}
async function ledgerNet(conn,refType,refId,types){
 const r=await one(`SELECT COALESCE(SUM(amount),0) net FROM cash_ledger
  WHERE ref_type=? AND ref_id=? AND type IN (${types.map(()=>'?').join(',')})`,
  [refType,refId,...types],conn);return cents(r.net);}
async function logInvoiceEdit(conn,req,docType,docId,docNo,branchId){
 await q(`INSERT INTO invoice_edit_log(doc_type,doc_id,doc_no,branch_id,edited_by)
  VALUES(?,?,?,?,?)`,[docType,docId,docNo,branchId,req.user.id],conn);}
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 // Purchase: stock in, supplier due, ledger out — one transaction.
 app.post('/purchases',{preHandler:requirePerm('purchase','create')},async(req,reply)=>{
  const branchId=resolveBranch(req,req.body.branch_id,{required:true});
  const b=req.body;if(!Array.isArray(b.items)||!b.items.length)throw bad('Purchase items required');
  const date=/^\d{4}-\d{2}-\d{2}$/.test(b.purchase_date||'')?b.purchase_date:dhakaToday();
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'purchase',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,accountId:id(b.account_id),userId:req.user.id,label:'Purchase'},[date]);
   if(!b.supplier_id&&b.supplier_name)
    throw bad('Select the supplier from the supplier list — a typed name alone cannot be matched safely');
   let supplier=null;
   if(b.supplier_id){supplier=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,[b.supplier_id],conn);
    if(!supplier)throw bad('Supplier not found');
    if(supplier.status!=='active')
     throw bad('Selected supplier is inactive — activate the supplier or select another supplier');
}
   let subtotalC=0;const lines=[];const lineByProduct=new Map();
   for(const it of b.items){const pid=reqId(it.product_id,'Product');
    const qty=Number(it.qty);if(!(qty>0))throw bad('Invalid quantity');
    const p=await one(`SELECT * FROM products WHERE id=? FOR UPDATE`,[pid],conn);
    if(!p)throw bad('Product not found');
    if(p.status!=='active')
     throw bad(`Product is inactive: ${p.name} — activate it or remove it from this purchase`);
    const buy=it.buy_price!==undefined?Number(it.buy_price):Number(p.buy_price);
    const sell=it.sell_price!==undefined?Number(it.sell_price):Number(p.sell_price);
    if(!(buy>=0)||!(sell>=0))throw bad(`Invalid price for ${p.name}`);
    if(cents(sell)<cents(buy))throw bad(`Sales Price cannot be less than Purchase Price for ${p.name}`);
    const rd=await resolveItemDiscount(conn,req,branchId,p,buy,sell,it.discount);
    const itemDiscount=rd.discount;
    const note=clean(it.note,255)||null;
    const prev=lineByProduct.get(pid);
    if(prev){
     if(cents(prev.buy_price)!==cents(buy)||cents(prev.sell_price)!==cents(sell)
       ||cents(prev.discount)!==cents(itemDiscount))
      throw bad(`Duplicate product ${p.name} has different price or discount — keep one row per product`);
     prev.qty+=qty;
     if(note&&!(prev.note||'').split('; ').includes(note))
      prev.note=prev.note?prev.note+'; '+note:note;
     prev.total_buy_price=taka(Math.round(cents(buy)*prev.qty));
     prev.total_sell_price=taka(Math.round(cents(sell)*prev.qty));
     prev.line_total=prev.total_buy_price;
    }else{
     const line={product_id:pid,name:p.name,product_name:p.name,
      code:p.barcode||'',barcode:p.barcode||'',
      group_name:p.group_name||'General',group:p.group_name||'General',
      unit:p.unit||'Pcs',buy_price:buy,sell_price:sell,qty,
      discount:itemDiscount,apply_discount:rd.apply,note,
      final_price:taka(Math.max(0,cents(sell)-cents(itemDiscount))),
      total_buy_price:taka(Math.round(cents(buy)*qty)),
      total_sell_price:taka(Math.round(cents(sell)*qty)),
      line_total:taka(Math.round(cents(buy)*qty))};
     lineByProduct.set(pid,line);lines.push(line);}
    subtotalC+=Math.round(cents(buy)*qty);}
   const {discountC,vatC,transportC}=purchaseMoneyC(b,null);
   if(discountC>subtotalC)
    throw bad(`Discount cannot be more than the purchase total ${taka(subtotalC)}`);
   const totalC=subtotalC-discountC+vatC+transportC;
   const paymentC=cents(b.payment??0); // empty payment = full supplier due
   const branchDueC=supplier?await supplierBranchDueC(conn,supplier.id,branchId):0;
   if(paymentC<0||paymentC>totalC+branchDueC)
    throw bad(`Payment cannot exceed purchase total + supplier due ${taka(totalC+branchDueC)}`);
   const appliedC=Math.min(paymentC,totalC);const dueC=totalC-appliedC;
   if(dueC>0&&!supplier)throw bad('Select supplier for due purchase');
   const accountId=await branchAccountId(conn,await resolveAccountId(conn,b.account_id,branchId),branchId);
   const warehouse=null; // purchase stock goes to selected branch only
   const prevDue=supplier?await supplierDue(supplier.id,conn):0;
   const dueDate=/^\d{4}-\d{2}-\d{2}$/.test(b.due_collection_date||'')?b.due_collection_date:null;
   const r=await q(`INSERT INTO purchases(purchase_no,challan_no,supplier_note,
     due_collection_date,expense_category,purchase_group,previous_due,branch_id,supplier_id,supplier_name,
     account_id,warehouse_id,subtotal,discount,vat,transport,total_amount,payment,due,purchase_date,status,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [`TMP-${crypto.randomBytes(8).toString('hex')}`,clean(b.challan_no,40)||null,
     clean(b.supplier_note,255)||null,dueDate,clean(b.expense_category,80)||null,clean(b.purchase_group,80)||null,prevDue,
     branchId,supplier?.id||null,
     supplier?.company_name||clean(b.supplier_name,160),accountId,warehouse?warehouse.id:null,taka(subtotalC),
     taka(discountC),taka(vatC),taka(transportC),taka(totalC),taka(appliedC),taka(dueC),
     date,'completed',req.user.id],conn);
   const purchaseNo=`PUR-${1000+r.insertId}`;
   const challanNo=clean(b.challan_no,40)||`CH-${1000+r.insertId}`;
   await q(`UPDATE purchases SET purchase_no=?,challan_no=? WHERE id=?`,
     [purchaseNo,challanNo,r.insertId],conn);
   for(const l of lines){
    await q(`INSERT INTO purchase_items(purchase_id,product_id,product_name,buy_price,sell_price,qty,discount,note,line_total)
      VALUES(?,?,?,?,?,?,?,?,?)`,[r.insertId,l.product_id,l.name,l.buy_price,l.sell_price,l.qty,l.discount,l.note,l.line_total],conn);
    // Destination is separate: warehouse purchase adds warehouse stock
    // only; branch purchase adds branch stock only.
    if(warehouse)await addWarehouseStock(conn,warehouse.id,branchId,l.product_id,l.qty);
    else await addBranchStock(conn,branchId,l.product_id,l.qty,
     l.apply_discount?l.discount:undefined);
    if(l.apply_discount)await setBranchDiscount(conn,branchId,l.product_id,l.discount);
    await q(`UPDATE products SET buy_price=?,sell_price=? WHERE id=?`,
     [l.buy_price,l.sell_price,l.product_id],conn);
    // Master price changed: no branch discount may take final below buy.
    await q(`UPDATE branch_stock SET discount=LEAST(discount,?) WHERE product_id=?`,
     [taka(Math.max(0,cents(l.sell_price)-cents(l.buy_price))),l.product_id],conn);}
   let allocations=[];
   if(supplier&&paymentC>totalC) // extra pays old supplier due, recorded exactly
    allocations=await allocateSupplier(conn,{supplierId:supplier.id,branchId,
     amountC:paymentC-totalC,sourceType:'purchase_extra',sourceId:r.insertId,
     excludePurchaseId:r.insertId});
   await ledger(conn,{accountId,branchId,type:'purchase',amount:-taka(paymentC),
    refType:'purchase',refId:r.insertId,date,userId:req.user.id});
   const branchRow=await one(`SELECT name FROM branches WHERE id=?`,[branchId],conn);
   const accRow=await one(`SELECT name FROM accounts WHERE id=?`,[accountId],conn);
   const totalDue=supplier?await supplierDue(supplier.id,conn):taka(dueC);
   // Exact saved purchase for the receipt — every figure/party field
   // as stored, so print never re-derives from form state.
   const result={ok:true,id:r.insertId,purchase_no:purchaseNo,challan_no:challanNo,
    branch_id:branchId,branch_name:branchRow?branchRow.name:'',
    supplier_id:supplier?.id||null,
    supplier_name:supplier?.company_name||clean(b.supplier_name,160)||'',
    supplier_contact:supplier?.proprietor_name||'',
    supplier_mobile:supplier?.mobile||'',supplier_address:supplier?.address||'',
    supplier_group:supplier?.group_name||'',
    previous_due:prevDue,subtotal:taka(subtotalC),discount:taka(discountC),
    vat:taka(vatC),transport:taka(transportC),
    total_amount:taka(totalC),payment:taka(paymentC),
    applied_payment:taka(appliedC),due:taka(dueC),total_due:totalDue,
    account_id:accountId,account_name:accRow?accRow.name:'',
    account:accRow?accRow.name:'',
    expense_category:clean(b.expense_category,80)||'',
    category:clean(b.expense_category,80)||'',
    purchase_group:clean(b.purchase_group,80)||'',
    group:clean(b.purchase_group,80)||'',
    supplier_note:clean(b.supplier_note,255)||'',
    note:clean(b.supplier_note,255)||'',
    due_collection_date:dueDate,due_date:dueDate,
    purchase_date:date,date,warehouse_id:warehouse?warehouse.id:null,
    warehouse_name:warehouse?warehouse.name:'',allocations,
    items:canSeeCost(req.user)?lines
     :lines.map(l=>({...l,buy_price:0,total_buy_price:0}))};
   if(id(b.purchase_draft_id))await q(`DELETE FROM purchase_drafts WHERE id=? AND branch_id=?`,[id(b.purchase_draft_id),branchId],conn);
   await idemComplete(conn,idem,result,r.insertId);return result;});
  if(!out.idempotent_replay)await audit(req,'Purchase',out.purchase_no,branchId,null,
   {record:out.purchase_no,amount:out.total_amount,payment:out.payment,due:out.due,
    supplier:out.supplier_name||null,account:out.account_name||null});reply.code(201);return out;});
 // Full purchase edit: qty/items/supplier/date/payment/account/category/
 // group/destination warehouse-or-branch. Reverse old stock + extra
 // allocation, reapply new, update the single purchase ledger row so
 // dashboard/statement/supplier report move exactly once. Supplier
 // payments already allocated to this purchase stay allocated: the
 // edited payment field is the INITIAL cash payment, and total applied
 // payment = initial-applied + supplier-payment allocations.
 app.put('/purchases/:id',{preHandler:requireAnyPerm(
  [['purchase','edit'],['purchaseinvoicelist','edit']])},async req=>{
  const pid=reqId(req.params.id,'Purchase');const b=req.body||{};
  if(!Array.isArray(b.items)||!b.items.length)throw bad('Purchase items required');
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'purchase_edit',null);
   if(idem.replay)return idem.replay;
   const pur=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,[pid],conn);
   if(!pur)throw notFound('Purchase not found');
   resolveBranch(req,pur.branch_id);
   if(pur.status!=='completed')throw bad('Only completed purchase can be edited');
   const branchId=b.branch_id!==undefined
    ?resolveBranch(req,b.branch_id,{required:true}):Number(pur.branch_id);
   const date=/^\d{4}-\d{2}-\d{2}$/.test(b.purchase_date||'')
    ?b.purchase_date:String(pur.purchase_date).slice(0,10);
   const accountId=await resolveAccountId(conn,
    b.account_id!==undefined?b.account_id:pur.account_id,branchId);
   await assertDatesOpen(conn,{branchId:pur.branch_id,accountId:pur.account_id,
    userId:req.user.id,label:'Purchase edit'},[String(pur.purchase_date).slice(0,10),dhakaToday()]);
   await assertDatesOpen(conn,{branchId,accountId,userId:req.user.id,
    label:'Purchase edit'},[date,dhakaToday()]);
   // Edit preserves an old warehouse destination (stock safety);
   // new purchases are branch-only, warehouse transfer is separate.
   const warehouse=pur.warehouse_id&&Number(branchId)===Number(pur.branch_id)
    ?await purchaseWarehouse(conn,pur.warehouse_id,branchId):null;
   if(b.supplier_id===undefined&&b.supplier_name&&!pur.supplier_id)
    throw bad('Select the supplier from the supplier list — a typed name alone cannot be matched safely');
   const supplierId=b.supplier_id!==undefined?id(b.supplier_id):pur.supplier_id;
   let supplier=null;
   if(supplierId){supplier=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,
     [supplierId],conn);if(!supplier)throw bad('Supplier not found');

    if(supplier.status!=='active'&&Number(supplierId)!==Number(pur.supplier_id))
     throw bad('Selected supplier is inactive — activate the supplier or select another supplier');}
   const oldItems=await q(`SELECT * FROM purchase_items WHERE purchase_id=? FOR UPDATE`,
    [pid],conn);
   const returnedBy={};for(const it of oldItems)
    returnedBy[it.product_id]=Number(it.returned_qty||0);
   // New lines merged by product ID (never name).
   const merged=new Map();
   for(const it of b.items){const prodId=reqId(it.product_id,'Product');
    const qty=Number(it.qty);if(!(qty>0))throw bad('Invalid quantity');
    const cur=merged.get(prodId);
    if(cur){
     const same=(a,b2)=>a===undefined||b2===undefined
      ||cents(Number(a))===cents(Number(b2));
     if(!same(cur.it.buy_price,it.buy_price)
       ||!same(cur.it.sell_price,it.sell_price)
       ||!same(cur.it.discount,it.discount))
      throw bad('Duplicate product has different price or discount — keep one row per product');
     const note=clean(it.note,255);
     if(note&&!(cur.it.note||'').split('; ').includes(note))
      cur.it={...cur.it,note:cur.it.note?cur.it.note+'; '+note:note};
     cur.qty+=qty;
    }else merged.set(prodId,{product_id:prodId,qty,it});}
   let subtotalC=0;const lines=[];
   for(const m of[...merged.values()].sort((a,b2)=>a.product_id-b2.product_id)){
    const prod=await one(`SELECT * FROM products WHERE id=? FOR UPDATE`,
     [m.product_id],conn);
    if(!prod)throw bad('Product not found — refresh the product list and try again');
    if(prod.status!=='active'&&!(returnedBy[m.product_id]!==undefined
      ||oldItems.some(x=>Number(x.product_id)===m.product_id)))
     throw bad(`Product is inactive: ${prod.name} — activate it or remove it from this purchase`);
    if(m.qty<(returnedBy[m.product_id]||0)-0.0001)
     throw bad(`Quantity cannot be less than returned quantity for ${prod.name}`);
    const buy=m.it.buy_price!==undefined?Number(m.it.buy_price):Number(prod.buy_price);
    const sell=m.it.sell_price!==undefined?Number(m.it.sell_price):Number(prod.sell_price);
    if(!(buy>=0)||!(sell>=0))throw bad(`Invalid price for ${prod.name}`);
    if(cents(sell)<cents(buy))
     throw bad(`Sales Price cannot be less than Purchase Price for ${prod.name}`);
    const oldLine=oldItems.find(x=>Number(x.product_id)===m.product_id);
    const rd=await resolveItemDiscount(conn,req,branchId,prod,buy,sell,
     m.it.discount,oldLine?Number(oldLine.discount):undefined);
    const disc=rd.discount;
    subtotalC+=Math.round(cents(buy)*m.qty);
    lines.push({product_id:m.product_id,name:prod.name,buy_price:buy,
     sell_price:sell,qty:m.qty,returned_qty:returnedBy[m.product_id]||0,
     discount:disc,apply_discount:rd.apply,
     final_price:taka(Math.max(0,cents(sell)-cents(disc))),
     note:clean(m.it.note,255)||null,
     line_total:taka(Math.round(cents(buy)*m.qty))});}
   for(const it of oldItems)
    if(Number(it.returned_qty||0)>0&&!merged.has(Number(it.product_id)))
     throw bad(`Returned product ${it.product_name} cannot be removed from this purchase`);
   const {discountC,vatC,transportC}=purchaseMoneyC(b,pur);
   if(discountC>subtotalC)
    throw bad(`Discount cannot be more than the purchase total ${taka(subtotalC)}`);
   const totalC=subtotalC-discountC+vatC+transportC;
   // Supplier payments allocated to this purchase (exact rows) stay.
   const spAlloc=await q(`SELECT COALESCE(SUM(amount),0) s FROM money_allocations
    WHERE target_type='purchase' AND target_id=? AND source_type='supplier_payment'`,
    [pid],conn);
   const spAllocC=cents(spAlloc[0].s);
   if(spAllocC>0&&supplierId!==pur.supplier_id)
    throw bad('Supplier payments are applied to this purchase — edit or delete those payments before changing the supplier');
   if(spAllocC>totalC)
    throw bad('Supplier payments applied to this purchase exceed the new total — edit those payments first');
   const initialCashC=cents(b.payment!==undefined?b.payment:pur.payment);
   if(initialCashC<0)throw bad('Payment cannot be negative');
   const appliedInitialC=Math.min(initialCashC,Math.max(0,totalC-spAllocC));
   const extraC=initialCashC-appliedInitialC;
   // Reverse old extra allocation + old destination stock (remain qty).
   await reverseAllocations(conn,'purchase_extra',pid);
   for(const it of oldItems){
    const remain=Number(it.qty)-Number(it.returned_qty||0);
    if(remain<=0)continue;
    if(pur.warehouse_id){
     const avail=await warehouseQty(conn,pur.warehouse_id,it.product_id);
     if(avail<remain-0.0001)
      throw bad(`Warehouse stock already sent, cannot edit purchase of ${it.product_name} — available ${avail}`);
     await addWarehouseStock(conn,pur.warehouse_id,pur.branch_id,it.product_id,-remain);
     await capRackAssignments(conn,pur.warehouse_id,it.product_id);
    }else{
     const st=await one(`SELECT qty FROM branch_stock
      WHERE branch_id=? AND product_id=? FOR UPDATE`,
      [pur.branch_id,it.product_id],conn);
     if(!st||Number(st.qty)<remain-0.0001)
      throw bad(`Stock already sold, cannot edit purchase of ${it.product_name}`);
     await addBranchStock(conn,pur.branch_id,it.product_id,-remain);
    }}
   // Extra allocation is judged against supplier due AFTER reversal.
   let allocations=[];
   if(extraC>0){
    if(!supplier)throw bad('Select supplier for payment above purchase total');
    const dueAfterC=await supplierBranchDueC(conn,supplier.id,branchId);
    // This purchase due is not yet updated; exclude its old due share
    // (only when it was in this branch).
    const otherDueC=dueAfterC-(Number(pur.branch_id)===Number(branchId)?cents(pur.due):0);
    if(extraC>Math.max(0,otherDueC))
     throw bad('Payment cannot exceed purchase total + supplier due');
   }
   const paymentC=appliedInitialC+spAllocC;
   const dueC=Math.max(0,totalC-paymentC);
   if(dueC>0&&!supplier)throw bad('Select supplier for due purchase');
   const prevDue=supplier?await supplierDue(supplier.id,conn):0;
   await q(`UPDATE purchases SET branch_id=?,supplier_id=?,supplier_name=?,
     account_id=?,warehouse_id=?,purchase_date=?,challan_no=?,
     supplier_note=?,due_collection_date=?,expense_category=?,
     purchase_group=?,previous_due=?,subtotal=?,discount=?,vat=?,
     transport=?,total_amount=?,payment=?,due=? WHERE id=?`,
    [branchId,supplier?supplier.id:null,
     supplier?supplier.company_name:clean(b.supplier_name,160)||pur.supplier_name,
     accountId,warehouse?warehouse.id:null,date,
     b.challan_no!==undefined?clean(b.challan_no,40)||pur.challan_no:pur.challan_no,
     b.supplier_note!==undefined?clean(b.supplier_note,255):pur.supplier_note,
     /^\d{4}-\d{2}-\d{2}$/.test(b.due_collection_date||'')
      ?b.due_collection_date:pur.due_collection_date,
     b.expense_category!==undefined?clean(b.expense_category,80):pur.expense_category,
     b.purchase_group!==undefined?clean(b.purchase_group,80):pur.purchase_group,
     taka(Math.max(0,cents(prevDue)-dueC)),taka(subtotalC),taka(discountC),
     taka(vatC),taka(transportC),taka(totalC),taka(paymentC),taka(dueC),pid],conn);
   await q(`DELETE FROM purchase_items WHERE purchase_id=?`,[pid],conn);
   for(const l of lines){
    await q(`INSERT INTO purchase_items(purchase_id,product_id,product_name,
      buy_price,sell_price,qty,returned_qty,discount,note,line_total)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
     [pid,l.product_id,l.name,l.buy_price,l.sell_price,l.qty,l.returned_qty,
      l.discount,l.note,l.line_total],conn);
    const remain=l.qty-l.returned_qty;
    if(remain>0){
     if(warehouse)await addWarehouseStock(conn,warehouse.id,branchId,l.product_id,remain);
     else await addBranchStock(conn,branchId,l.product_id,remain,
      l.apply_discount?l.discount:undefined);}
    if(l.apply_discount)await setBranchDiscount(conn,branchId,l.product_id,l.discount);
    await q(`UPDATE products SET buy_price=?,sell_price=? WHERE id=?`,
     [l.buy_price,l.sell_price,l.product_id],conn);
    await q(`UPDATE branch_stock SET discount=LEAST(discount,?) WHERE product_id=?`,
     [taka(Math.max(0,cents(l.sell_price)-cents(l.buy_price))),l.product_id],conn);}
   if(extraC>0&&supplier)
    allocations=await allocateSupplier(conn,{supplierId:supplier.id,branchId,
     amountC:extraC,sourceType:'purchase_extra',sourceId:pid,
     excludePurchaseId:pid});
   // Single purchase ledger row carries initial cash; update it in
   // place (amount/date/account/branch) so reports count it once.
   const led=await q(`SELECT id FROM cash_ledger WHERE ref_type='purchase'
    AND ref_id=? AND type='purchase' ORDER BY id FOR UPDATE`,[pid],conn);
   if(led.length){
    await q(`UPDATE cash_ledger SET account_id=?,branch_id=?,amount=?,
     entry_date=? WHERE id=?`,
     [accountId,branchId,-taka(initialCashC),date,led[0].id],conn);
    for(const extra of led.slice(1))
     await q(`DELETE FROM cash_ledger WHERE id=?`,[extra.id],conn);
   }else if(initialCashC>0)
    await ledger(conn,{accountId,branchId,type:'purchase',
     amount:-taka(initialCashC),refType:'purchase',refId:pid,date,
     userId:req.user.id});
   const result={ok:true,id:pid,purchase_no:pur.purchase_no,branch_id:branchId,
    warehouse_id:warehouse?warehouse.id:null,supplier_id:supplierId,
    total_amount:taka(totalC),payment:taka(paymentC),
    initial_payment:taka(initialCashC),due:taka(dueC),allocations,items:lines};
   await logInvoiceEdit(conn,req,'purchase',pid,pur.purchase_no,branchId);
   await idemComplete(conn,idem,result,pid);return result;});
  if(!out.idempotent_replay)await audit(req,'Purchase Edit',out.purchase_no,out.branch_id);
  return out;});
 // Purchase edit price sync: row Buy/Sell updates product master everywhere
 // (list/POS/barcode/reports/stock value/profit read master), branch
 // discounts clamp to the new margin, purchase totals/due recompute.
 app.put('/purchases/:id/prices',{preHandler:requireAnyPerm(
  [['purchase','edit'],['purchaseinvoicelist','edit']])},async req=>{
  const pid=reqId(req.params.id,'Purchase');
  const items=Array.isArray(req.body.items)?req.body.items:[];
  if(!items.length)throw bad('Purchase items required');
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'purchase_prices',null);
   if(idem.replay)return idem.replay;
   const pur=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,[pid],conn);
   if(!pur)throw notFound('Purchase not found');
   resolveBranch(req,pur.branch_id);
   await assertDatesOpen(conn,{branchId:pur.branch_id,accountId:pur.account_id,userId:req.user.id,label:'Purchase edit'},[pur.purchase_date,dhakaToday()]);
   if(pur.status==='deleted')throw bad('Purchase already deleted');
   for(const it of items){
    const prodId=reqId(it.product_id,'Product');
    const row=await one(`SELECT pi.id,pi.discount old_discount,p.id,p.name
     FROM purchase_items pi
     JOIN products p ON p.id=pi.product_id
     WHERE pi.purchase_id=? AND pi.product_id=? FOR UPDATE`,[pid,prodId],conn);
    if(!row)throw bad('Product is not in this purchase');
    const buy=Number(it.buy_price),sell=Number(it.sell_price);
    if(!(buy>=0)||!(sell>=0))throw bad(`Invalid price for ${row.name}`);
    if(cents(sell)<cents(buy))
     throw bad(`Sales Price cannot be less than Purchase Price for ${row.name}`);
    const rd=await resolveItemDiscount(conn,req,pur.branch_id,row,buy,sell,
     it.discount,Number(row.old_discount));
    const disc=rd.discount;
    await q(`UPDATE purchase_items SET buy_price=?,sell_price=?,discount=?,
     line_total=ROUND(?*qty,2) WHERE id=?`,[buy,sell,disc,buy,row.id],conn);
    await q(`UPDATE products SET buy_price=?,sell_price=? WHERE id=?`,
     [buy,sell,prodId],conn);
    await q(`UPDATE branch_stock SET discount=LEAST(discount,?) WHERE product_id=?`,
     [taka(Math.max(0,cents(sell)-cents(buy))),prodId],conn);
    if(rd.apply)await setBranchDiscount(conn,pur.branch_id,prodId,disc);}
   const sub=await one(`SELECT COALESCE(SUM(line_total),0) s FROM purchase_items
    WHERE purchase_id=?`,[pid],conn);
   const totalC=Math.max(0,cents(sub.s)-cents(pur.discount)
    +cents(pur.vat)+cents(pur.transport));
   const paymentC=Math.min(cents(pur.payment),totalC);
   // Paid more than the new total: excess is a Supplier refund (cash
   // back from supplier, Supplier category — never POS/sale income),
   // recorded in the ledger so account/report sync exactly once.
   const refundC=Math.max(0,cents(pur.payment)-totalC);
   await q(`UPDATE purchases SET subtotal=?,total_amount=?,payment=?,due=? WHERE id=?`,
    [taka(cents(sub.s)),taka(totalC),taka(paymentC),taka(Math.max(0,totalC-paymentC)),pid],conn);
   if(refundC>0)await ledger(conn,{
    accountId:await branchAccountId(conn,
     await ledgerAccountId(conn,pur.account_id,pur.branch_id),pur.branch_id),
    branchId:pur.branch_id,type:'supplier_refund',amount:taka(refundC),
    refType:'purchase',refId:pid,userId:req.user.id});
   const result={ok:true,id:pid,total_amount:taka(totalC),
    due:taka(Math.max(0,totalC-paymentC)),supplier_refund:taka(refundC),
    category:'Supplier'};
   await logInvoiceEdit(conn,req,'purchase',pid,pur.purchase_no,pur.branch_id);
   await idemComplete(conn,idem,result,pid);return result;});
  await audit(req,'Purchase Price Sync',String(pid));return{ok:true,...out};});
 // Purchase Draft: half-finished purchase saved in database (no stock,
 // due or ledger effect until completed as a real purchase).
 const draftPayload=b=>{
  const p=b&&b.payload;
  if(!p||typeof p!=='object'||!Array.isArray(p.items)||!p.items.length)
   throw bad('Purchase draft items required');
  if(JSON.stringify(p).length>200000)throw bad('Purchase draft is too large');
  return p;};
 const draftTotal=p=>taka(p.items.reduce((a,i)=>a+cents((Number(i.price)||0)*(Number(i.qty)||0)),0)
  -cents(p.discUnit==='%'?(Number(p.discount)||0)/100*
    p.items.reduce((a,i)=>a+(Number(i.price)||0)*(Number(i.qty)||0),0)
    :(Number(p.discount)||0)));
 app.post('/purchase-drafts',{preHandler:requirePerm('purchase','create')},async(req,reply)=>{
  const b=req.body||{};const p=draftPayload(b);
  const branchId=resolveBranch(req,b.branch_id||p.shopId,{required:true});
  const supplierId=id(b.supplier_id||p.partyId);
  const r=await q(`INSERT INTO purchase_drafts(branch_id,supplier_id,supplier_name,payload,total,created_by)
   VALUES(?,?,?,?,?,?)`,[branchId,supplierId,clean(b.supplier_name||p.party,160),
   JSON.stringify(p),draftTotal(p),req.user.id]);
  await audit(req,'Purchase Draft Save',String(r.insertId),branchId);
  reply.code(201);return{ok:true,id:r.insertId};});
 app.put('/purchase-drafts/:id',{preHandler:requireAnyPerm(
  [['purchase','create'],['purchase','edit']])},async req=>{
  const did=reqId(req.params.id,'Purchase draft');const b=req.body||{};
  const p=draftPayload(b);
  const row=await one(`SELECT * FROM purchase_drafts WHERE id=?`,[did]);
  if(!row)throw notFound('Purchase draft not found');
  resolveBranch(req,row.branch_id);
  const branchId=resolveBranch(req,b.branch_id||p.shopId||row.branch_id,{required:true});
  await q(`UPDATE purchase_drafts SET branch_id=?,supplier_id=?,supplier_name=?,payload=?,total=? WHERE id=?`,
   [branchId,id(b.supplier_id||p.partyId),clean(b.supplier_name||p.party,160),
    JSON.stringify(p),draftTotal(p),did]);
  await audit(req,'Purchase Draft Update',String(did),branchId);
  return{ok:true,id:did};});
 app.delete('/purchase-drafts/:id',{preHandler:requireAnyPerm(
  [['draftlist','delete'],['purchase','edit']])},async req=>{
  const did=reqId(req.params.id,'Purchase draft');
  const row=await one(`SELECT * FROM purchase_drafts WHERE id=?`,[did]);
  if(!row)throw notFound('Purchase draft not found');
  resolveBranch(req,row.branch_id);
  await q(`DELETE FROM purchase_drafts WHERE id=?`,[did]);
  await audit(req,'Purchase Draft Delete',String(did),row.branch_id);
  return{ok:true};});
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
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'purchase_delete',null);
   if(idem.replay)return idem.replay;
   const p=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,[pid],conn);
   if(!p)throw notFound('Purchase not found');resolveBranch(req,p.branch_id);
   await assertDatesOpen(conn,{branchId:p.branch_id,accountId:p.account_id,userId:req.user.id,label:'Purchase delete'},[p.purchase_date,dhakaToday()]);
   if(p.status==='deleted')throw bad('Purchase already deleted');
   if(p.status==='returned')throw bad('Fully returned purchase cannot be deleted');
   const spAlloc=await q(`SELECT COUNT(*) c FROM money_allocations
    WHERE target_type='purchase' AND target_id=?
     AND source_type IN ('supplier_payment','purchase_extra')`,
    [pid],conn);
   if(Number(spAlloc[0].c)>0)
    throw bad('Payments are applied to this purchase — delete or edit those supplier/extra payments first, then delete the purchase');
   const items=await q(`SELECT * FROM purchase_items WHERE purchase_id=?`,[pid],conn);
   for(const it of items){
    // Only the not-yet-returned remainder is still in stock; returned qty
    // was already deducted by the return, deducting it again loses stock.
    const remain=Number(it.qty)-Number(it.returned_qty||0);
    if(remain<=0)continue;
    if(p.warehouse_id){
     const avail=await warehouseQty(conn,p.warehouse_id,it.product_id);
     if(avail<remain-0.0001)
      throw bad(`Warehouse stock already sent, cannot delete purchase of ${it.product_name}`);
     await addWarehouseStock(conn,p.warehouse_id,p.branch_id,it.product_id,-remain);
     await capRackAssignments(conn,p.warehouse_id,it.product_id);
    }else{
     const st=await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
      [p.branch_id,it.product_id],conn);
     if(!st||Number(st.qty)<remain)
      throw bad(`Stock already sold, cannot delete purchase of ${it.product_name}`);
     await addBranchStock(conn,p.branch_id,it.product_id,-remain);}}
   // Reverse extra allocation to old due, then refund net cash exactly
   // (initial cash minus return refunds) from the single ledger.
   await reverseAllocations(conn,'purchase_extra',pid);
   const netC=await ledgerNet(conn,'purchase',pid,['purchase','purchase_return','supplier_refund']);
   await q(`UPDATE purchases SET status='deleted' WHERE id=?`,[pid],conn);
   await ledger(conn,{accountId:await ledgerAccountId(conn,p.account_id,p.branch_id),
    branchId:p.branch_id,type:'purchase_delete',
    amount:taka(-netC),refType:'purchase',refId:pid,userId:req.user.id});
   await logDeleted(conn,req,{branchId:p.branch_id,type:'purchase',recordId:pid,
    recordNo:p.purchase_no,party:p.supplier_name,amount:p.total_amount,due:p.due,cause,
    detail:`Purchase ${p.purchase_no} — total ${p.total_amount}, paid ${p.payment}, due ${p.due}, date ${p.purchase_date||''}`});
   const result={ok:true,id:pid};await idemComplete(conn,idem,result,pid);return result;});
  if(!out.idempotent_replay)await audit(req,'Purchase Delete',String(pid));return out;});
 app.post('/purchases/:id/return',{preHandler:requirePerm('purchaseinvoicelist','edit')},async req=>{
  const pid=reqId(req.params.id,'Purchase');
  const reqItems=Array.isArray(req.body.items)?req.body.items:[];
  if(!reqItems.length)throw bad('Return items required');
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'purchase_return',null);
   if(idem.replay)return idem.replay;
   const pur=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,[pid],conn);
   if(!pur)throw notFound('Purchase not found');
   resolveBranch(req,pur.branch_id);
   await assertDatesOpen(conn,{branchId:pur.branch_id,accountId:pur.account_id,userId:req.user.id,label:'Purchase return'},[String(pur.purchase_date).slice(0,10),dhakaToday()]);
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
    if(pur.warehouse_id){
     const avail=await warehouseQty(conn,pur.warehouse_id,prodId);
     if(avail<qty-0.0001)
      throw bad(`Warehouse stock already sent: ${it.product_name} — warehouse stock ${avail}`);
    }else{
     const st=await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
      [pur.branch_id,prodId],conn);
     if(!st||Number(st.qty)<qty-0.0001)
      throw bad(`Stock already sold: ${it.product_name} — branch stock ${st?Number(st.qty):0}`);}
    retSubtotalC+=Math.round(cents(it.buy_price)*qty);
    lines.push({it,qty});}
   const subtotalC=cents(pur.subtotal),totalC=cents(pur.total_amount);
   for(const l of lines){
    if(pur.warehouse_id){await addWarehouseStock(conn,pur.warehouse_id,
      pur.branch_id,l.it.product_id,-l.qty);
     await capRackAssignments(conn,pur.warehouse_id,l.it.product_id);}
    else await addBranchStock(conn,pur.branch_id,l.it.product_id,-l.qty);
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
     returned_amount=returned_amount+?,return_date=?,status=? WHERE id=?`,
    [taka(fullyReturned?0:newSubtotalC),taka(newDiscountC),taka(newVatC),
     taka(newTransportC),taka(newTotalC),taka(paymentC),taka(dueC),
     taka(retValueC),dhakaToday(),fullyReturned?'returned':'completed',pid],conn);
   if(refundC>0)await ledger(conn,{accountId:await ledgerAccountId(conn,pur.account_id,pur.branch_id),
    branchId:pur.branch_id,
    type:'purchase_return',amount:taka(refundC),refType:'purchase',refId:pid,
    userId:req.user.id});
   const result={ok:true,purchase_no:pur.purchase_no,returned:taka(retValueC),refund:taka(refundC),
    total_amount:taka(newTotalC),payment:taka(paymentC),due:taka(dueC),
    status:fullyReturned?'returned':'completed',
    supplier_due:pur.supplier_id?await supplierDue(pur.supplier_id,conn):dueC};
   await idemComplete(conn,idem,result,pid);return result;});
  if(!out.idempotent_replay)await audit(req,'Purchase Return',out.purchase_no);return out;});
 app.post('/supplier-payments',{preHandler:requirePerm('supplierpayment','create')},async(req,reply)=>{
  const supplierId=reqId(req.body.supplier_id,'Supplier');
  const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Payment amount required');
  const branchId=await moneyBranch(req,req.body.branch_id,[req.body.account_id]);
  const date=req.body.date||dhakaToday();
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'supplier_payment',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,accountId:id(req.body.account_id),userId:req.user.id,label:'Supplier payment'},[date]);
   const s=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,[supplierId],conn);
   if(!s)throw notFound('Supplier not found');
   assertEntityBranch(req,s.branch_id,'Supplier');
   const selectedPurchaseId=id(req.body.purchase_id);
   let capC;
   if(selectedPurchaseId){
    const pur=await one(`SELECT supplier_id,branch_id,status,due FROM purchases WHERE id=? FOR UPDATE`,[selectedPurchaseId],conn);
    if(!pur||Number(pur.supplier_id)!==supplierId)
     throw bad('Selected purchase does not belong to this supplier');
    if(Number(pur.branch_id)!==Number(branchId))
     throw bad('Selected purchase belongs to another branch — pay it from that branch');
    if(pur.status!=='completed')throw bad('Selected purchase is not completed');
    capC=cents(pur.due);
   }else capC=await supplierBranchDueC(conn,supplierId,branchId);
   if(amountC>capC)throw bad(`Payment cannot exceed ${selectedPurchaseId?'selected purchase':'supplier'} due ${taka(capC)}`);
   const accountId=await branchAccountId(conn,await resolveAccountId(conn,req.body.account_id,branchId),branchId);
   const r=await q(`INSERT INTO supplier_payments(supplier_id,branch_id,account_id,purchase_id,
     amount,payment_date,note,expense_category,supplier_group,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [supplierId,branchId,accountId,id(req.body.purchase_id),taka(amountC),date,
     clean(req.body.note),clean(req.body.expense_category,80),
     clean(req.body.supplier_group,80),req.user.id],conn);
   // Selected invoice allocation is respected exactly; no selection =
   // opening due then oldest. Allocation rows make edit/delete exact.
   const allocations=await allocateSupplier(conn,{supplierId,amountC,
    selectedPurchaseId,branchId,
    sourceType:'supplier_payment',sourceId:r.insertId});
   await ledger(conn,{accountId,branchId,type:'supplier_payment',amount:-taka(amountC),
    refType:'supplier_payment',refId:r.insertId,date,userId:req.user.id});
   const result={ok:true,id:r.insertId,amount:taka(amountC),allocations,current_due:['admin','superadmin'].includes(req.user.role)?await supplierDue(supplierId,conn):taka(capC-amountC)};
   await idemComplete(conn,idem,result,r.insertId);return result;});
  if(!out.idempotent_replay)await audit(req,'Supplier Payment',String(supplierId),branchId,null,
   {record:'Supplier #'+supplierId,amount:out.amount,after:{due:out.current_due}});reply.code(201);return out;});
 app.get('/supplier-payments',{preHandler:requirePerm('supplierpayment','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'sp.branch_id');
  const rows=await q(`SELECT sp.*,s.company_name supplier_name,u.full_name created_by_name
   FROM supplier_payments sp JOIN suppliers s ON s.id=sp.supplier_id
   LEFT JOIN users u ON u.id=sp.created_by WHERE ${scope.sql}
   ORDER BY sp.id DESC LIMIT 200`,scope.params);
  return{data:rows};});
 // Supplier refund/advance records: purchase-return + price-edit
 // refunds, Supplier category only — never POS sale/income rows.
 app.get('/supplier-refunds',{preHandler:requirePerm('supplierpayment','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'l.branch_id');
  const rows=await q(`SELECT l.id,l.entry_date date,l.branch_id,l.type,
    'Supplier' category,l.amount refund,l.ref_id purchase_id,
    p.purchase_no,p.supplier_id,p.supplier_name,a.name account_name
   FROM cash_ledger l JOIN purchases p ON p.id=l.ref_id
   LEFT JOIN accounts a ON a.id=l.account_id
   WHERE l.ref_type='purchase'
    AND l.type IN ('purchase_return','supplier_refund') AND ${scope.sql}
   ORDER BY l.id DESC LIMIT 200`,scope.params);
  const total=rows.reduce((x,r)=>x+Number(r.refund||0),0);
  return{data:rows,supplier_refunds:rows,category:'Supplier',
   totals:{refund:total,count:rows.length}};});
 // Full supplier payment edit: reverse exact allocation, reallocate to
 // the newly selected invoice (or opening/oldest when none selected),
 // update the single ledger row. Refresh persists every field.
 app.put('/supplier-payments/:id',{preHandler:requirePerm('supplierpayment','edit')},
  async req=>{
  const spid=reqId(req.params.id,'Supplier payment');const b=req.body||{};
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'supplier_payment_edit',null);
   if(idem.replay)return idem.replay;
   const sp=await one(`SELECT * FROM supplier_payments WHERE id=? FOR UPDATE`,
    [spid],conn);
   if(!sp)throw notFound('Supplier payment not found');
   assertMoneyDeleteBranch(req,sp.branch_id);
   const supplierId=b.supplier_id!==undefined?reqId(b.supplier_id,'Supplier')
    :Number(sp.supplier_id);
   const amountC=cents(b.amount!==undefined?b.amount:sp.amount);
   if(amountC<=0)throw bad('Payment amount required');
   const branchId=b.branch_id!==undefined
    ?await moneyBranch(req,b.branch_id,[b.account_id]):Number(sp.branch_id);
   const date=/^\d{4}-\d{2}-\d{2}$/.test(b.date||'')
    ?b.date:String(sp.payment_date).slice(0,10);
   const accountId=await resolveAccountId(conn,
    b.account_id!==undefined?b.account_id:sp.account_id,branchId);
   await assertDatesOpen(conn,{branchId:sp.branch_id,accountId:sp.account_id,
    userId:req.user.id,label:'Supplier payment edit'},
    [String(sp.payment_date).slice(0,10),dhakaToday()]);
   await assertDatesOpen(conn,{branchId,accountId,userId:req.user.id,
    label:'Supplier payment edit'},[date,dhakaToday()]);
   const selectedPurchaseId=b.purchase_id!==undefined?id(b.purchase_id)
    :(sp.purchase_id?Number(sp.purchase_id):null);
   const supRow=await one(`SELECT branch_id FROM suppliers WHERE id=? FOR UPDATE`,[supplierId],conn);
   if(!supRow)throw notFound('Supplier not found');
   assertEntityBranch(req,supRow.branch_id,'Supplier');
   const reversed=await reverseAllocations(conn,'supplier_payment',spid);
   if(reversed===null){
    // Legacy payment without allocation rows: total-exact reversal
    // (newest purchase payment first, remainder opening due).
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
   }
   let capC;
   if(selectedPurchaseId){
    const pur=await one(`SELECT supplier_id,branch_id,status,due FROM purchases WHERE id=? FOR UPDATE`,[selectedPurchaseId],conn);
    if(!pur||Number(pur.supplier_id)!==supplierId)
     throw bad('Selected purchase does not belong to this supplier');
    if(Number(pur.branch_id)!==Number(branchId))
     throw bad('Selected purchase belongs to another branch — pay it from that branch');
    if(pur.status!=='completed')throw bad('Selected purchase is not completed');
    capC=cents(pur.due);
   }else capC=await supplierBranchDueC(conn,supplierId,branchId);
   if(amountC>capC)throw bad(`Payment cannot exceed ${selectedPurchaseId?'selected purchase':'supplier'} due ${taka(capC)}`);
   await q(`UPDATE supplier_payments SET supplier_id=?,branch_id=?,
     account_id=?,purchase_id=?,amount=?,payment_date=?,note=?,
     expense_category=?,supplier_group=? WHERE id=?`,
    [supplierId,branchId,accountId,selectedPurchaseId,taka(amountC),date,
     b.note!==undefined?clean(b.note):sp.note,
     b.expense_category!==undefined?clean(b.expense_category,80):sp.expense_category,
     b.supplier_group!==undefined?clean(b.supplier_group,80):sp.supplier_group,
     spid],conn);
   const allocations=await allocateSupplier(conn,{supplierId,amountC,
    selectedPurchaseId,branchId,sourceType:'supplier_payment',sourceId:spid});
   const led=await q(`SELECT id FROM cash_ledger WHERE ref_type='supplier_payment'
    AND ref_id=? AND type='supplier_payment' ORDER BY id FOR UPDATE`,[spid],conn);
   if(led.length){
    await q(`UPDATE cash_ledger SET account_id=?,branch_id=?,amount=?,
     entry_date=? WHERE id=?`,[accountId,branchId,-taka(amountC),date,led[0].id],conn);
    for(const extra of led.slice(1))
     await q(`DELETE FROM cash_ledger WHERE id=?`,[extra.id],conn);
   }else await ledger(conn,{accountId,branchId,type:'supplier_payment',
    amount:-taka(amountC),refType:'supplier_payment',refId:spid,date,
    userId:req.user.id});
   const result={ok:true,id:spid,supplier_id:supplierId,branch_id:branchId,
    purchase_id:selectedPurchaseId,amount:taka(amountC),date,allocations,
    current_due:['admin','superadmin'].includes(req.user.role)?await supplierDue(supplierId,conn):taka(capC-amountC)};
   await idemComplete(conn,idem,result,spid);return result;});
  if(!out.idempotent_replay)await audit(req,'Supplier Payment Edit',String(spid),out.branch_id);
  return out;});
 // Account visibility scope: own assigned branch accounts + global
 // (branch_id NULL) accounts; Admin without a branch filter sees all.
 // Ledger/balance sums follow the same branch scope so a global
 // account's balance never reveals other branches' cash movement.
 function accountScope(req){
  if(req.branchId)return{
   acc:{sql:`(a.branch_id=? OR a.branch_id IS NULL)`,params:[req.branchId]},
   led:{sql:`l.branch_id=?`,params:[req.branchId]}};
  if(['admin','superadmin'].includes(req.user.role))return{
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
  else if(!['admin','superadmin'].includes(req.user.role))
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
  // Branch user's new account belongs to their branch (never
  // silently global — a global account is Admin-managed); Admin
  // without a branch_id creates a global account.
  const branchId=newEntityBranch(req,req.body.branch_id,'Account');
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
  let openingC=cents(cur.opening_balance);
  if(req.body.opening_balance!==undefined){
   const n=Number(req.body.opening_balance);
   if(!Number.isFinite(n))throw bad('Opening balance must be a valid amount');
   openingC=cents(n);}
  await q(`UPDATE accounts SET name=?,type=?,status=?,opening_balance=? WHERE id=?`,
   [clean(req.body.name,100)||cur.name,clean(req.body.type,40)||cur.type,
    req.body.status||cur.status,taka(openingC),aid]);
  await audit(req,'Account Update',
   `${cur.name} opening ${cur.opening_balance} -> ${taka(openingC)}`,cur.branch_id);
  return{ok:true,id:aid,opening_balance:taka(openingC)};});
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
  const date=req.body.date||dhakaToday();
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'expense',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,accountId:id(req.body.account_id),userId:req.user.id,label:'Expense'},[date]);
   const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
   const r=await q(`INSERT INTO expenses(branch_id,account_id,title,category,subcategory,
     amount,expense_date,created_by) VALUES(?,?,?,?,?,?,?,?)`,
    [branchId,accountId,reqStr(req.body.title,'Expense title',160),
     clean(req.body.category,80),clean(req.body.subcategory,80),taka(amountC),date,req.user.id],conn);
   await ledger(conn,{accountId,branchId,type:'expense',amount:-taka(amountC),
    refType:'expense',refId:r.insertId,date,userId:req.user.id});
   const result={id:r.insertId};
   await idemComplete(conn,idem,result,r.insertId);return result;});
  if(!out.idempotent_replay)await audit(req,'Expense',req.body.title,branchId,null,
   {record:clean(req.body.title,160),amount:taka(amountC),
    category:clean(req.body.category,80)});reply.code(201);return out;});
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
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'expense_delete',null);
   if(idem.replay)return idem.replay;
   const e=await one(`SELECT * FROM expenses WHERE id=? FOR UPDATE`,[eid],conn);
   if(!e||e.status==='deleted')throw notFound('Expense not found');
   assertMoneyDeleteBranch(req,e.branch_id);
   await assertDatesOpen(conn,{branchId:e.branch_id,accountId:e.account_id,userId:req.user.id,label:'Expense delete'},[e.expense_date,dhakaToday()]);
   await q(`UPDATE expenses SET status='deleted' WHERE id=?`,[eid],conn);
   await ledger(conn,{accountId:await ledgerAccountId(conn,e.account_id,e.branch_id),
    branchId:e.branch_id,type:'expense_delete',
    amount:Number(e.amount),refType:'expense',refId:eid,userId:req.user.id});
   await logDeleted(conn,req,{branchId:e.branch_id,type:'expense',recordId:eid,
    recordNo:'EXP-'+eid,party:e.category||e.title,amount:e.amount,cause,
    detail:`Expense ${e.title}${e.category?' ('+e.category+')':''} — ${e.amount}, date ${e.expense_date||''}`});
   const result={ok:true,id:eid};await idemComplete(conn,idem,result,eid);return result;});
  if(!out.idempotent_replay)await audit(req,'Expense Delete',String(eid));return out;});
 app.post('/transfers',{preHandler:requirePerm('transfer','create')},async(req,reply)=>{
  const fromId=reqId(req.body.from_account_id,'From account');
  const toId=reqId(req.body.to_account_id,'To account');
  if(fromId===toId)throw bad('From and To account cannot be same');
  const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Transfer amount required');
  const branchId=await moneyBranch(req,req.body.branch_id,[fromId,toId]);
  const date=req.body.date||dhakaToday();
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'transfer',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,accountId:fromId,userId:req.user.id,label:'Transfer'},[date]);
   await assertDatesOpen(conn,{branchId,accountId:toId,userId:req.user.id,label:'Transfer'},[date]);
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
   const result={id:r.insertId};
   await idemComplete(conn,idem,result,r.insertId);return result;});
  if(!out.idempotent_replay)await audit(req,'Transfer',String(amountC/100),branchId,null,
   {record:'Transfer #'+out.id,amount:taka(amountC)});reply.code(201);return out;});
 app.delete('/supplier-payments/:id',{preHandler:requirePerm('supplierpayment','delete')},
  async req=>{
  const spid=reqId(req.params.id,'Supplier payment');const cause=deleteCause(req);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'supplier_payment_delete',null);
   if(idem.replay)return idem.replay;
   const sp=await one(`SELECT sp.*,s.company_name supplier_name FROM supplier_payments sp
    LEFT JOIN suppliers s ON s.id=sp.supplier_id WHERE sp.id=? FOR UPDATE`,[spid],conn);
   if(!sp)throw notFound('Supplier payment not found');
   assertMoneyDeleteBranch(req,sp.branch_id);
   await assertDatesOpen(conn,{branchId:sp.branch_id,accountId:sp.account_id,userId:req.user.id,label:'Supplier payment delete'},[sp.payment_date,dhakaToday()]);
   // Exact allocation reversal; legacy rows (no allocation records)
   // fall back to total-exact newest-first reversal.
   const reversed=await reverseAllocations(conn,'supplier_payment',spid);
   let left=reversed===null?cents(sp.amount):0;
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
    detail:`Supplier payment ${sp.amount} to ${sp.supplier_name||'supplier'} on ${sp.payment_date||''}`});
   const result={ok:true,id:spid};await idemComplete(conn,idem,result,spid);return result;});
  if(!out.idempotent_replay)await audit(req,'Supplier Payment Delete',String(spid));return out;});
 app.delete('/transfers/:id',{preHandler:requirePerm('transfer','delete')},async req=>{
  const tid=reqId(req.params.id,'Transfer');const cause=deleteCause(req);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'transfer_delete',null);
   if(idem.replay)return idem.replay;
   const t=await one(`SELECT t.*,fa.name from_name,ta.name to_name FROM transfers t
    LEFT JOIN accounts fa ON fa.id=t.from_account_id
    LEFT JOIN accounts ta ON ta.id=t.to_account_id WHERE t.id=? FOR UPDATE`,[tid],conn);
   if(!t)throw notFound('Transfer not found');
   assertMoneyDeleteBranch(req,t.branch_id);
   await assertDatesOpen(conn,{branchId:t.branch_id,accountId:t.from_account_id,userId:req.user.id,label:'Transfer delete'},[t.transfer_date,dhakaToday()]);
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
    detail:`Transfer ${t.amount} from ${t.from_name||'account'} to ${t.to_name||'account'} on ${t.transfer_date||''}`});
   const result={ok:true,id:tid};await idemComplete(conn,idem,result,tid);return result;});
  if(!out.idempotent_replay)await audit(req,'Transfer Delete',String(tid));return out;});

 app.put('/expenses/:id',{preHandler:requirePerm('expense','edit')},async req=>{
  const eid=reqId(req.params.id,'Expense');const b=req.body||{};
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'expense_edit',null);
   if(idem.replay)return idem.replay;
   const e=await one(`SELECT * FROM expenses WHERE id=? FOR UPDATE`,[eid],conn);
   if(!e||e.status==='deleted')throw notFound('Expense not found');
   assertMoneyDeleteBranch(req,e.branch_id);
   const branchId=b.branch_id!==undefined?await moneyBranch(req,b.branch_id,[b.account_id]):Number(e.branch_id);
   const amountC=cents(b.amount!==undefined?b.amount:e.amount);
   if(amountC<=0)throw bad('Expense amount required');
   const date=/^\d{4}-\d{2}-\d{2}$/.test(b.date||'')?b.date:String(e.expense_date).slice(0,10);
   const accountId=await resolveAccountId(conn,b.account_id!==undefined?b.account_id:e.account_id,branchId);
   await assertDatesOpen(conn,{branchId:e.branch_id,accountId:e.account_id,userId:req.user.id,label:'Expense edit'},[String(e.expense_date).slice(0,10),dhakaToday()]);
   await assertDatesOpen(conn,{branchId,accountId,userId:req.user.id,label:'Expense edit'},[date,dhakaToday()]);
   await q(`UPDATE expenses SET branch_id=?,account_id=?,title=?,category=?,subcategory=?,amount=?,expense_date=? WHERE id=?`,
    [branchId,accountId,b.title!==undefined?reqStr(b.title,'Expense title',160):e.title,
     b.category!==undefined?clean(b.category,80):e.category,
     b.subcategory!==undefined?clean(b.subcategory,80):e.subcategory,
     taka(amountC),date,eid],conn);
   const led=await q(`SELECT id FROM cash_ledger WHERE ref_type='expense' AND ref_id=? AND type='expense' ORDER BY id FOR UPDATE`,[eid],conn);
   if(led.length){await q(`UPDATE cash_ledger SET account_id=?,branch_id=?,amount=?,entry_date=? WHERE id=?`,
     [accountId,branchId,-taka(amountC),date,led[0].id],conn);
    for(const x of led.slice(1))await q(`DELETE FROM cash_ledger WHERE id=?`,[x.id],conn);}
   else await ledger(conn,{accountId,branchId,type:'expense',amount:-taka(amountC),refType:'expense',refId:eid,date,userId:req.user.id});
   const result={ok:true,id:eid,amount:taka(amountC),date};
   await idemComplete(conn,idem,result,eid);return result;});
  if(!out.idempotent_replay)await audit(req,'Expense Edit',String(eid));return out;});
 app.put('/transfers/:id',{preHandler:requirePerm('transfer','edit')},async req=>{
  const tid=reqId(req.params.id,'Transfer');const b=req.body||{};
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'transfer_edit',null);
   if(idem.replay)return idem.replay;
   const t=await one(`SELECT * FROM transfers WHERE id=? FOR UPDATE`,[tid],conn);
   if(!t)throw notFound('Transfer not found');
   assertMoneyDeleteBranch(req,t.branch_id);
   const fromId=b.from_account_id!==undefined?reqId(b.from_account_id,'From account'):Number(t.from_account_id);
   const toId=b.to_account_id!==undefined?reqId(b.to_account_id,'To account'):Number(t.to_account_id);
   if(fromId===toId)throw bad('From and To account cannot be same');
   const amountC=cents(b.amount!==undefined?b.amount:t.amount);
   if(amountC<=0)throw bad('Transfer amount required');
   const branchId=b.branch_id!==undefined?await moneyBranch(req,b.branch_id,[fromId,toId]):Number(t.branch_id);
   const date=/^\d{4}-\d{2}-\d{2}$/.test(b.date||'')?b.date:String(t.transfer_date).slice(0,10);
   await resolveAccountId(conn,fromId,branchId);await resolveAccountId(conn,toId,branchId);
   await assertDatesOpen(conn,{branchId:t.branch_id,accountId:t.from_account_id,userId:req.user.id,label:'Transfer edit'},[String(t.transfer_date).slice(0,10),dhakaToday()]);
   await assertDatesOpen(conn,{branchId,accountId:fromId,userId:req.user.id,label:'Transfer edit'},[date,dhakaToday()]);
   await assertDatesOpen(conn,{branchId,accountId:toId,userId:req.user.id,label:'Transfer edit'},[date,dhakaToday()]);
   await q(`UPDATE transfers SET from_account_id=?,to_account_id=?,branch_id=?,amount=?,transfer_date=?,note=? WHERE id=?`,
    [fromId,toId,branchId,taka(amountC),date,b.note!==undefined?clean(b.note):t.note,tid],conn);
   await q(`DELETE FROM cash_ledger WHERE ref_type='transfer' AND ref_id=? AND type IN ('transfer_out','transfer_in')`,[tid],conn);
   await ledger(conn,{accountId:fromId,branchId,type:'transfer_out',amount:-taka(amountC),refType:'transfer',refId:tid,date,userId:req.user.id});
   await ledger(conn,{accountId:toId,branchId,type:'transfer_in',amount:taka(amountC),refType:'transfer',refId:tid,date,userId:req.user.id});
   const result={ok:true,id:tid,amount:taka(amountC),date};
   await idemComplete(conn,idem,result,tid);return result;});
  if(!out.idempotent_replay)await audit(req,'Transfer Edit',String(tid));return out;});
 app.get('/statement',{preHandler:requirePerm('statement','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const{from,to}=dateRange(req.query);const p=paging(req.query);
  const accountId=id(req.query.account_id);
  if(accountId){
   const acc=await one(`SELECT branch_id FROM accounts WHERE id=?`,[accountId]);
   if(!acc)throw notFound('Account not found');
   if(acc.branch_id&&((req.branchId&&Number(acc.branch_id)!==Number(req.branchId))
     ||(!['admin','superadmin'].includes(req.user.role)
       &&!req.user.branch_ids.includes(Number(acc.branch_id)))))
    throw forbidden('You can only access your assigned branch');}
  /* Anchored-balance math, identical to dashboard/day-closing/balance
     report: per account, base = opening_balance minus applied Opening
     Balance entries; the latest anchor (entry_date,id) on/before a day
     replaces base+prior ledger, ledger from the anchor date adds on
     (same-date anchors: latest wins). Account scope decides inclusion
     (global account counted once in every branch view and once in
     all-account), never the opening entry's branch. Ledger scope:
     selected branch = selected + global (NULL) rows; all-account =
     all allowed branches + global rows, global counted once. */
  const accScope=accountScope(req);
  const accounts=await q(`SELECT a.id,a.name,a.branch_id,
    a.opening_balance-COALESCE((SELECT SUM(CASE
      WHEN o.direction='payable' THEN -o.amount ELSE o.amount END)
     FROM opening_balances o WHERE o.account_id=a.id AND o.applied=1
     AND o.balance_type IN ('cash','bank_mfs')),0) base
   FROM accounts a WHERE ${accountId?'a.id=?'
     :`a.status='active' AND ${accScope.acc.sql}`}`,
   accountId?[accountId]:accScope.acc.params);
  const accIds=accounts.map(a=>a.id);
  const ledScope=req.branchId
   ?{sql:`(l.branch_id=? OR l.branch_id IS NULL)`,params:[req.branchId]}
   :['admin','superadmin'].includes(req.user.role)?{sql:'1=1',params:[]}
   :req.user.branch_ids.length
    ?{sql:`(l.branch_id IN (${req.user.branch_ids.map(()=>'?').join(',')})
       OR l.branch_id IS NULL)`,params:[...req.user.branch_ids]}
    :{sql:`l.branch_id IS NULL`,params:[]};
  const inAcc=accIds.length
   ?`l.account_id IN (${accIds.map(()=>'?').join(',')})`:'1=0';
  const where=[`l.entry_date BETWEEN ? AND ?`,ledScope.sql,inAcc,
   `l.type NOT IN ('advance_booking','advance_refund')`];
  const args=[from,to,...ledScope.params,...accIds];
  const anchorsRaw=accIds.length?await q(`SELECT o.account_id,o.applied,
    o.source_closing_id,
    DATE_FORMAT(o.entry_date,'%Y-%m-%d') date,
    CASE WHEN o.direction='payable' THEN -o.amount ELSE o.amount END delta
   FROM opening_balances o JOIN accounts a ON a.id=o.account_id
   WHERE o.account_id IN (${accIds.map(()=>'?').join(',')})
    AND o.balance_type IN ('cash','bank_mfs')
    AND (o.applied=1 OR o.source_closing_id IS NOT NULL)
   ORDER BY o.entry_date,o.id`,accIds):[];
  // Opening entries are additive (5000+2000=7000, counted once);
  // a carried-closing anchor is absolute and resets the running sum.
  const anchors=[];const runBy={};
  for(const o of anchorsRaw){
   runBy[o.account_id]=o.source_closing_id?cents(o.delta)
    :(runBy[o.account_id]||0)+cents(o.delta);
   anchors.push({...o,delta:taka(runBy[o.account_id])});}
  const daily=accIds.length?await q(`SELECT l.account_id,
    DATE_FORMAT(l.entry_date,'%Y-%m-%d') date,
    COALESCE(SUM(l.amount),0) net FROM cash_ledger l
   WHERE ${ledScope.sql} AND ${inAcc}
    AND l.type NOT IN ('advance_booking','advance_refund')
    AND l.entry_date<=?
   GROUP BY l.account_id,l.entry_date`,
   [...ledScope.params,...accIds,to]):[];
  const anchBy={},ledBy={};
  for(const o of anchors)(anchBy[o.account_id]||=[]).push(
   {date:o.date,deltaC:cents(o.delta)});
  for(const r of daily)(ledBy[r.account_id]||=[]).push(
   {date:r.date,netC:cents(r.net)});
  // anchoredBalance mirror (frontend + closeCompute): latest anchor
  // on/before day wins; prior ledger never double-counted.
  const anchoredC=(acc,day)=>{
   const anch=anchBy[acc.id]||[],led=ledBy[acc.id]||[];
   const past=anch.filter(o=>o.date<=day);
   if(past.length){const a=past[past.length-1];
    return a.deltaC+past.filter(o=>o.date>a.date)
      .reduce((x,o)=>x+o.deltaC,0)
     +led.filter(r=>r.date>=a.date&&r.date<=day)
      .reduce((x,r)=>x+r.netC,0);}
   return cents(acc.base)+led.filter(r=>r.date<=day)
    .reduce((x,r)=>x+r.netC,0);};
  const ledOnC=(acc,day)=>(ledBy[acc.id]||[])
   .filter(r=>r.date===day).reduce((x,r)=>x+r.netC,0);
  let openingC=0,closingC=0;
  const balBy={};
  for(const acc of accounts){
   balBy[acc.id]=anchoredC(acc,from)-ledOnC(acc,from);
   openingC+=balBy[acc.id];closingC+=anchoredC(acc,to);}
  const rows=await q(`SELECT l.*,a.name account_name,b.name branch_name,
    u.full_name created_by_name
   FROM cash_ledger l JOIN accounts a ON a.id=l.account_id
   LEFT JOIN branches b ON b.id=l.branch_id
   LEFT JOIN users u ON u.id=l.created_by
   WHERE ${where.join(' AND ')} ORDER BY l.entry_date,l.id LIMIT ? OFFSET ?`,
   [...args,p.limit,p.offset]);
  const totalRows=(await one(`SELECT COUNT(*) c FROM cash_ledger l
   WHERE ${where.join(' AND ')}`,args)).c;
  // Running balance across pages + anchor resets inside the range:
  // replay grouped pre-page nets and anchor dates in date order.
  if(rows.length){
   const firstDate=String(rows[0].entry_date instanceof Date
    ?rows[0].entry_date.toISOString():rows[0].entry_date).slice(0,10);
   const pre=p.offset?await q(`SELECT account_id,
     DATE_FORMAT(entry_date,'%Y-%m-%d') date,
     COALESCE(SUM(amount),0) net FROM (
      SELECT l.account_id,l.entry_date,l.amount FROM cash_ledger l
      WHERE ${where.join(' AND ')}
      ORDER BY l.entry_date,l.id LIMIT ?) pre
     GROUP BY account_id,entry_date`,[...args,p.offset]):[];
   const events=[];
   for(const acc of accounts)for(const o of anchBy[acc.id]||[])
    if(o.date>from&&o.date<=firstDate)
     events.push({date:o.date,kind:0,account_id:acc.id,deltaC:o.deltaC});
   for(const r of pre)events.push({date:r.date,kind:1,
    account_id:r.account_id,netC:cents(r.net)});
   events.sort((x,y)=>x.date<y.date?-1:x.date>y.date?1:x.kind-y.kind);
   for(const e of events){
    if(e.kind===0)balBy[e.account_id]=e.deltaC;
    else balBy[e.account_id]=(balBy[e.account_id]||0)+e.netC;}
   let curDate=firstDate;
   for(const r of rows){
    const d=String(r.entry_date instanceof Date
     ?r.entry_date.toISOString():r.entry_date).slice(0,10);
    if(d>curDate){ // anchor reset at start of each new date in page
     for(const acc of accounts){
      const todays=(anchBy[acc.id]||[]).filter(o=>o.date>curDate&&o.date<=d);
      if(todays.length)balBy[acc.id]=todays[todays.length-1].deltaC;}
     curDate=d;}
    balBy[r.account_id]=(balBy[r.account_id]||0)+cents(r.amount);
    r.running_balance=taka(Object.values(balBy)
     .reduce((x,v)=>x+v,0));}}
  const totals=await one(`SELECT
    COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) total_in,
    COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) total_out
   FROM cash_ledger l WHERE ${where.join(' AND ')}`,args);
  const inC=cents(totals.total_in),outC=cents(totals.total_out);
  return{from,to,opening_balance:taka(openingC),
   total_in:taka(inC),total_out:taka(outC),
   closing_balance:taka(closingC),
   anchor_adjustment:taka(closingC-openingC-inC+outC),
   account_opening:accounts.map(a=>({account_id:a.id,
    branch_id:a.branch_id,opening:taka(cents(a.base))})),
   balance_anchors:anchors.map(o=>({account_id:o.account_id,
    date:o.date,delta:Number(o.delta)})),
   opening_records:anchors.map(o=>({account_id:o.account_id,
    date:o.date,delta:Number(o.delta)})),
   ...pageOut(rows,Number(totalRows),p),data:rows};});
};
