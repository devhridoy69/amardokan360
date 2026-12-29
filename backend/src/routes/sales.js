'use strict';
const {dhakaToday}=require('../dhaka-date');
const crypto=require('crypto');
const {q,one,tx}=require('../db');
const {requireAuth,requirePerm,requireAnyPerm,requireExcRet,resolveBranch,branchScope,assertEntityBranch}=require('../middleware');
const {clean,reqId,id,notFound,bad,HttpError,audit,like,paging,pageOut,dateRange,
 ledger,customerDue,defaultAccountId,resolveAccountId,ledgerAccountId,
 moneyBranch,assertMoneyDeleteBranch,deleteCause,logDeleted}=require('../helpers');
const {can,canCustomDiscount}=require('../permissions');
const canSeeCost=u=>['superadmin','admin'].includes(u.role)
 ||can(u,'purchase','view')||can(u,'purchaseinvoicelist','view')
 ||can(u,'newproduct','create')||can(u,'newproduct','edit')
 ||can(u,'salesprofit','view')||can(u,'costprice','view');
const {cents,taka}=require('../money');
const {idemBegin,idemComplete}=require('../idempotency');
const {assertDatesOpen}=require('../locked');
const {reservedQty}=require('../reserve');
const {allocateCustomer,reverseAllocations,allocRows,applyAllocations,customerBranchDueC}=require('../allocations');
const amountOf=(v,unit,baseC)=>unit==='%'?Math.round(baseC*(Number(v)||0)/100):cents(v);
/* Default-account branch scope: helpers' configured default may belong
   to another branch; never post this branch's cash there. Fall back to
   this branch's (then a global) active account, else fail in English. */
async function branchAccountId(conn,accountId,branchId){
 if(!accountId)return accountId;
 const a=await one(`SELECT id,branch_id FROM accounts WHERE id=?`,[accountId],conn);
 if(!a||!a.branch_id||Number(a.branch_id)===Number(branchId))return accountId;
 const alt=await one(`SELECT id FROM accounts WHERE status='active'
  AND (branch_id=? OR branch_id IS NULL)
  ORDER BY (branch_id=?) DESC,id LIMIT 1`,[branchId,branchId],conn);
 if(!alt)throw bad('Default account belongs to another branch — create or select an account for this branch');
 return alt.id;}
async function loyalty(conn){
 const s=await one(`SELECT v FROM settings WHERE k='loyalty'`,[],conn).catch(()=>null);
 let cfg={enabled:true,money_amount:100,points:1,validity_days:365,expiry_date:null};
 if(s)try{cfg={...cfg,...JSON.parse(s.v)};}catch{}
 return cfg;}
// opts.salePricing: POS sale/draft submission — Custom Discount
// permission gates any reduction beyond the product's fixed branch
// discount. Exchange keeps the old behaviour (no opts passed).
async function buildLines(conn,branchId,items,isDraft,extraAvail={},opts={}){
 const merged=new Map();
 for(const it of items){
  const qty=Number(it.qty);if(!(qty>0)||qty>100000)throw bad('Invalid quantity');
  if(it.custom_barcode_id){
   const cid=reqId(it.custom_barcode_id,'Custom barcode');
   const key='cb:'+cid;
   const cur=merged.get(key)||{custom_barcode_id:cid,qty:0,description:it.description};
   cur.qty+=qty;merged.set(key,cur);continue;}
  const pid=reqId(it.product_id,'Product');
  const cur=merged.get(pid)||{product_id:pid,qty:0,discount:it.discount,rate:it.rate,sell_price:it.sell_price,price:it.price,description:it.description};
  cur.qty+=qty;merged.set(pid,cur);}
 const lines=[];let subtotalC=0,costC=0;
 for(const it of [...merged.values()].sort((a,b)=>(a.product_id||0)-(b.product_id||0))){
  if(it.custom_barcode_id){
   // Custom barcode = label-only loose item: server price/discount,
   // this branch only, no stock/reserve movement.
   const cb=await one(`SELECT * FROM custom_barcode_products WHERE id=? FOR UPDATE`,
    [it.custom_barcode_id],conn);
   if(!cb)throw bad('Custom barcode product not found — refresh and scan again');
   if(Number(cb.branch_id)!==Number(branchId))
    throw bad('This custom barcode belongs to another branch — it cannot be sold from this branch');
   const rateC=cents(cb.price),discC=Math.min(rateC,cents(cb.discount||0));
   const priceC=rateC-discC,lineC=Math.round(priceC*it.qty);
   lines.push({product_id:null,custom_barcode_id:cb.id,qty:it.qty,
    name:cb.name,product_name:cb.name,code:cb.code,barcode:cb.code,
    group_name:'Custom Barcode',group:'Custom Barcode',unit:'Pcs',
    rate:taka(rateC),discount:taka(discC),price:taka(priceC),
    buy_price:0,line_total:taka(lineC),description:it.description||null});
   subtotalC+=lineC;continue;}
  const row=await one(`SELECT p.name,p.barcode,p.group_name,p.unit,p.sell_price,p.buy_price,bs.qty,bs.discount
   FROM products p LEFT JOIN branch_stock bs
     ON bs.product_id=p.id AND bs.branch_id=?
   WHERE p.id=? AND p.status='active' FOR UPDATE`,[branchId,it.product_id],conn);
  if(!row)throw bad('A product is not available in this branch');
  // Booked advance-booking qty is reserved for that customer and is
  // not available to POS/draft/exchange, even though it is still
  // physically in branch_stock until the booking converts.
  const reserved=await reservedQty(conn,branchId,it.product_id);
  const physical=Number(row.qty||0)+(extraAvail[it.product_id]||0);
  if(physical-reserved<it.qty){
   const available=Math.max(0,physical-reserved);
   throw new HttpError(400,available<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
    available<=0
     ?`Out of stock: ${row.name} — available 0`
     :`Not enough stock for ${row.name} — available ${available}, requested ${it.qty}`,
    {product_id:it.product_id,product_name:row.name,available,requested:it.qty});}
  const sellC=cents(row.sell_price);
  const maxDisc=sellC-cents(row.buy_price);
  let discount=it.discount!==undefined?Number(it.discount):Number(row.discount||0);
  if(opts.salePricing){
   // Fixed discount = branch discount set on the product (clamped to
   // the Buy Price floor). Anything beyond it is custom discount.
   const fixedDiscC=Math.max(0,Math.min(cents(row.discount||0),Math.max(0,maxDisc)));
   const subDiscC=it.discount!==undefined?cents(it.discount):fixedDiscC;
   const subRateC=it.rate!==undefined?cents(it.rate)
    :it.sell_price!==undefined?cents(it.sell_price):sellC;
   if(!opts.customDiscount){
    if(Math.abs(subRateC-sellC)>1||Math.abs(subDiscC-fixedDiscC)>1
     ||(it.price!==undefined&&Math.abs(cents(it.price)-(sellC-fixedDiscC))>1))
     throw bad(`Custom Discount permission required — ${row.name} must sell at its fixed price ৳${taka(sellC-fixedDiscC).toFixed(2)}. Extra discount is not allowed for your account.`);
    discount=taka(fixedDiscC);
   }else{
    // Manual rate reduction counts as discount: final = rate - item
    // discount, effective discount is measured from the sell price.
    const effDiscC=sellC-(subRateC-subDiscC);
    if(effDiscC>maxDisc)
     throw bad(`Discount for ${row.name} cannot take price below Purchase Price`);
    discount=taka(Math.max(0,effDiscC));
   }
  }
  if(cents(discount)<0||cents(discount)>maxDisc)
   throw bad(`Discount for ${row.name} cannot take price below Purchase Price`);
  const priceC=sellC-cents(discount);
  const lineC=Math.round(priceC*it.qty);
  lines.push({...it,name:row.name,product_name:row.name,
   code:row.barcode||'',barcode:row.barcode||'',
   group_name:row.group_name||'General',group:row.group_name||'General',
   unit:row.unit||'Pcs',rate:Number(row.sell_price),discount,
   price:taka(priceC),buy_price:Number(row.buy_price),line_total:taka(lineC)});
  subtotalC+=lineC;costC+=Math.round(cents(row.buy_price)*it.qty);}
 return{lines,subtotalC,costC};}
