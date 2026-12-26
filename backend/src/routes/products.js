'use strict';
const {dhakaToday}=require('../dhaka-date');
const {q,one,tx}=require('../db');
const {requireAuth,requirePerm,requireAnyPerm,resolveBranch,branchScope}=require('../middleware');
const {forbidden}=require('../helpers');
const {reqStr,clean,reqId,id,notFound,bad,audit,conflict,like,paging,pageOut,dateRange,ledger,supplierDue,resolveAccountId}=require('../helpers');
const crypto=require('crypto');
const {openingAllocation}=require('../opening-purchase');
const {can}=require('../permissions');
const {cents,taka}=require('../money');
const {idemBegin,idemComplete}=require('../idempotency');
const {assertDatesOpen}=require('../locked');
const {addWarehouseStock,capRackAssignments,warehouseQty}=require('../stock-location');
const {HttpError}=require('../helpers');
const {reservedQty,RESERVED_SQL,assertNotBelowReserve}=require('../reserve');
function checkPrices(buy,sell){if(cents(buy)<0||cents(sell)<cents(buy))
 throw bad('Sales Price cannot be less than Purchase Price');}
// Cost/buy price is masked in every product response unless the user
// holds a cost-bearing permission (Admin always). Sell price, final
// price and quantities stay visible so POS/stock work continues.
const canSeeCost=req=>['admin','superadmin'].includes(req.user.role)
 ||can(req.user,'costprice','view')||can(req.user,'salesprofit','view')
 ||can(req.user,'purchase','view')||can(req.user,'purchaseinvoicelist','view')
 ||can(req.user,'newproduct','create')||can(req.user,'newproduct','edit');
const maskProduct=(req,pr)=>{if(pr&&!canSeeCost(req))pr.buy_price=0;return pr;};
// Duplicate branch lines in one save: identical repeats collapse to
// one; conflicting repeats are rejected instead of applying the
// stock delta twice (which could drive stock below reserve/negative).
function dedupeStocks(stocks){
 const by=new Map();
 for(const st of stocks||[]){
  const bid=Number(st.branch_id),cur=by.get(bid);
  if(!cur){by.set(bid,st);continue;}
  if(Number(cur.qty||0)!==Number(st.qty||0)
    ||Number(cur.discount||0)!==Number(st.discount||0)
    ||Number(cur.base_qty||0)!==Number(st.base_qty||0))
   throw bad('Duplicate branch in stock list — keep one line per branch');}
 return[...by.values()];}
function checkDiscount(sell,buy,discount){
 const max=cents(sell)-cents(buy);
 if(cents(discount)<0||cents(discount)>max)
  throw bad(`Discount cannot exceed ${taka(max)} (final price cannot go below Purchase Price)`);}