async function deductStock(conn,branchId,lines,sign=1){
 for(const l of lines){if(!l.product_id)continue; // custom barcode: no stock
  await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
   VALUES(?,?,?,0) ON DUPLICATE KEY UPDATE qty=qty-VALUES(qty)`,
  [branchId,l.product_id,sign*l.qty],conn);}}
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
async function applyExtraToDue(conn,customerId,extraC,excludeInvoiceId,sourceId,branchId){
 // Extra payment beyond bill: opening due first, then oldest invoice
 // due OF THIS BRANCH only — recorded exactly so delete/edit reverses it.
 await allocateCustomer(conn,{customerId,amountC:extraC,branchId,
  sourceType:'sale_extra',sourceId,excludeInvoiceId});
 return extraC;}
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
  const saleDate=b.sale_date||dhakaToday();
  const invoice=await tx(async conn=>{
   const idem=await idemBegin(conn,req,isDraft?'sale_draft':'sale',branchId);
   if(idem.replay)return idem.replay.invoice;
   await assertDatesOpen(conn,{branchId,accountId:id(b.account_id),userId:req.user.id,label:'Sale'},[saleDate]);
   if(!b.customer_id&&b.customer_name&&b.walking_customer!==true
    &&!/^(walking|walk[- ]?in)( customer)?$/i.test(String(b.customer_name).trim()))
    throw bad('Select the customer from the customer list — a typed name alone cannot be matched safely');
   let customer=null,previousDue=0;
   if(b.customer_id){customer=await one(`SELECT * FROM customers WHERE id=? AND status='active' FOR UPDATE`,
     [b.customer_id],conn);
    if(!customer)throw bad('Selected customer not found');
    if(customer.branch_id&&Number(customer.branch_id)!==Number(branchId))
     throw bad('Selected customer belongs to another branch');
    previousDue=taka(await customerBranchDueC(conn,customer.id,branchId));}
   const pointsUsed=0; // Points removed: never affects bill/payment.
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
   const {lines,subtotalC,costC}=await buildLines(conn,branchId,b.items,isDraft,extraAvail,
    {salePricing:true,customDiscount:canCustomDiscount(req.user)});
   let billDiscountC=b.discount_value!==undefined
    ?amountOf(b.discount_value,b.discount_unit,subtotalC):cents(b.bill_discount||0);
   if(!canCustomDiscount(req.user)&&billDiscountC>1)
    throw bad('Custom Discount permission required — invoice discount is not allowed for your account. Product fixed discount still applies.');
   billDiscountC=Math.min(billDiscountC,Math.max(0,subtotalC-costC));
   const transportC=b.transport_value!==undefined
    ?amountOf(b.transport_value,b.transport_unit,subtotalC):cents(b.transport||0);
   const vatC=b.vat_percent!==undefined
    ?amountOf(b.vat_percent,'%',Math.max(0,subtotalC-billDiscountC)):cents(b.vat||0);
   const totalC=Math.max(0,subtotalC-billDiscountC+vatC+transportC);
   let paymentC=isDraft?cents(b.payment||0):cents(b.payment??taka(totalC));
   const appliedC=Math.min(paymentC,totalC);
   const dueC=totalC-appliedC;
   if(!isDraft&&dueC>0&&!customer)throw bad('Walking customer cannot keep due — take full payment');
   if(!isDraft&&paymentC>totalC+cents(previousDue))
    throw bad(`Payment is too much: entered ৳${taka(paymentC).toFixed(2)}, but Total Bill ৳${taka(totalC).toFixed(2)} + Previous Due ৳${Number(previousDue).toFixed(2)} = maximum ৳${taka(totalC+cents(previousDue)).toFixed(2)} (extra ৳${taka(paymentC-totalC-cents(previousDue)).toFixed(2)}). Correct the payment and save again.`);
   const receiveC=cents(b.receive||0);
   const changeC=Math.max(0,receiveC-paymentC);
   const pointsEarned=0; // Points removed.
   // Completed sale must have a valid active account (cash ledger sync);
   // a draft moves no money, so it may keep a null account when none exists,
   // but a supplied account is still validated.
   const accountId=await branchAccountId(conn,isDraft&&!id(b.account_id)
    ?await defaultAccountId(conn,branchId)
    :await resolveAccountId(conn,b.account_id,branchId),branchId);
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
   for(const l of lines)await q(`INSERT INTO invoice_items(invoice_id,product_id,custom_barcode_id,product_name,
     description,rate,discount,price,buy_price,qty,line_total) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [r.insertId,l.product_id||null,l.custom_barcode_id||null,l.name,clean(l.description),l.rate,l.discount,l.price,
     l.buy_price,l.qty,l.line_total],conn);
   let customerPoints=customer?customer.points:0;
   if(customer&&!isDraft){
    if(paymentC>totalC)await applyExtraToDue(conn,customer.id,paymentC-totalC,r.insertId,r.insertId,branchId);
    customerPoints=0;}
   if(!isDraft)await ledger(conn,{accountId,branchId,type:'sale',amount:taka(paymentC),
     refType:'invoice',refId:r.insertId,date:saleDate,userId:req.user.id});
   const branchRow=await one(`SELECT name FROM branches WHERE id=?`,[branchId],conn);
   const accRow=accountId?await one(`SELECT name FROM accounts WHERE id=?`,[accountId],conn):null;
   const result={id:r.insertId,invoice_no:invoiceNo,branch_id:branchId,
    branch_name:branchRow?branchRow.name:'',created_by:req.user.id,
    customer_group:customer?.group_name||'',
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
    account:accRow?accRow.name:(clean(b.account,60)||'cash'),
    payment_method:clean(b.payment_method,60)||'COD',
    customer_note:clean(b.customer_note,500)||'',
    due_collection_date:b.due_collection_date||null,due_date:b.due_collection_date||null,
    sale_date:saleDate,date:saleDate,
    items:canSeeCost(req.user)?lines
     :lines.map(l=>({...l,buy_price:0})),
    created_at:new Date().toISOString()};
   await idemComplete(conn,idem,{invoice:result},result.id);return result;});
  await audit(req,isDraft?'Sale Draft':'Sale',invoice.invoice_no,branchId,null,
   {record:invoice.invoice_no,amount:invoice.total_bill,payment:invoice.payment,
    due:invoice.due,customer:invoice.customer_name||null,account:invoice.account||null});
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
  const invoices=await q(`SELECT i.*,b.name branch_name,u.full_name created_by_name,
   i.payment-COALESCE((SELECT SUM(ip.amount) FROM invoice_payments ip
    WHERE ip.invoice_id=i.id),0) initial_payment,0 points_earned,0 points_used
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
   await assertDatesOpen(conn,{branchId:dr.branch_id,accountId:dr.account_id,userId:req.user.id,label:'Draft sale'},[dr.sale_date,dhakaToday()]);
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
   const {lines,subtotalC,costC}=await buildLines(conn,branchId,b.items,true,extraAvail,
    {salePricing:true,customDiscount:canCustomDiscount(req.user)});
   // Legacy draft holds no reserve yet: deduct full qty now and mark
   // reserved, so a later delete releases exactly what was taken.
   if(dr.stock_reserved)await adjustReserve(conn,dr.branch_id,oldItems,branchId,lines);
   else await deductStock(conn,branchId,lines,1);
   let billDiscountC=b.discount_value!==undefined
    ?amountOf(b.discount_value,b.discount_unit,subtotalC):cents(b.bill_discount||0);
   if(!canCustomDiscount(req.user)&&billDiscountC>1)
    throw bad('Custom Discount permission required — invoice discount is not allowed for your account. Product fixed discount still applies.');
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
   await assertDatesOpen(conn,{branchId:inv.branch_id,accountId:inv.account_id,userId:req.user.id,label:'Draft delete'},[inv.sale_date,dhakaToday()]);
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
   const idem=await idemBegin(conn,req,'sale_return',null);
   if(idem.replay)return idem.replay;
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');
   resolveBranch(req,inv.branch_id);
   await assertDatesOpen(conn,{branchId:inv.branch_id,accountId:inv.account_id,userId:req.user.id,label:'Sale return'},[inv.sale_date,dhakaToday()]);
   if(inv.status!=='completed')throw bad('Only completed invoice can be returned');
   const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[invId],conn);
   const retItems=items.map(it=>({item_id:it.id,product_id:it.product_id,
    product_name:it.product_name,qty:Number(it.qty),
    qty_restored:Number(it.qty)-Number(it.returned_qty),
    returned_qty_before:Number(it.returned_qty),
    returned_qty_after:Number(it.qty)}));
   for(const it of items){const back=Number(it.qty)-Number(it.returned_qty);
    if(back>0&&it.product_id)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
      VALUES(?,?,?,0) ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)`,
     [inv.branch_id,it.product_id,back],conn);
    await q(`UPDATE invoice_items SET returned_qty=qty WHERE id=?`,[it.id],conn);}
   const refund=Number(inv.payment);
   await q(`UPDATE invoices SET status='returned',return_date=?,returned_by=?,
     returned_amount=total_bill,due=0 WHERE id=?`,[dhakaToday(),req.user.id,invId],conn);
   const retAccountId=id(req.body?.account_id)
    ?await branchAccountId(conn,await resolveAccountId(conn,req.body.account_id,inv.branch_id),inv.branch_id)
    :await ledgerAccountId(conn,inv.account_id,inv.branch_id);
   await ledger(conn,{accountId:retAccountId,
    branchId:inv.branch_id,type:'sale_return',
    amount:-refund,refType:'invoice',refId:invId,userId:req.user.id});
   const result={ok:true,invoice_no:inv.invoice_no,refund,
    due_cancelled:Number(inv.due),return_date:dhakaToday(),
    returned_by:req.user.id,total_bill:Number(inv.total_bill),
    vat:Number(inv.vat),transport:Number(inv.transport),
    points_earned:0,points_used:0};
   // Exact return event (actual Dhaka return date + returner) in the
   // audit meta: aggregates date/attribute the minus by this event,
   // and DELETE /invoices/:id/return reverses it exactly.
   await q(`INSERT INTO activity_logs(user_id,branch_id,action,details,ip,meta)
     VALUES(?,?,?,?,?,?)`,[req.user.id,inv.branch_id,'Sale Return',
     inv.invoice_no,req.ip||null,JSON.stringify({kind:'sale_return',
      invoice_id:invId,invoice_no:inv.invoice_no,
      sale_date:String(inv.sale_date).slice(0,10),return_date:dhakaToday(),
      returned_by:req.user.id,branch_id:inv.branch_id,
      customer_id:inv.customer_id,customer_name:inv.customer_name,
      refund,due_cancelled:Number(inv.due),
      total_bill:Number(inv.total_bill),subtotal:Number(inv.subtotal),
      discount:Number(inv.discount),vat:Number(inv.vat),
      transport:Number(inv.transport),cost_total:Number(inv.cost_total),
      profit:taka(cents(inv.total_bill)-cents(inv.cost_total)),
      points_earned:0,points_used:0,
      prev_returned_amount:Number(inv.returned_amount||0),
      prev_return_date:inv.return_date?String(inv.return_date).slice(0,10):null,
      prev_returned_by:inv.returned_by||null,items:retItems})],conn);
   await idemComplete(conn,idem,result,invId);return result;});
  return out;});
 app.post('/invoices/:id/exchange',{preHandler:requireExcRet('exchange')},async req=>{
  const invId=reqId(req.params.id,'Invoice');
  const returned=Array.isArray(req.body.returned_items)?req.body.returned_items:[];
  const newItems=Array.isArray(req.body.new_items)?req.body.new_items:[];
  if(!returned.length)throw bad('Select returned product');
  if(!newItems.length)
   throw bad('Add a new product to exchange.');
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'exchange',null);
   if(idem.replay)return idem.replay;
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');
   resolveBranch(req,inv.branch_id);
   await assertDatesOpen(conn,{branchId:inv.branch_id,accountId:inv.account_id,userId:req.user.id,label:'Exchange'},[inv.sale_date,dhakaToday()]);
   if(inv.status!=='completed')throw bad('Only completed invoice can be exchanged');
   // Remaining line value before this exchange (net of earlier returns).
   const beforeItems=await q(`SELECT * FROM invoice_items WHERE invoice_id=? FOR UPDATE`,
    [invId],conn);
   const lineOldC=beforeItems.reduce((a,it)=>a+Math.round(
    cents(it.price)*(Number(it.qty)-Number(it.returned_qty))),0);
   const buyOldC=beforeItems.reduce((a,it)=>a+Math.round(
    cents(it.buy_price)*(Number(it.qty)-Number(it.returned_qty))),0);
   let returnedC=0,returnedCostC=0;const retDetail=[];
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
     retDetail.push({product_id:pid,product_name:it.product_name,
      name:it.product_name,qty:take,price:Number(it.price),
      line_total:taka(Math.round(cents(it.price)*take))});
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
    );
   // Anchor to the invoice total (same as screen excTotals): diff is only
   // this exchange's delta vs the no-change baseline, so an earlier
   // exchange's returned value never re-enters the difference.
   const discountOldC=Math.min(cents(inv.discount),
    Math.max(0,lineOldC-buyOldC));
   const billBaseC=Math.max(0,lineOldC-discountOldC+cents(inv.transport)
    +cents(inv.vat));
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
   const pointsEarned=0; // Points removed.
   await q(`UPDATE invoices SET subtotal=?,discount=?,vat=?,total_bill=?,
     cost_total=?,payment=?,due=?,points_earned=?,
     returned_amount=returned_amount+?,return_date=?,returned_by=? WHERE id=?`,
    [taka(lineNewC),taka(discountC),taka(vatC),taka(totalC),taka(costC),
     taka(paymentC),taka(dueC),pointsEarned,taka(returnedC),dhakaToday(),req.user.id,invId],conn);

   // Over-balance block: a supplied cash payment may not exceed the
   // exchange extra actually due (refund side: no payment accepted).
   const suppliedPayC=req.body.payment!==undefined?cents(req.body.payment)
    :req.body.extra_paid!==undefined?cents(req.body.extra_paid):null;
   if(suppliedPayC!==null&&(suppliedPayC<0||suppliedPayC>extraC))
    throw bad(`Exchange payment cannot exceed exchange extra due ${taka(extraC)}`);
   if(refundC||extraC){
    const selAcc=id(req.body.account_id)||id(req.body.payment_account_id)
     ||id(req.body.refund_account_id);
    const exchAccountId=selAcc
     ?await branchAccountId(conn,await resolveAccountId(conn,selAcc,inv.branch_id),inv.branch_id)
     :await ledgerAccountId(conn,inv.account_id,inv.branch_id);
    if(refundC)await ledger(conn,{accountId:exchAccountId,branchId:inv.branch_id,
     type:'exchange_refund',amount:-taka(refundC),refType:'invoice',refId:invId,userId:req.user.id});
    if(extraC)await ledger(conn,{accountId:exchAccountId,branchId:inv.branch_id,
     type:'exchange_payment',amount:taka(extraC),refType:'invoice',refId:invId,userId:req.user.id});}
   const cashDiffC=extraC-refundC;
   const result={ok:true,invoice_no:inv.invoice_no,settle:settleMode,returned:taka(returnedC),new_value:taka(newC),
    difference:taka(diffC),diff:taka(diffC),cash_diff:taka(cashDiffC),
    due_diff:taka(diffC-cashDiffC),refund:taka(refundC),extra_paid:taka(extraC),
    vat_diff:taka(vatC-cents(inv.vat)),transport_diff:0,
    points_diff:0,
    exchange_date:dhakaToday(),exchanged_by:req.user.id,
    total_bill:taka(totalC),due:taka(dueC)};
   // Exact exchange event: net diff dated exchange day, attributed to
   // the exchanging user (gross sale stays with the seller/sale date).
   await q(`INSERT INTO activity_logs(user_id,branch_id,action,details,ip,meta)
     VALUES(?,?,?,?,?,?)`,[req.user.id,inv.branch_id,'Exchange',
     inv.invoice_no,req.ip||null,JSON.stringify({kind:'exchange',
      invoice_id:invId,invoice_no:inv.invoice_no,
      sale_date:String(inv.sale_date).slice(0,10),
      exchange_date:dhakaToday(),created_by:req.user.id,
      exchanged_by:req.user.id,branch_id:inv.branch_id,
      customer_id:inv.customer_id,customer_name:inv.customer_name,
      customer_mobile:inv.customer_mobile||'',
      returned_items:retDetail,
      new_items:lines.map(l=>({product_id:l.product_id,
       product_name:l.name,name:l.name,code:l.code||'',
       group_name:l.group_name||'General',qty:l.qty,price:l.price,
       line_total:l.line_total})),
      returned_value:taka(returnedC),new_value:taka(newC),
      diff:taka(diffC),cash_diff:taka(cashDiffC),
      due_diff:taka(diffC-cashDiffC),refund:taka(refundC),
      extra_paid:taka(extraC),settle:settleMode,
      subtotal_diff:taka(newC-returnedC),
      discount_diff:taka(discountC-cents(inv.discount)),
      vat_diff:taka(vatC-cents(inv.vat)),transport_diff:0,
      cost_diff:taka(costC-cents(inv.cost_total)),
      profit_diff:taka(diffC-(costC-cents(inv.cost_total))),
      points_diff:0,
      qty_diff:lines.reduce((a,l)=>a+Number(l.qty),0)
       -retDetail.reduce((a,l)=>a+Number(l.qty),0),
      total_bill_after:taka(totalC),due_after:taka(dueC)})],conn);
   await idemComplete(conn,idem,result,invId);return result;});
  return out;});
 // Delete a sales return = undo the return exactly: invoice becomes
 // completed again, stock out, due/account/points restored, return
 // minus removed from every report (status/return fields cleared).
 // Cause of Delete is mandatory and lands in Deleted Reports.
 app.delete('/invoices/:id/return',{preHandler:requireAnyPerm(
  [['returnlist','delete'],['invoicelist','delete']])},async req=>{
  const invId=reqId(req.params.id,'Invoice');const cause=deleteCause(req);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'sale_return_delete',null);
   if(idem.replay)return idem.replay;
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');resolveBranch(req,inv.branch_id);
   await assertDatesOpen(conn,{branchId:inv.branch_id,accountId:inv.account_id,
    userId:req.user.id,label:'Sale return delete'},
    [inv.sale_date,inv.return_date,dhakaToday()]);
   if(inv.status!=='returned')
    throw bad('Only a returned invoice return can be deleted');
   const ev=await one(`SELECT id,meta FROM activity_logs
     WHERE action='Sale Return' AND meta IS NOT NULL
      AND CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED)=?
     ORDER BY id DESC LIMIT 1`,[invId],conn).catch(()=>null);
   let meta=null;try{meta=ev?JSON.parse(ev.meta):null;}catch{}
   const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=? FOR UPDATE`,
    [invId],conn);
   const metaItems=meta&&Array.isArray(meta.items)?meta.items:null;
   // Stock out exactly what the return restocked (meta), else the
   // whole returned qty (legacy return with no event record).
   const deduct=[];
   if(metaItems)for(const mi of metaItems)
    if(Number(mi.qty_restored)>0)deduct.push(
     {product_id:mi.product_id,qty:Number(mi.qty_restored)});
   else for(const it of items)
    if(Number(it.returned_qty)>0)deduct.push(
     {product_id:it.product_id,qty:Number(it.returned_qty)});
   for(const d of deduct){
    const st=await one(`SELECT qty FROM branch_stock
      WHERE branch_id=? AND product_id=? FOR UPDATE`,
     [inv.branch_id,d.product_id],conn);
    const reserved=await reservedQty(conn,inv.branch_id,d.product_id);
    if(!st||Number(st.qty)-reserved<d.qty-0.0001)
     throw bad('Stock already sold or reserved for advance booking — this return cannot be deleted now');}
   await deductStock(conn,inv.branch_id,deduct,1);
   if(metaItems)for(const mi of metaItems)
    await q(`UPDATE invoice_items SET returned_qty=?
      WHERE invoice_id=? AND id=?`,
     [Number(mi.returned_qty_before||0),invId,mi.item_id],conn);
   else await q(`UPDATE invoice_items SET returned_qty=0 WHERE invoice_id=?`,
    [invId],conn);
   const refundC=meta?cents(meta.refund)
    :cents((await one(`SELECT COALESCE(-SUM(amount),0) r FROM cash_ledger
       WHERE ref_type='invoice' AND ref_id=? AND type='sale_return'`,
       [invId],conn)).r);
   const dueC=meta?cents(meta.due_cancelled)
    :Math.max(0,cents(inv.total_bill)-cents(inv.payment));
   if(refundC)await ledger(conn,{
    accountId:await ledgerAccountId(conn,inv.account_id,inv.branch_id),
    branchId:inv.branch_id,type:'sale_return_delete',
    amount:taka(refundC),refType:'invoice',refId:invId,userId:req.user.id});
   await q(`UPDATE invoices SET status='completed',due=?,
     returned_amount=?,return_date=?,returned_by=? WHERE id=?`,
    [taka(dueC),meta?Number(meta.prev_returned_amount||0):0,
     meta?meta.prev_return_date:null,
     meta?meta.prev_returned_by:null,invId],conn);
   await q(`INSERT INTO activity_logs(user_id,branch_id,action,details,ip,meta)
     VALUES(?,?,?,?,?,?)`,[req.user.id,inv.branch_id,'Sale Return Delete',
     inv.invoice_no,req.ip||null,JSON.stringify({kind:'sale_return_delete',
      invoice_id:invId,invoice_no:inv.invoice_no,
      reverses_log_id:ev?ev.id:null,cause,
      refund:taka(refundC),due_restored:taka(dueC)})],conn);
   await logDeleted(conn,req,{branchId:inv.branch_id,type:'sale_return',
    recordId:invId,recordNo:inv.invoice_no,party:inv.customer_name,
    amount:inv.total_bill,due:taka(dueC),cause,
    detail:`Sales return deleted for invoice ${inv.invoice_no} — invoice completed again, total ${inv.total_bill}, refund reversed ${taka(refundC)}, due restored ${taka(dueC)}, return date ${inv.return_date?String(inv.return_date).slice(0,10):''}`});
   const result={ok:true,id:invId,invoice_no:inv.invoice_no,
    status:'completed',refund_reversed:taka(refundC),
    due_restored:taka(dueC),total_bill:Number(inv.total_bill)};
   await idemComplete(conn,idem,result,invId);return result;});
  if(!out.idempotent_replay)await audit(req,'Sale Return Delete',out.invoice_no);
  return out;});
 app.delete('/invoices/:id',{preHandler:requirePerm('invoicelist','delete')},async req=>{
  const invId=reqId(req.params.id,'Invoice');const cause=deleteCause(req);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'invoice_delete',null);
   if(idem.replay)return idem.replay;
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');resolveBranch(req,inv.branch_id);
   await assertDatesOpen(conn,{branchId:inv.branch_id,accountId:inv.account_id,userId:req.user.id,label:'Invoice delete'},[inv.sale_date,dhakaToday()]);
   if(inv.status==='deleted')throw bad('Invoice already deleted');
   // Only a completed invoice holds stock/cash/points to reverse. A draft
   // never moved anything and a returned invoice was already refunded and
   // restocked by the return, so deleting those changes status only.
   // deleted_from_status remembers the exact status for restore.
   if(inv.status==='draft'&&inv.stock_reserved){
    const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[invId],conn);
    await deductStock(conn,inv.branch_id,items.map(it=>({product_id:it.product_id,qty:Number(it.qty)})),-1);}
   if(inv.status==='completed'){
    const colAlloc=await q(`SELECT COUNT(*) c FROM money_allocations
     WHERE target_type='invoice' AND target_id=?
      AND source_type IN ('collection','sale_extra')`,
     [invId],conn);
    if(Number(colAlloc[0].c)>0)
     throw bad('Payments are applied to this invoice — delete those collections/extra payments first, then delete the invoice');
    const items=await q(`SELECT * FROM invoice_items WHERE invoice_id=?`,[invId],conn);
    for(const it of items){const back=Number(it.qty)-Number(it.returned_qty);
     if(back>0&&it.product_id)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
       VALUES(?,?,?,0) ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)`,
      [inv.branch_id,it.product_id,back],conn);}
    // Reverse extra allocation to old due (kept for exact restore),
    // then refund net cash from the ledger exactly once.
    const extraRows=await allocRows(conn,'sale_extra',invId);
    await reverseAllocations(conn,'sale_extra',invId);
    for(const a of extraRows)await q(`INSERT INTO money_allocations
     (source_type,source_id,party_type,party_id,target_type,target_id,amount)
     VALUES('sale_extra_deleted',?,?,?,?,?,?)`,
     [a.source_id,a.party_type,a.party_id,a.target_type,a.target_id,a.amount],conn);
    const net=await one(`SELECT COALESCE(SUM(amount),0) net FROM cash_ledger
     WHERE ref_type='invoice' AND ref_id=?
     AND type IN ('sale','sale_return','exchange_payment','exchange_refund')`,
     [invId],conn);
    await ledger(conn,{accountId:await ledgerAccountId(conn,inv.account_id,inv.branch_id),
     branchId:inv.branch_id,type:'invoice_delete',
     amount:taka(-cents(net.net)),refType:'invoice',refId:invId,userId:req.user.id});
    // Advance-convert invoice delete: held advance cash returns to
    // the booking (booked again, reserve holds stock, advance isolated
    // in Advance Payment) instead of vanishing with the sale ledger.
    await q(`UPDATE advance_bookings SET status='booked',
      due=total-advance WHERE invoice_id=? AND status='converted'`,
     [invId],conn);}
   await q(`UPDATE invoices SET status='deleted',deleted_from_status=? WHERE id=?`,
    [inv.status,invId],conn);
   await logDeleted(conn,req,{branchId:inv.branch_id,
    type:Number(inv.due)>0?'due_invoice':'invoice',recordId:invId,
    recordNo:inv.invoice_no,party:inv.customer_name,amount:inv.total_bill,
    due:inv.due,cause,
    detail:`Invoice ${inv.invoice_no} (${inv.status}) — total ${inv.total_bill}, paid ${inv.payment}, due ${inv.due}, date ${inv.sale_date||''}`});
   const result={ok:true,id:invId};await idemComplete(conn,idem,result,invId);return result;});
  if(!out.idempotent_replay)await audit(req,'Invoice Delete',String(invId));return out;});
 app.delete('/invoices/:id/permanent',{preHandler:requirePerm('recyclebin','delete')},
  async req=>{
  const invId=reqId(req.params.id,'Invoice');const cause=deleteCause(req);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'invoice_permanent_delete',null);
   if(idem.replay)return idem.replay;
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');resolveBranch(req,inv.branch_id);
   await assertDatesOpen(conn,{branchId:inv.branch_id,accountId:inv.account_id,userId:req.user.id,label:'Invoice permanent delete'},[inv.sale_date,dhakaToday()]);
   if(inv.status!=='deleted')
    throw bad('Only a deleted invoice in the Recycle Bin can be deleted permanently');
   // Stock/cash/points were already reversed by the first delete;
   // permanent delete only removes the record itself.
   await q(`DELETE FROM money_allocations WHERE source_type='sale_extra_deleted' AND source_id=?`,[invId],conn);
   await q(`UPDATE advance_bookings SET invoice_id=NULL WHERE invoice_id=?`,[invId],conn);
   await q(`DELETE FROM invoice_payments WHERE invoice_id=?`,[invId],conn);
   await q(`DELETE FROM invoice_items WHERE invoice_id=?`,[invId],conn);
   await q(`DELETE FROM invoices WHERE id=?`,[invId],conn);
   await logDeleted(conn,req,{branchId:inv.branch_id,type:'invoice_permanent',
    recordId:invId,recordNo:inv.invoice_no,party:inv.customer_name,
    amount:inv.total_bill,due:inv.due,cause,
    detail:`Invoice ${inv.invoice_no} permanently deleted from Recycle Bin — total ${inv.total_bill}, paid ${inv.payment}, due ${inv.due}`});
   const result={ok:true,id:invId};await idemComplete(conn,idem,result,invId);return result;});
  if(!out.idempotent_replay)await audit(req,'Invoice Permanent Delete',String(invId));return out;});
 app.post('/invoices/:id/restore',{preHandler:requirePerm('recyclebin','delete')},async req=>{
  const invId=reqId(req.params.id,'Invoice');
  const restoredStatus=await tx(async conn=>{
   const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,[invId],conn);
   if(!inv)throw notFound('Invoice not found');resolveBranch(req,inv.branch_id);
   await assertDatesOpen(conn,{branchId:inv.branch_id,accountId:inv.account_id,userId:req.user.id,label:'Invoice restore'},[inv.sale_date,dhakaToday()]);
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
     const reserved=need>0&&it.product_id?await reservedQty(conn,inv.branch_id,it.product_id):0;
     if(need>0&&it.product_id&&Number(it.stock||0)-reserved<need)
      throw bad(`Not enough available stock to restore ${it.product_name} — ${reserved} reserved for advance booking`);}
    for(const it of items){const need=Number(it.qty)-Number(it.returned_qty);
     if(need>0&&it.product_id)await q(`UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,
      [need,inv.branch_id,it.product_id],conn);}
    const extraRows=await allocRows(conn,'sale_extra_deleted',invId);
    await q(`DELETE FROM money_allocations WHERE source_type='sale_extra_deleted' AND source_id=?`,[invId],conn);
    await applyAllocations(conn,extraRows.map(a=>({...a,source_type:'sale_extra'})));
    // Restore cash = exact original net (sale/return/exchange legs).
    // Including invoice_delete here netted to 0 and cash never returned.
    const net=await one(`SELECT COALESCE(SUM(amount),0) net FROM cash_ledger
     WHERE ref_type='invoice' AND ref_id=?
     AND type IN ('sale','sale_return','exchange_payment','exchange_refund')`,
     [invId],conn);
    await ledger(conn,{accountId:await ledgerAccountId(conn,inv.account_id,inv.branch_id),
     branchId:inv.branch_id,type:'invoice_restore',
     amount:taka(cents(net.net)),refType:'invoice',refId:invId,userId:req.user.id});
    await q(`UPDATE advance_bookings SET status='converted',due=?
      WHERE invoice_id=? AND status='booked'`,[inv.due,invId],conn);}
   if(prev==='draft'){
    const items=await q(`SELECT ii.*,bs.qty stock FROM invoice_items ii
      LEFT JOIN branch_stock bs ON bs.branch_id=? AND bs.product_id=ii.product_id
      WHERE ii.invoice_id=? ORDER BY ii.product_id FOR UPDATE`,[inv.branch_id,invId],conn);
    for(const it of items){
     const reserved=it.product_id?await reservedQty(conn,inv.branch_id,it.product_id):0;
     if(it.product_id&&Number(it.stock||0)-reserved<Number(it.qty))
      throw bad(`Not enough available stock to restore draft ${it.product_name} — ${reserved} reserved for advance booking`);}
    await deductStock(conn,inv.branch_id,items.map(it=>({product_id:it.product_id,qty:Number(it.qty)})),1);
    await q(`UPDATE invoices SET stock_reserved=1 WHERE id=?`,[invId],conn);}
   // Returned restore is status-only: no stock, cash or points move,
   // so a returned invoice can never become a completed sale again.
   await q(`UPDATE invoices SET status=?,deleted_from_status=NULL WHERE id=?`,
    [prev,invId],conn);
   return prev;});
  await audit(req,'Invoice Restore',String(invId));
  return{ok:true,status:restoredStatus};});
 // Due collection: selected invoice = that invoice only; no selection
 // = opening -> oldest invoice OF THIS BRANCH. Cross-branch party or
 // selected invoice is blocked; cap is this branch's payable due.
 app.post('/collections',{preHandler:requireAnyPerm([['customerdue','create'],['customerlist','create']])},async(req,reply)=>{
  const customerId=reqId(req.body.customer_id,'Customer');
  const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Collection amount required');
  const branchId=await moneyBranch(req,req.body.branch_id,[req.body.account_id]);
  const date=req.body.date||dhakaToday();
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'collection',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,accountId:id(req.body.account_id),userId:req.user.id,label:'Due collection'},[date]);
   const cust=await one(`SELECT * FROM customers WHERE id=? FOR UPDATE`,[customerId],conn);
   if(!cust)throw notFound('Customer not found');
   assertEntityBranch(req,cust.branch_id,'Customer');
   const selectedInvoiceId=id(req.body.invoice_id);
   let capC;
   if(selectedInvoiceId){
    const inv=await one(`SELECT customer_id,branch_id,status,due FROM invoices WHERE id=? FOR UPDATE`,[selectedInvoiceId],conn);
    if(!inv||Number(inv.customer_id)!==customerId)
     throw bad('Selected invoice does not belong to this customer');
    if(Number(inv.branch_id)!==Number(branchId))
     throw bad('Selected invoice belongs to another branch — pay it from that branch');
    if(inv.status!=='completed')throw bad('Selected invoice is not completed');
    capC=cents(inv.due);
   }else capC=await customerBranchDueC(conn,customerId,branchId);
   if(amountC>capC)throw bad(`Collection cannot exceed ${selectedInvoiceId?'selected invoice':'customer'} due ${taka(capC)}`);
   const due=['admin','superadmin'].includes(req.user.role)?await customerDue(customerId,conn):taka(capC);
   const accountId=await branchAccountId(conn,await resolveAccountId(conn,req.body.account_id,branchId),branchId);
   const r=await q(`INSERT INTO collections(customer_id,branch_id,account_id,amount,
     collection_date,note,created_by,previous_due,remaining_due)
     VALUES(?,?,?,?,?,?,?,?,?)`,
    [customerId,branchId,accountId,taka(amountC),date,clean(req.body.note),req.user.id,
     due,taka(cents(due)-amountC)],conn);
   const allocations=await allocateCustomer(conn,{customerId,amountC,
    selectedInvoiceId,branchId,
    sourceType:'collection',sourceId:r.insertId});
   for(const a of allocations)if(a.target_type==='invoice')
    await q(`INSERT INTO invoice_payments(invoice_id,collection_id,amount)
     VALUES(?,?,?)`,[a.target_id,r.insertId,a.amount],conn);
   await ledger(conn,{accountId,branchId,type:'collection',amount:taka(amountC),
    refType:'collection',refId:r.insertId,date,userId:req.user.id});
   const result={ok:true,id:r.insertId,amount:taka(amountC),allocations,current_due:['admin','superadmin'].includes(req.user.role)?await customerDue(customerId,conn):taka(capC-amountC)};
   await idemComplete(conn,idem,result,r.insertId);return result;});
  if(!out.idempotent_replay)await audit(req,'Collection',String(customerId),branchId,null,
   {record:'Customer #'+customerId,amount:out.amount,after:{due:out.current_due}});reply.code(201);return out;});

 app.put('/collections/:id',{preHandler:requireAnyPerm([['customerdue','edit'],['customerlist','edit']])},async req=>{
  const colId=reqId(req.params.id,'Collection');const b=req.body||{};
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'collection_edit',null);
   if(idem.replay)return idem.replay;
   const col=await one(`SELECT * FROM collections WHERE id=? FOR UPDATE`,[colId],conn);
   if(!col)throw notFound('Collection not found');
   assertMoneyDeleteBranch(req,col.branch_id);
   const customerId=b.customer_id!==undefined?reqId(b.customer_id,'Customer'):Number(col.customer_id);
   const amountC=cents(b.amount!==undefined?b.amount:col.amount);
   if(amountC<=0)throw bad('Collection amount required');
   const branchId=b.branch_id!==undefined?await moneyBranch(req,b.branch_id,[b.account_id]):Number(col.branch_id);
   const date=/^\d{4}-\d{2}-\d{2}$/.test(b.date||'')?b.date:String(col.collection_date).slice(0,10);
   const accountId=await resolveAccountId(conn,b.account_id!==undefined?b.account_id:col.account_id,branchId);
   await assertDatesOpen(conn,{branchId:col.branch_id,accountId:col.account_id,userId:req.user.id,label:'Due collection edit'},[String(col.collection_date).slice(0,10),dhakaToday()]);
   await assertDatesOpen(conn,{branchId,accountId,userId:req.user.id,label:'Due collection edit'},[date,dhakaToday()]);
   const custRow=await one(`SELECT branch_id FROM customers WHERE id=? FOR UPDATE`,[customerId],conn);
   if(!custRow)throw notFound('Customer not found');
   assertEntityBranch(req,custRow.branch_id,'Customer');
   // Keep the originally selected invoice when the edit sends none —
   // reallocating oldest-first would move the payment to another invoice.
   let selectedInvoiceId=b.invoice_id!==undefined?id(b.invoice_id):null;
   if(b.invoice_id===undefined){
    const prev=await allocRows(conn,'collection',colId);
    if(prev.length===1&&prev[0].target_type==='invoice')
     selectedInvoiceId=Number(prev[0].target_id);}
   const reversed=await reverseAllocations(conn,'collection',colId);
   if(reversed===null){
    const allocs=await q(`SELECT ip.*,i.status FROM invoice_payments ip JOIN invoices i ON i.id=ip.invoice_id WHERE ip.collection_id=? FOR UPDATE`,[colId],conn);
    if(allocs.some(a=>a.status!=='completed'))throw bad('This collection is applied to a returned/deleted invoice — it cannot be edited');
    let allocatedC=0;
    for(const a of allocs){allocatedC+=cents(a.amount);
     await q(`UPDATE invoices SET payment=payment-?,due=due+? WHERE id=?`,[a.amount,a.amount,a.invoice_id],conn);}
    const openingBackC=cents(col.amount)-allocatedC;
    if(openingBackC>0)await q(`UPDATE customers SET opening_due=opening_due+? WHERE id=?`,[taka(openingBackC),col.customer_id],conn);
   }
   await q(`DELETE FROM invoice_payments WHERE collection_id=?`,[colId],conn);
   let capC;
   if(selectedInvoiceId){
    const inv=await one(`SELECT customer_id,branch_id,status,due FROM invoices WHERE id=? FOR UPDATE`,[selectedInvoiceId],conn);
    if(!inv||Number(inv.customer_id)!==customerId)
     throw bad('Selected invoice does not belong to this customer');
    if(Number(inv.branch_id)!==Number(branchId))
     throw bad('Selected invoice belongs to another branch — pay it from that branch');
    if(inv.status!=='completed')throw bad('Selected invoice is not completed');
    capC=cents(inv.due);
   }else capC=await customerBranchDueC(conn,customerId,branchId);
   if(amountC>capC)throw bad(`Collection cannot exceed ${selectedInvoiceId?'selected invoice':'customer'} due ${taka(capC)}`);
   const due=['admin','superadmin'].includes(req.user.role)?await customerDue(customerId,conn):taka(capC);
   await q(`UPDATE collections SET customer_id=?,branch_id=?,account_id=?,amount=?,collection_date=?,note=?,previous_due=?,remaining_due=? WHERE id=?`,
    [customerId,branchId,accountId,taka(amountC),date,b.note!==undefined?clean(b.note):col.note,due,taka(cents(due)-amountC),colId],conn);
   const allocations=await allocateCustomer(conn,{customerId,amountC,selectedInvoiceId,branchId,sourceType:'collection',sourceId:colId});
   for(const a of allocations)if(a.target_type==='invoice')
    await q(`INSERT INTO invoice_payments(invoice_id,collection_id,amount) VALUES(?,?,?)`,[a.target_id,colId,a.amount],conn);
   const led=await q(`SELECT id FROM cash_ledger WHERE ref_type='collection' AND ref_id=? AND type='collection' ORDER BY id FOR UPDATE`,[colId],conn);
   if(led.length){await q(`UPDATE cash_ledger SET account_id=?,branch_id=?,amount=?,entry_date=? WHERE id=?`,[accountId,branchId,taka(amountC),date,led[0].id],conn);
    for(const x of led.slice(1))await q(`DELETE FROM cash_ledger WHERE id=?`,[x.id],conn);}
   else await ledger(conn,{accountId,branchId,type:'collection',amount:taka(amountC),refType:'collection',refId:colId,date,userId:req.user.id});
   const result={ok:true,id:colId,customer_id:customerId,amount:taka(amountC),date,allocations,current_due:['admin','superadmin'].includes(req.user.role)?await customerDue(customerId,conn):taka(capC-amountC)};
   await idemComplete(conn,idem,result,colId);return result;});
  if(!out.idempotent_replay)await audit(req,'Collection Edit',String(colId));return out;});
 app.delete('/collections/:id',{preHandler:requirePerm('customerdue','delete')},
  async req=>{
  const colId=reqId(req.params.id,'Collection');const cause=deleteCause(req);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'collection_delete',null);
   if(idem.replay)return idem.replay;
   const col=await one(`SELECT c.*,cu.name customer_name FROM collections c
    LEFT JOIN customers cu ON cu.id=c.customer_id WHERE c.id=? FOR UPDATE`,[colId],conn);
   if(!col)throw notFound('Collection not found');
   assertMoneyDeleteBranch(req,col.branch_id);
   await assertDatesOpen(conn,{branchId:col.branch_id,accountId:col.account_id,userId:req.user.id,label:'Due collection delete'},[col.collection_date,dhakaToday()]);
   const reversed=await reverseAllocations(conn,'collection',colId);
   if(reversed===null){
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
   }
   await ledger(conn,{accountId:await ledgerAccountId(conn,col.account_id,col.branch_id),
    branchId:col.branch_id,type:'collection_delete',amount:-Number(col.amount),
    refType:'collection',refId:colId,userId:req.user.id});
   await q(`DELETE FROM invoice_payments WHERE collection_id=?`,[colId],conn);
   await q(`DELETE FROM collections WHERE id=?`,[colId],conn);
   await logDeleted(conn,req,{branchId:col.branch_id,type:'due_collection',
    recordId:colId,recordNo:'COL-'+colId,party:col.customer_name,
    amount:col.amount,due:col.remaining_due,cause,
    detail:`Due collection ${col.amount} from ${col.customer_name||'customer'} on ${col.collection_date||''} — previous due ${col.previous_due??''}, remaining due ${col.remaining_due??''}`});
   const result={ok:true,id:colId};await idemComplete(conn,idem,result,colId);return result;});
  if(!out.idempotent_replay)await audit(req,'Collection Delete',String(colId));return out;});
 app.get('/collections',{preHandler:requireAnyPerm([['customerdue','view'],['todaysdue','view'],['customerlist','view']])},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'c.branch_id');
  const p=paging(req.query);
  const rows=await q(`SELECT c.*,cu.name customer_name,cu.mobile customer_mobile,
    u.full_name created_by_name FROM collections c
    JOIN customers cu ON cu.id=c.customer_id LEFT JOIN users u ON u.id=c.created_by
    WHERE ${scope.sql} ORDER BY c.id DESC LIMIT ? OFFSET ?`,[...scope.params,p.limit,p.offset]);
  return{data:rows,collections:rows};});
};