async function createOpeningPurchases(conn,req,{product,stocks,buy,sell,opening}){
 const o=opening||{};
 const supplierId=id(o.supplier_id);
 const alloc=openingAllocation(stocks,buy,!!supplierId,o.payment||0);
 if(!alloc.rows.length)return[];
 let supplier=null;
 if(supplierId){
  supplier=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,[supplierId],conn);
  if(!supplier)throw bad('Supplier not found');
  if(supplier.status!=='active')
   throw bad('Selected supplier is inactive — activate the supplier or select another supplier');
  for(const r of alloc.rows)
   if(supplier.branch_id&&Number(supplier.branch_id)!==r.branch_id)
    throw bad('Selected supplier belongs to another branch');}
 const date=/^\d{4}-\d{2}-\d{2}$/.test(o.date||'')?o.date:dhakaToday();
 const out=[];
 for(const r of alloc.rows){
  await assertDatesOpen(conn,{branchId:r.branch_id,
   accountId:r.cashC>0?id(o.account_id):null,userId:req.user.id,
   label:'Opening Purchase'},[date]);
  const accountId=r.cashC>0
   ?await resolveAccountId(conn,id(o.account_id),r.branch_id):null;
  const prevDue=supplier?await supplierDue(supplier.id,conn):0;
  const ins=await q(`INSERT INTO purchases(purchase_no,challan_no,supplier_note,
    due_collection_date,expense_category,purchase_group,previous_due,branch_id,
    supplier_id,supplier_name,account_id,warehouse_id,subtotal,discount,vat,
    transport,total_amount,payment,due,purchase_date,status,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
   [`TMP-${crypto.randomBytes(8).toString('hex')}`,null,
    'Opening Stock — New Product',null,'Opening Purchase','Opening Purchase',
    prevDue,r.branch_id,supplier?supplier.id:null,
    supplier?supplier.company_name:'Opening Stock',accountId,null,
    r.total,0,0,0,r.total,r.payment,r.due,date,'completed',req.user.id],conn);
  const purchaseNo=`PUR-${1000+ins.insertId}`;
  await q(`UPDATE purchases SET purchase_no=?,challan_no=? WHERE id=?`,
   [purchaseNo,`CH-${1000+ins.insertId}`,ins.insertId],conn);
  await q(`INSERT INTO purchase_items(purchase_id,product_id,product_name,
    buy_price,sell_price,qty,discount,note,line_total) VALUES(?,?,?,?,?,?,?,?,?)`,
   [ins.insertId,product.id,product.name,buy,sell,r.qty,r.discount,
    'Opening Stock',r.total],conn);
  if(r.cashC>0)await ledger(conn,{accountId,branchId:r.branch_id,
   type:'purchase',amount:-r.cash,refType:'purchase',refId:ins.insertId,
   date,userId:req.user.id});
  out.push({id:ins.insertId,purchase_no:purchaseNo,branch_id:r.branch_id,
   label:'Opening Purchase',qty:r.qty,total_amount:r.total,
   payment:r.payment,cash_payment:r.cash,due:r.due,
   supplier_id:supplier?supplier.id:null,
   supplier_name:supplier?supplier.company_name:'Opening Stock'});}
 return out;}
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/products',{preHandler:requireAnyPerm([['newproduct','view'],['productlist','view']])},async req=>{
  resolveBranch(req,req.query.branch_id);const p=paging(req.query);
  const where=[`p.status='active'`];const args=[];
  if(req.query.search){where.push('(p.name LIKE ? OR p.barcode LIKE ?)');
   const l=like(req.query.search);args.push(l,l);}
  if(req.query.group){where.push('p.group_name=?');args.push(req.query.group);}
  const scope=branchScope(req,'bs.branch_id');
  const total=(await one(`SELECT COUNT(*) c FROM products p WHERE ${where.join(' AND ')}`,args)).c;
  const products=await q(`SELECT p.* FROM products p WHERE ${where.join(' AND ')}
   ORDER BY p.name LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  if(products.length){
   const stock=await q(`SELECT bs.*,${RESERVED_SQL} reserved_qty,b.name branch_name FROM branch_stock bs
    JOIN branches b ON b.id=bs.branch_id
    WHERE bs.product_id IN (${products.map(()=>'?').join(',')}) AND ${scope.sql}`,
    [...products.map(x=>x.id),...scope.params]);
   const by={};for(const s of stock)(by[s.product_id]||=[]).push(s);
   for(const pr of products){pr.stock=(by[pr.id]||[])
    .map(x=>({...x,stock_location:'branch'}));maskProduct(req,pr);}}
  return{products,...pageOut(products,total,p),data:undefined};});
 app.get('/products/barcode/:code',{preHandler:requirePerm('newinvoice','view')},async req=>{
  const branchId=resolveBranch(req,req.query.branch_id,{required:true});
  const product=await one(`SELECT p.*,COALESCE(bs.qty,0) branch_qty,
    COALESCE((SELECT SUM(abi.qty) FROM advance_booking_items abi
     JOIN advance_bookings ab ON ab.id=abi.booking_id
     WHERE ab.branch_id=? AND abi.product_id=p.id AND ab.status='booked'
      AND ab.reserve_stock=1),0) reserved_qty,
    COALESCE(bs.qty,0)-COALESCE((SELECT SUM(abi.qty) FROM advance_booking_items abi
     JOIN advance_bookings ab ON ab.id=abi.booking_id
     WHERE ab.branch_id=? AND abi.product_id=p.id AND ab.status='booked'
      AND ab.reserve_stock=1),0) available_qty,
    COALESCE(bs.discount,0) branch_discount,
    p.sell_price-LEAST(COALESCE(bs.discount,0),
     CASE WHEN p.buy_price>0 THEN GREATEST(p.sell_price-p.buy_price,0)
     ELSE p.sell_price END) final_price
   FROM products p LEFT JOIN branch_stock bs ON bs.product_id=p.id AND bs.branch_id=?
   WHERE p.barcode=? AND p.status='active'`,[branchId,branchId,branchId,clean(req.params.code,64)]);
  if(!product)throw notFound('No product exist with this barcode');
  return{product:maskProduct(req,product)};});
 app.get('/products/:id',{preHandler:requireAnyPerm([['newproduct','view'],['productlist','view']])},async req=>{
  resolveBranch(req,req.query.branch_id);
  const product=await one(`SELECT * FROM products WHERE id=?`,[reqId(req.params.id,'Product')]);
  if(!product)throw notFound('Product not found');
  const scope=branchScope(req,'bs.branch_id');
  product.stock=(await q(`SELECT bs.*,${RESERVED_SQL} reserved_qty,b.name branch_name FROM branch_stock bs
   JOIN branches b ON b.id=bs.branch_id WHERE bs.product_id=? AND ${scope.sql}`,
   [product.id,...scope.params])).map(x=>({...x,stock_location:'branch'}));
  return{product:maskProduct(req,product)};});
 const body={type:'object',additionalProperties:true,properties:{
  name:{type:'string',minLength:1,maxLength:180},barcode:{type:'string',minLength:1,maxLength:64},
  group_name:{type:'string',maxLength:80},unit:{type:'string',maxLength:40},
  description:{type:['string','null'],maxLength:255},
  buy_price:{type:'number',minimum:0},sell_price:{type:'number',minimum:0},
  alert_qty:{type:'number',minimum:0},
  opening_supplier_id:{type:['integer','null']},opening_payment:{type:'number',minimum:0},
  opening_account_id:{type:['integer','null']},opening_date:{type:'string',maxLength:10},
  stocks:{type:'array',items:{type:'object',required:['branch_id'],properties:{
   branch_id:{type:'integer'},qty:{type:'number',minimum:0},discount:{type:'number',minimum:0}}}}}};
 app.post('/products',{preHandler:requirePerm('newproduct','create'),schema:{body}},async(req,reply)=>{
  const b=req.body;checkPrices(b.buy_price||0,b.sell_price||0);
  const stocks=dedupeStocks(b.stocks||[]).filter(s=>{
   if(['admin','superadmin'].includes(req.user.role))return true;
   if(!req.user.branch_ids.includes(Number(s.branch_id)))
    throw bad('You can only add stock to your assigned branch');return true;});
  for(const s of stocks)checkDiscount(b.sell_price||0,b.buy_price||0,s.discount||0);
  // Duplicate name/barcode: product exists in another branch — merge by
  // ADDING entered stock to selected branches instead of hard 409.
  // Identity by unique barcode/code only — same name, different
  // barcode is a distinct product with distinct stock.
  const exist=await one(`SELECT * FROM products WHERE status='active' AND
    barcode=? LIMIT 1`,[clean(b.barcode,64)]);
  if(exist){
   // Merge master-field change (price/group/unit/description/alert)
   // needs newproduct:edit. A create-only user only adds stock; the
   // existing master data and branch discount stay untouched.
   const canEdit=can(req.user,'newproduct','edit')||can(req.user,'productlist','edit');
   const buy=canEdit?(b.buy_price??exist.buy_price):exist.buy_price;
   const sell=canEdit?(b.sell_price??exist.sell_price):exist.sell_price;
   checkPrices(buy,sell);
   if(canEdit)for(const s of stocks)checkDiscount(sell,buy,s.discount||0);
   const merged=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'product_create',null);
    if(idem.replay)return idem.replay;
    if(canEdit){await q(`UPDATE products SET group_name=?,unit=?,description=?,buy_price=?,sell_price=?,alert_qty=? WHERE id=?`,
     [clean(b.group_name,80)||exist.group_name,clean(b.unit,40)||exist.unit,
      clean(b.description),buy,sell,b.alert_qty??exist.alert_qty,exist.id],conn);
     await q(`UPDATE branch_stock SET discount=LEAST(discount,?) WHERE product_id=?`,
      [Math.max(0,Number(sell)-Number(buy)),exist.id],conn);}
    for(const s of stocks){
     const cur=await one(`SELECT qty,discount FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
      [s.branch_id,exist.id],conn);
     const newQty=(cur?Number(cur.qty):0)+Number(s.qty||0);
     const newDiscount=canEdit?(s.discount||0):(cur?Number(cur.discount):0);
     await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES(?,?,?,?)
      ON DUPLICATE KEY UPDATE qty=VALUES(qty),discount=VALUES(discount)`,
      [s.branch_id,exist.id,newQty,newDiscount],conn);
     if(!Number(s.qty||0))await q(`INSERT INTO stock_updates(branch_id,product_id,qty_added,new_stock,created_by)
      VALUES(?,?,?,?,?)`,[s.branch_id,exist.id,0,newQty,req.user.id],conn);
    }
    const openingPurchases=await createOpeningPurchases(conn,req,
     {product:exist,stocks,buy,sell,opening:{supplier_id:b.opening_supplier_id,
      payment:b.opening_payment,account_id:b.opening_account_id,
      date:b.opening_date}});
    const res={id:exist.id,merged:true,master_updated:canEdit,
     opening_purchases:openingPurchases,
     opening_purchase_no:openingPurchases.length?openingPurchases[0].purchase_no:null};
    await idemComplete(conn,idem,res,exist.id);return res;});
   if(!merged.idempotent_replay)
    await audit(req,'Product Stock Merge',exist.name);
   return merged;}
  try{const created=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'product_create',null);
   if(idem.replay)return idem.replay;
   const r=await q(`INSERT INTO products(name,barcode,group_name,unit,description,buy_price,sell_price,alert_qty)
     VALUES(?,?,?,?,?,?,?,?)`,[reqStr(b.name,'Product name',180),reqStr(b.barcode,'Barcode',64),
     clean(b.group_name,80)||'General',clean(b.unit,40)||'Pcs',clean(b.description),
     b.buy_price||0,b.sell_price||0,b.alert_qty||0],conn);
   for(const s of stocks)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
     VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE qty=VALUES(qty),discount=VALUES(discount)`,
     [s.branch_id,r.insertId,s.qty||0,s.discount||0],conn);
   const openingPurchases=await createOpeningPurchases(conn,req,
    {product:{id:r.insertId,name:reqStr(b.name,'Product name',180)},stocks,
     buy:b.buy_price||0,sell:b.sell_price||0,
     opening:{supplier_id:b.opening_supplier_id,payment:b.opening_payment,
      account_id:b.opening_account_id,date:b.opening_date}});
   const res={id:r.insertId,opening_purchases:openingPurchases,
    opening_purchase_no:openingPurchases.length?openingPurchases[0].purchase_no:null};
   await idemComplete(conn,idem,res,r.insertId);return res;});
   if(!created.idempotent_replay)await audit(req,'Product Create',b.name,null,null,{record:b.name,opening_purchases:created.opening_purchases||[]});
   reply.code(201);return created;}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Barcode already exists');throw e;}});
 app.put('/products/:id',{preHandler:requireAnyPerm([['newproduct','edit'],['productlist','edit']]),schema:{body}},async req=>{
  const pid=reqId(req.params.id,'Product');const b=req.body;
  const cur=await one(`SELECT * FROM products WHERE id=?`,[pid]);
  if(!cur)throw notFound('Product not found');
  const buy=b.buy_price??cur.buy_price,sell=b.sell_price??cur.sell_price;
  checkPrices(buy,sell);
  // Existing branch discounts clamp to the new margin in the tx below.
  const stocks=dedupeStocks(b.stocks||[]).filter(s=>{
   if(['admin','superadmin'].includes(req.user.role))return true;
   if(!req.user.branch_ids.includes(Number(s.branch_id)))
    throw bad('You can only add stock to your assigned branch');return true;});
  for(const s of stocks)checkDiscount(sell,buy,s.discount||0);
  try{await tx(async conn=>{
   await q(`UPDATE products SET name=?,barcode=?,group_name=?,unit=?,description=?,
    buy_price=?,sell_price=?,alert_qty=? WHERE id=?`,
   [clean(b.name,180)||cur.name,clean(b.barcode,64)||cur.barcode,
    clean(b.group_name,80)||cur.group_name,clean(b.unit,40)||cur.unit,
    clean(b.description),buy,sell,b.alert_qty??cur.alert_qty,pid],conn);
   for(const s of stocks){
    const curStock=await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
     [s.branch_id,pid],conn);
    const currentQty=curStock?Number(curStock.qty):0;
    // Concurrent terminals: stale form qty must never overwrite a
    // sale/purchase from another terminal. With base_qty (qty when the
    // form opened) only the user's delta is applied to server current.
    let newQty;
    if(s.base_qty!==undefined&&s.base_qty!==null){
     newQty=currentQty+(Number(s.qty||0)-Number(s.base_qty||0));
     if(newQty<-0.0001)throw new HttpError(409,'STOCK_CONFLICT',
      `Stock changed on another terminal — current stock is ${currentQty}. Refresh and try again`,
      {product_id:pid,branch_id:s.branch_id,current_qty:currentQty});
     newQty=Math.max(0,newQty);
    }else if(Number(s.qty||0)===currentQty)newQty=currentQty;
    else throw new HttpError(409,'STOCK_CONFLICT',
     `Stock changed on another terminal — current stock is ${currentQty}. Refresh and try again`,
     {product_id:pid,branch_id:s.branch_id,current_qty:currentQty});
    await assertNotBelowReserve(conn,s.branch_id,pid,newQty,cur.name);
    await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES(?,?,?,?)
     ON DUPLICATE KEY UPDATE qty=VALUES(qty),discount=VALUES(discount)`,
     [s.branch_id,pid,newQty,s.discount||0],conn);
    if(!curStock||Number(curStock.qty)!==newQty)
     await q(`INSERT INTO stock_updates(branch_id,product_id,qty_added,new_stock,created_by)
      VALUES(?,?,?,?,?)`,[s.branch_id,pid,newQty-(curStock?Number(curStock.qty):0),newQty,req.user.id],conn);
   }
   await q(`UPDATE branch_stock SET discount=LEAST(discount,?) WHERE product_id=?`,
    [Math.max(0,Number(sell)-Number(buy)),pid],conn);
   // Unselected branch in edit: remove availability only when it holds no
   // stock — a branch with qty>0 is never silently deleted.
   if(Array.isArray(b.stocks)&&['admin','superadmin'].includes(req.user.role)){
    const keep=stocks.map(s=>Number(s.branch_id));
    await q(`DELETE FROM branch_stock WHERE product_id=? AND qty<=0
     AND NOT EXISTS(SELECT 1 FROM advance_booking_items abi
      JOIN advance_bookings ab ON ab.id=abi.booking_id
      WHERE abi.product_id=branch_stock.product_id
       AND ab.branch_id=branch_stock.branch_id
       AND ab.status='booked' AND ab.reserve_stock=1)
     ${keep.length?`AND branch_id NOT IN (${keep.map(()=>'?').join(',')})`:''}`,
     [pid,...keep],conn);
   }});}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Barcode already exists');throw e;}
  await audit(req,'Product Update',cur.name,null,null,{record:cur.name,
   before:{name:cur.name,buy_price:Number(cur.buy_price),sell_price:Number(cur.sell_price)},
   after:{name:clean(b.name,180)||cur.name,buy_price:Number(buy),sell_price:Number(sell)}});
  return{ok:true};});
 app.delete('/products/:id',{preHandler:requireAnyPerm([['newproduct','delete'],['productlist','delete']])},async req=>{
  const pid=reqId(req.params.id,'Product');
  const cur=await one(`SELECT id FROM products WHERE id=?`,[pid]);
  if(!cur)throw notFound('Product not found');
  const stock=await one(`SELECT
    (SELECT COALESCE(SUM(qty),0) FROM branch_stock WHERE product_id=?)+
    (SELECT COALESCE(SUM(qty),0) FROM warehouse_stock WHERE product_id=?) qty`,
   [pid,pid]);
  if(Number(stock.qty)>0)
   throw bad(`This product still has stock (${Number(stock.qty)}) — clear the stock first, then delete`);
  const booked=await one(`SELECT COUNT(*) c FROM advance_booking_items abi
   JOIN advance_bookings ab ON ab.id=abi.booking_id
   WHERE abi.product_id=? AND ab.status='booked'`,[pid]);
  if(Number(booked.c)>0)
   throw bad('This product has an open advance booking — convert or cancel the booking first, then delete');
  const hist=await one(`SELECT
    (SELECT COUNT(*) FROM invoice_items WHERE product_id=?)+
    (SELECT COUNT(*) FROM purchase_items WHERE product_id=?)+
    (SELECT COUNT(*) FROM product_damage WHERE product_id=?) c`,[pid,pid,pid]);
  if(hist.c>0)throw bad('This product has transaction history — it cannot be deleted');
  await q(`UPDATE products SET status='inactive' WHERE id=?`,[pid]);
  await audit(req,'Product Delete',String(pid));return{ok:true};});
 // Stock update (set or add) + history stamp. Restock flow uses mode:'add'.
 // Multi Shop Discount has its OWN permission: discount-only users save
 // here without any stock grant, and stock users cannot change discount
 // through the stock endpoint below.
 app.put('/products/:id/discount',{preHandler:requireAnyPerm(
   [['multishopdiscount','create'],['multishopdiscount','edit']])},async req=>{
  const pid=reqId(req.params.id,'Product');
  const branchId=resolveBranch(req,req.body.branch_id,{required:true});
  const product=await one(`SELECT * FROM products WHERE id=? AND status='active'`,[pid]);
  if(!product)throw notFound('Product not found');
  const discount=req.body.discount;
  if(discount===undefined)throw bad('Discount is required');
  checkDiscount(product.sell_price,product.buy_price,discount);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'product_discount',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,userId:req.user.id,label:'Discount update'},[dhakaToday()]);
   const cur=await one(`SELECT qty,discount FROM branch_stock
     WHERE branch_id=? AND product_id=? FOR UPDATE`,[branchId,pid],conn);
   if(!cur)throw bad('Product is not available in this branch');
   await q(`UPDATE branch_stock SET discount=? WHERE branch_id=? AND product_id=?`,
    [discount,branchId,pid],conn);
   await q(`INSERT INTO discount_updates
     (branch_id,product_id,discount,new_price,created_by) VALUES(?,?,?,?,?)`,
    [branchId,pid,discount,taka(cents(product.sell_price)-cents(discount)),req.user.id],conn);
   const result={qty:Number(cur.qty),discount,prev_discount:Number(cur.discount||0)};
   await idemComplete(conn,idem,result,pid);return result;});
  if(!out.idempotent_replay)await audit(req,'Discount Update',`${product.name}: ${out.discount}`,branchId,null,
   {record:product.name,before:{discount:out.prev_discount},after:{discount:Number(out.discount)}});
  return{ok:true,...out};});
 app.put('/products/:id/stock',{preHandler:requireAnyPerm(
   [['multishopstock','create'],['multishopstock','edit'],
    ['stockupdate','create'],['stockupdate','edit']])},async req=>{
  const pid=reqId(req.params.id,'Product');
  const branchId=resolveBranch(req,req.body.branch_id,{required:true});
  const product=await one(`SELECT * FROM products WHERE id=? AND status='active'`,[pid]);
  if(!product)throw notFound('Product not found');
  const qty=Number(req.body.qty||0);if(!(qty>=0))throw bad('Invalid quantity');
  const discount=req.body.discount;
  if(discount!==undefined)checkDiscount(product.sell_price,product.buy_price,discount);
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'product_stock',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,userId:req.user.id,label:'Stock update'},[dhakaToday()]);
   const cur=await one(`SELECT qty,discount FROM branch_stock
     WHERE branch_id=? AND product_id=? FOR UPDATE`,[branchId,pid],conn);
   const currentQty=cur?Number(cur.qty):0;
   if(req.body.mode!=='add'&&req.body.base_qty!==undefined
     &&Math.abs(currentQty-Number(req.body.base_qty))>0.0001)
    throw new HttpError(409,'STOCK_CONFLICT',
     `Stock changed on another terminal — current stock is ${currentQty}. Refresh and try again`,
     {product_id:pid,branch_id:branchId,current_qty:currentQty});
   const newQty=req.body.mode==='add'?currentQty+qty:qty;
   // Setting stock below the advance-booking reserve is blocked:
   // booked customers already own that qty.
   await assertNotBelowReserve(conn,branchId,pid,newQty,product.name);
   if(discount!==undefined&&cents(discount)!==cents(cur?cur.discount:0)
     &&!can(req.user,'multishopdiscount','create')
     &&!can(req.user,'multishopdiscount','edit'))
    throw forbidden('Permission required: Multi Shop Discount — ask Admin');
   const newDisc=discount!==undefined?discount:(cur?cur.discount:0);
   await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES(?,?,?,?)
     ON DUPLICATE KEY UPDATE qty=VALUES(qty),discount=VALUES(discount)`,
    [branchId,pid,newQty,newDisc],conn);
   await q(`INSERT INTO stock_updates(branch_id,product_id,qty_added,new_stock,created_by)
     VALUES(?,?,?,?,?)`,[branchId,pid,req.body.mode==='add'?qty:newQty-(cur?Number(cur.qty):0),
     newQty,req.user.id],conn);
   if(discount!==undefined)await q(`INSERT INTO discount_updates
     (branch_id,product_id,discount,new_price,created_by) VALUES(?,?,?,?,?)`,
    [branchId,pid,newDisc,taka(cents(product.sell_price)-cents(newDisc)),req.user.id],conn);
   const result={qty:newQty,discount:newDisc,prev_qty:currentQty};
   await idemComplete(conn,idem,result,pid);return result;});
  if(!out.idempotent_replay)await audit(req,'Stock Update',`${product.name}: ${out.qty}`,branchId,null,
   {record:product.name,before:{qty:out.prev_qty},after:{qty:out.qty}});
  return{ok:true,...out};});
 app.post('/products/:id/damage',{preHandler:requirePerm('productdamage','create')},async req=>{
  const pid=reqId(req.params.id,'Product');
  const branchId=resolveBranch(req,req.body.branch_id,{required:true});
  const qty=Number(req.body.qty||0);if(!(qty>0))throw bad('Damage quantity required');
  const date=/^\d{4}-\d{2}-\d{2}$/.test(req.body.date||'')?req.body.date:dhakaToday();
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'product_damage',branchId);
   if(idem.replay)return idem.replay;
   await assertDatesOpen(conn,{branchId,userId:req.user.id,label:'Product damage'},[date]);
   const prod=await one(`SELECT name,buy_price FROM products WHERE id=? AND status='active' FOR UPDATE`,[pid],conn);
   if(!prod)throw notFound('Product not found');
   const warehouseId=id(req.body.warehouse_id);
   if(warehouseId){
    const w=await one(`SELECT * FROM warehouses WHERE id=? AND status='active' FOR UPDATE`,[warehouseId],conn);
    if(!w)throw bad('Warehouse not found');
    if(Number(w.branch_id)!==Number(branchId))throw bad('Warehouse does not belong to the selected branch');
    const avail=await warehouseQty(conn,warehouseId,pid);
    if(avail<qty-0.0001)throw bad('Damage quantity exceeds warehouse stock');
    await addWarehouseStock(conn,warehouseId,branchId,pid,-qty);
    await capRackAssignments(conn,warehouseId,pid);
   }else{
    const bs=await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,[branchId,pid],conn);
    if(!bs)throw notFound('Product not available in this branch');
    if(Number(bs.qty)-await reservedQty(conn,branchId,pid)<qty)
     throw bad('Damage quantity exceeds available stock (advance-booking reserve excluded)');
    await q(`UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,[qty,branchId,pid],conn);
   }
   const loss=taka(Math.round(cents(prod.buy_price)*qty));
   const r=await q(`INSERT INTO product_damage(branch_id,product_id,warehouse_id,qty,loss_amount,note,created_by,damage_date)
     VALUES(?,?,?,?,?,?,?,?)`,[branchId,pid,warehouseId,qty,loss,clean(req.body.note),req.user.id,date],conn);
   const result={id:r.insertId,loss_amount:canSeeCost(req)?loss:0,warehouse_id:warehouseId};
   await idemComplete(conn,idem,result,r.insertId);return result;});
  if(!out.idempotent_replay)await audit(req,'Product Damage',String(pid),branchId);return{ok:true,...out};});
 // Damage edit/delete: stock moves back/adjusts in the same
 // transaction so every device sees the same stock after bootstrap.
 // Warehouse damage adjusts warehouse stock only; branch damage branch only.
 app.put('/product-damage/:id',{preHandler:requirePerm('productdamage','edit')},async req=>{
  const did=reqId(req.params.id,'Damage');
  const qty=Number(req.body.qty||0);if(!(qty>0))throw bad('Damage quantity required');
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'product_damage_edit',null);
   if(idem.replay)return idem.replay;
   const d=await one(`SELECT d.*,p.buy_price FROM product_damage d
     JOIN products p ON p.id=d.product_id WHERE d.id=? FOR UPDATE`,[did],conn);
   if(!d)throw notFound('Damage record not found');
   resolveBranch(req,d.branch_id,{required:true});
   const date=/^\d{4}-\d{2}-\d{2}$/.test(req.body.date||'')?req.body.date:String(d.damage_date).slice(0,10);
   await assertDatesOpen(conn,{branchId:d.branch_id,userId:req.user.id,label:'Product damage edit'},[String(d.damage_date).slice(0,10),date,dhakaToday()]);
   const diff=qty-Number(d.qty);
   if(d.warehouse_id){
    if(diff>0){const avail=await warehouseQty(conn,d.warehouse_id,d.product_id);
     if(avail<diff-0.0001)throw bad('Damage quantity exceeds warehouse stock');}
    await addWarehouseStock(conn,d.warehouse_id,d.branch_id,d.product_id,-diff);
    if(diff>0)await capRackAssignments(conn,d.warehouse_id,d.product_id);
   }else{
    if(diff>0){const bs=await one(`SELECT qty FROM branch_stock
      WHERE branch_id=? AND product_id=? FOR UPDATE`,[d.branch_id,d.product_id],conn);
     if(!bs||Number(bs.qty)-await reservedQty(conn,d.branch_id,d.product_id)<diff)
      throw bad('Damage quantity exceeds available stock (advance-booking reserve excluded)');}
    await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES(?,?,?,0)
     ON DUPLICATE KEY UPDATE qty=qty-VALUES(qty)`,[d.branch_id,d.product_id,diff],conn);
   }
   const loss=taka(Math.round(cents(d.buy_price)*qty));
   await q(`UPDATE product_damage SET qty=?,loss_amount=?,note=?,damage_date=? WHERE id=?`,
    [qty,loss,clean(req.body.note),date,did],conn);
   const result={loss_amount:canSeeCost(req)?loss:0};
   await idemComplete(conn,idem,result,did);return result;});
  if(!out.idempotent_replay)await audit(req,'Product Damage Update',String(did));return{ok:true,...out};});
 app.delete('/product-damage/:id',{preHandler:requirePerm('productdamage','delete')},async req=>{
  const did=reqId(req.params.id,'Damage');
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'product_damage_delete',null);
   if(idem.replay)return idem.replay;
   const d=await one(`SELECT * FROM product_damage WHERE id=? FOR UPDATE`,[did],conn);
   if(!d){const result={ok:true,id:did};await idemComplete(conn,idem,result,did);return result;}
   resolveBranch(req,d.branch_id,{required:true});
   await assertDatesOpen(conn,{branchId:d.branch_id,userId:req.user.id,label:'Product damage delete'},[String(d.damage_date).slice(0,10),dhakaToday()]);
   if(d.warehouse_id)await addWarehouseStock(conn,d.warehouse_id,d.branch_id,d.product_id,Number(d.qty));
   else await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES(?,?,?,0)
    ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)`,[d.branch_id,d.product_id,Number(d.qty)],conn);
   await q(`DELETE FROM product_damage WHERE id=?`,[did],conn);
   const result={ok:true,id:did};await idemComplete(conn,idem,result,did);return result;});
  if(!out.idempotent_replay)await audit(req,'Product Damage Delete',String(did));return out;});
 for(const [route,table,page]of[['product-groups','product_groups','productgroup'],
                               ['product-units','product_units','productunit']]){
  app.get('/'+route,{preHandler:requirePerm(page,'view')},async()=>({data:await q(`SELECT * FROM ${table} ORDER BY name`)}));
  app.post('/'+route,{preHandler:requirePerm(page,'create')},async(req,reply)=>{
   try{const r=await q(`INSERT INTO ${table}(name) VALUES(?)`,[reqStr(req.body.name,'Name',80)]);
    reply.code(201);return{id:r.insertId};}
   catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Already exists');throw e;}});
  app.delete('/'+route+'/:id',{preHandler:requirePerm(page,'delete')},async req=>{
   if(!['admin','superadmin'].includes(req.user.role))
    throw forbidden('This is a global record — only Admin can delete it');
   const rowId=reqId(req.params.id,'Item');
   const row=await one(`SELECT name FROM ${table} WHERE id=?`,[rowId]);
   if(row){ // in-use category/unit: move products to the default, then delete
    if(table==='product_groups')await q(
     `UPDATE products SET group_name='General' WHERE group_name=?`,[row.name]);
    else await q(`UPDATE products SET unit='Pcs' WHERE unit=?`,[row.name]);
    await q(`DELETE FROM ${table} WHERE id=?`,[rowId]);
    await audit(req,'Category/Unit Delete',`${table}: ${row.name}`);}
   return{ok:true};});}
 app.get('/stock-warning',{preHandler:requirePerm('stockwarning','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'bs.branch_id');
  const rows=await q(`SELECT p.id,p.name,p.barcode,p.group_name,p.unit,p.alert_qty,
    bs.branch_id,b.name branch_name,bs.qty stock
   FROM branch_stock bs JOIN products p ON p.id=bs.product_id
   JOIN branches b ON b.id=bs.branch_id
   WHERE p.status='active' AND bs.qty<=p.alert_qty AND ${scope.sql}
   ORDER BY bs.qty LIMIT 500`,scope.params);
  return{data:rows.map(r=>({...r,stock_location:'branch'}))};});
 app.post('/barcode-history',{preHandler:requireAnyPerm(
  [['barcode','print'],['manualbarcode','print'],
   ['chalanbarcode','print'],['barcodecustom','print']])},async(req,reply)=>{
  const items=Array.isArray(req.body.items)?req.body.items:[req.body];
  // History belongs to the printing branch; label price data is stored
  // so Reprint after refresh rebuilds the exact labels (not blank).
  const branchId=resolveBranch(req,req.body.branch_id
   ||(items[0]&&items[0].branch_id),{required:!['admin','superadmin'].includes(req.user.role)});
  for(const it of items.slice(0,200))
   await q(`INSERT INTO barcode_history(product_id,branch_id,product_name,code,qty,size,type,price,discount,original_price,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[id(it.product_id),branchId||null,
    clean(it.product_name,180),clean(it.code,64),
    Math.min(10000,Math.max(1,Number(it.qty)||1)),clean(it.size,20),
    clean(it.type,20),
    it.price==null?null:taka(Math.max(0,cents(it.price))),
    taka(Math.max(0,cents(it.discount||0))),
    it.original_price==null?null:taka(Math.max(0,cents(it.original_price))),
    req.user.id]);
  reply.code(201);return{ok:true};});
 app.get('/barcode-history',{preHandler:requirePerm('barcode','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const scope=branchScope(req,'bh.branch_id');
  const p=paging(req.query);
  const rows=await q(`SELECT bh.*,u.full_name printed_by FROM barcode_history bh
   LEFT JOIN users u ON u.id=bh.created_by WHERE ${scope.sql}
   ORDER BY bh.id DESC LIMIT ? OFFSET ?`,[...scope.params,p.limit,p.offset]);
  return{data:rows};});
 // Datewise/userwise stock & discount update reports
 for(const [route,table,page]of[['reports/stock-updates','stock_updates','multishopstock'],
                               ['reports/discount-updates','discount_updates','multishopdiscount']]){
  app.get('/'+route,{preHandler:requirePerm(page,'view')},async req=>{
   resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'t.branch_id');
   const {from,to}=dateRange(req.query);const p=paging(req.query);
   const where=[`DATE(t.created_at) BETWEEN ? AND ?`,scope.sql];const args=[from,to,...scope.params];
   if(id(req.query.user_id)){where.push('t.created_by=?');args.push(id(req.query.user_id));}
   const total=(await one(`SELECT COUNT(*) c FROM ${table} t WHERE ${where.join(' AND ')}`,args)).c;
   const rows=await q(`SELECT t.*,p.name product_name,p.barcode,b.name branch_name,
     u.full_name updated_by FROM ${table} t
     JOIN products p ON p.id=t.product_id JOIN branches b ON b.id=t.branch_id
     LEFT JOIN users u ON u.id=t.created_by
     WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC LIMIT ? OFFSET ?`,
    [...args,p.limit,p.offset]);
   return{...pageOut(rows,total,p),from,to};});}
};
