'use strict';
/* New modules (2026-12-20): warehouses, stock transfers, racks,
   cashier shifts, HRM (employees/attendance/salary), advance bookings.
   Same rules as the rest of the API: requireAuth + granular requirePerm,
   branch-lock (resolveBranch/branchScope), one transaction per money/stock
   movement, integer-paisa math (money.js), single cash ledger, audit(). */
const crypto=require('crypto');
const {q,one,tx,pool}=require('../db');
const {requireAuth,requirePerm,requireAnyPerm,requireRole,resolveBranch,branchScope,entityScope,newEntityBranch}=require('../middleware');
const {clean,reqStr,reqId,id,notFound,bad,conflict,forbidden,HttpError,audit,ledger,validDate,
 customerDue,resolveAccountId,ledgerAccountId,deleteCause,logDeleted}=require('../helpers');
const {openingDueChange,recordDueAdjustment}=require('../due-adjustment');
const {cents,taka}=require('../money');
const {can,canDayOpenCash}=require('../permissions');
const {checkPassword}=require('../auth');
const {idemBegin,idemComplete}=require('../idempotency');
const {assertDatesOpen}=require('../locked');
const {addBranchStock,addWarehouseStock,capRackAssignments,restoreRackAssignments,warehouseQty,branchQty,sendWarehouseToBranch}=require('../stock-location');
const {reservedQty,aggregateQty}=require('../reserve');
const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
const {dhakaToday,dhakaMonth,addDays}=require('../dhaka-date');
const today=dhakaToday;
const optDate=v=>v&&DATE_RE.test(v)?validDate(v):null;
const statusOf=(v,allowed,def)=>allowed.includes(v)?v:def;
// Branch access for a branch that is not the request's primary branch
// (transfer from/to): admin any, others assigned branches only.
function assertBranchAccess(req,branchId){
 if(!['admin','superadmin'].includes(req.user.role)&&!req.user.branch_ids.includes(Number(branchId)))
  throw new HttpError(403,'FORBIDDEN','You can only access your assigned branch');}
const isAssigned=(req,branchId)=>['admin','superadmin'].includes(req.user.role)
 ||req.user.branch_ids.includes(Number(branchId));
const canCrossBranch=req=>['admin','superadmin'].includes(req.user.role)
 ||can(req.user,'stocktransfer','crossbranch');
// Scope for rows touching two branches (stock transfers).
function dualScope(req,fromCol,toCol){
 if(req.branchId)return{sql:`(${fromCol}=? OR ${toCol}=?)`,
  params:[req.branchId,req.branchId]};
 if(['admin','superadmin'].includes(req.user.role))return{sql:'1=1',params:[]};
 if(!req.user.branch_ids.length)return{sql:'1=0',params:[]};
 const ph=req.user.branch_ids.map(()=>'?').join(',');
 return{sql:`(${fromCol} IN (${ph}) OR ${toCol} IN (${ph}))`,
  params:[...req.user.branch_ids,...req.user.branch_ids]};}
const attach=(rows,items,key)=>{const by={};
 for(const it of items)(by[it[key]]||=[]).push(it);
 for(const r of rows)r.items=by[r.id]||[];return rows;};
// Cost/buy visibility: Admin/Manager, or purchase / purchase invoice
// list view, product create/edit, or sales profit view. Everyone else
// (low-permission staff) gets buy_price/total_buy/stock_value zeroed
// in warehouse/transfer/rack/direct-send responses — sell price and
// quantities stay visible so they can still work.
// Manager preset includes the costprice tick, so managers keep cost
// visibility unless Admin unticks it — role alone no longer grants it.
const canSeeCost=req=>req.user.role==='superadmin'
 ||can(req.user,'costprice','view');
// Counter boss scope: Admin/Super Admin or explicit Branch Dashboard
// tick (migration grants legacy Manager-title counter users once).
const isBossUser=req=>['superadmin','admin'].includes(req.user.role)
 ||can(req.user,'branchdashboard','view');
const maskCost=(req,obj)=>{
 if(canSeeCost(req)||!obj||typeof obj!=='object')return obj;
 const walk=v=>{if(Array.isArray(v)){v.forEach(walk);return;}
  if(v&&typeof v==='object')for(const k of Object.keys(v)){
   if(['buy_price','total_buy','stock_value','cost_total','cost_price',
     'purchase_price','unit_cost','total_cost','loss_amount'].includes(k))v[k]=0;
   else walk(v[k]);}};
 walk(obj);return obj;};
// Merge duplicate product lines, validate qty, sort by product (lock order).
function mergeItems(items){
 if(!Array.isArray(items)||!items.length)throw bad('Items required');
 const merged=new Map();
 for(const it of items||[]){const pid=reqId(it.product_id,'Product');
  const qty=Number(it.qty);
  if(!Number.isFinite(qty)||!(qty>0)||qty>100000)throw bad('Invalid quantity');
  const key=`${pid}@${cents(it.discount||0)}`;
  const cur=merged.get(key)||{product_id:pid,qty:0,discount:it.discount};
  cur.qty+=qty;merged.set(key,cur);}
 return[...merged.values()].sort((a,b)=>a.product_id-b.product_id);}
async function productRow(conn,pid){
 const p=await one(`SELECT * FROM products WHERE id=? AND status='active'`,[pid],conn);
 if(!p)throw bad('A product is not available');return p;}
// Activate/deactivate soft-status rows. Edit OR delete permission may toggle:
// whoever could deactivate can reactivate. Existing references are preserved.
async function statusToggle(req,table,label){
 const rowId=reqId(req.params.id,label);
 const status=statusOf(req.body&&req.body.status,['active','inactive'],null);
 if(!status)throw bad('Status must be active or inactive');
 const row=await one(`SELECT * FROM ${table} WHERE id=?`,[rowId]);
 if(!row)throw notFound(`${label} not found`);
 resolveBranch(req,row.branch_id);
 await q(`UPDATE ${table} SET status=? WHERE id=?`,[status,rowId]);
 await audit(req,`${label} ${status==='active'?'Activate':'Deactivate'}`,
  row.name||String(rowId),row.branch_id);
 return{ok:true,id:rowId,status};}


// Warehouse module on/off comes from Menu Category Layout: unticked
// (inactive) or deleted there means warehouse options must disappear
// from Stock Transfer and the API must refuse warehouse transfers —
// branch-to-branch transfer keeps working either way.
async function warehouseModuleEnabled(){
 const row=await one(`SELECT v FROM settings WHERE k='menu_layout'`);
 let layout=null;try{layout=row?JSON.parse(row.v):null;}catch{}
 if(!layout||typeof layout!=='object')return true;
 if(Array.isArray(layout.deleted)&&layout.deleted.map(String).includes('warehouses'))
  return false;
 for(const k of['inactive','disabled','hidden'])
  if(Array.isArray(layout[k])&&layout[k].map(String).includes('warehouses'))
   return false;
 if(Array.isArray(layout.directModules)
  &&layout.directModules.some(dm=>dm&&String(dm.route)==='warehouses'))
  return true;
 for(const c of Array.isArray(layout.categories)?layout.categories:[])
  for(const it of c&&Array.isArray(c.items)?c.items:[]){
   const route=Array.isArray(it)?String(it[1]||'')
    :String((it&&(it.route||it.key||it.id))||'');
   if(route!=='warehouses')continue;
   const flag=Array.isArray(it)?it[2]
    :(it.active!=null?it.active:it.enabled);
   if(flag===0||flag===false||flag==='0')return false;}
 return true;}
async function assertWarehouseModuleEnabled(){
 if(!await warehouseModuleEnabled())
  throw bad('Warehouse module is disabled — warehouse transfer is not available. Enable the Warehouse module in Menu Category Layout, or transfer branch to branch.');}

module.exports=async app=>{
 app.addHook('preHandler',requireAuth);

 // ---------- Warehouses ----------
 const WH_TYPES=['Main Warehouse','Retail Branch','Cold Storage','Storage'];
 const whType=v=>WH_TYPES.includes(v)?v:'Main Warehouse';
 const optNum=v=>v===undefined||v===null||v===''?null:
  (Number.isFinite(Number(v))&&Number(v)>=0?Number(v):(()=>{throw bad('Invalid number')})());
 const whSelect=`SELECT w.*,b.name branch_name,
   COALESCE(ws.total_products,0) total_products,
   COALESCE(ws.total_qty,0) total_qty,
   COALESCE(ws.stock_value,0) stock_value,
   COALESCE(ws.low_stock_count,0) low_stock_count
  FROM warehouses w JOIN branches b ON b.id=w.branch_id
  LEFT JOIN (SELECT warehouse_id,
    SUM(qty>0) total_products,SUM(qty) total_qty,
    SUM(qty*p.buy_price) stock_value,
    SUM(qty>0 AND qty<=p.alert_qty) low_stock_count
   FROM warehouse_stock s JOIN products p ON p.id=s.product_id
   GROUP BY warehouse_id) ws ON ws.warehouse_id=w.id`;
 async function warehouseCodeFree(code,exceptId,conn){
  if(!code)return null;
  const dup=await one(`SELECT id FROM warehouses WHERE code=? AND id<>?`,
   [code,exceptId||0],conn);
  if(dup)throw conflict('Warehouse code already exists');return code;}
 app.get('/warehouses',{preHandler:requirePerm('warehouses','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'w.branch_id');
  const rows=await q(`${whSelect} WHERE ${scope.sql}
   ORDER BY w.id DESC LIMIT 200`,scope.params);
  return{data:maskCost(req,rows),warehouses:rows};});
 app.post('/warehouses',{preHandler:requirePerm('warehouses','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const name=reqStr(req.body.name,'Warehouse name',120);
   const code=await warehouseCodeFree(clean(req.body.code,60),null,null);
   const vals={branch_id:branchId,name,code,
    warehouse_type:whType(req.body.warehouse_type||req.body.type),
    address:clean(req.body.address),phone:clean(req.body.phone,30),
    manager_name:clean(req.body.manager_name||req.body.manager,120),
    capacity:optNum(req.body.capacity),
    status:statusOf(req.body.status,['active','inactive'],'active')};
   const r=await q(`INSERT INTO warehouses(branch_id,name,code,warehouse_type,
     address,phone,manager_name,capacity,status,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?)`,[vals.branch_id,vals.name,vals.code,
     vals.warehouse_type,vals.address,vals.phone,vals.manager_name,
     vals.capacity,vals.status,req.user.id]);
   await audit(req,'Warehouse Create',name,branchId);
   reply.code(201);return{id:r.insertId,...vals,
    total_products:0,total_qty:0,stock_value:0,low_stock_count:0};});
 app.put('/warehouses/:id',{preHandler:requirePerm('warehouses','edit')},async req=>{
  const wid=reqId(req.params.id,'Warehouse');
  const w=await one(`SELECT * FROM warehouses WHERE id=?`,[wid]);
  if(!w)throw notFound('Warehouse not found');resolveBranch(req,w.branch_id);
  const branchId=req.body.branch_id!==undefined
   ?resolveBranch(req,req.body.branch_id,{required:true}):w.branch_id;
  const code=req.body.code!==undefined
   ?await warehouseCodeFree(clean(req.body.code,60),wid,null):w.code;
  if(Number(branchId)!==Number(w.branch_id)){
   const used=await one(`SELECT
     (SELECT COALESCE(SUM(qty),0) FROM warehouse_stock WHERE warehouse_id=?)+
     (SELECT COUNT(*) FROM racks WHERE warehouse_id=?) u`,[wid,wid]);
   if(Number(used.u)>0)throw bad(
    'Warehouse branch cannot be changed while it has stock or racks — move the stock to a branch first, then edit');}
  try{await q(`UPDATE warehouses SET branch_id=?,name=?,code=?,warehouse_type=?,
    address=?,phone=?,manager_name=?,capacity=?,status=? WHERE id=?`,
   [branchId,req.body.name!==undefined?reqStr(req.body.name,'Warehouse name',120):w.name,
    code,req.body.warehouse_type!==undefined||req.body.type!==undefined
     ?whType(req.body.warehouse_type||req.body.type):w.warehouse_type,
    req.body.address!==undefined?clean(req.body.address):w.address,
    req.body.phone!==undefined?clean(req.body.phone,30):w.phone,
    req.body.manager_name!==undefined||req.body.manager!==undefined
     ?clean(req.body.manager_name||req.body.manager,120):w.manager_name,
    req.body.capacity!==undefined?optNum(req.body.capacity):w.capacity,
    statusOf(req.body.status,['active','inactive'],w.status),wid]);}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Warehouse code already exists');throw e;}
  if(Number(branchId)!==Number(w.branch_id))
   await q(`UPDATE warehouse_stock SET branch_id=? WHERE warehouse_id=?`,
    [branchId,wid]);
  await audit(req,'Warehouse Update',String(wid),branchId);
  const row=await one(`${whSelect} WHERE w.id=?`,[wid]);
  return{ok:true,id:wid,warehouse:maskCost(req,row),data:row};});
 app.delete('/warehouses/:id',{preHandler:requirePerm('warehouses','delete')},
  async req=>{ // soft delete: transfers/racks/stock may reference it
   const wid=reqId(req.params.id,'Warehouse');
   const w=await one(`SELECT * FROM warehouses WHERE id=?`,[wid]);
   if(!w)throw notFound('Warehouse not found');resolveBranch(req,w.branch_id);
   await q(`UPDATE warehouses SET status='inactive' WHERE id=?`,[wid]);
   await audit(req,'Warehouse Delete',w.name,w.branch_id);
   return{ok:true,id:wid,status:'inactive'};});
 app.patch('/warehouses/:id/status',
  {preHandler:requireAnyPerm([['warehouses','edit'],['warehouses','delete']])},
  async req=>statusToggle(req,'warehouses','Warehouse'));
 // Per-warehouse stock rows (picker/report source).
 app.get('/warehouse-stock',{preHandler:requireAnyPerm(
   [['warehouses','view'],['stocktransfer','view'],['rackmanagement','view']])},
  async req=>{resolveBranch(req,req.query.branch_id);
   // Warehouse stock is its own balance, scoped by the WAREHOUSE's
   // branch — branch_stock never appears here and vice versa.
   const scope=branchScope(req,'w.branch_id');
   const rows=await q(`SELECT ws.*,w.branch_id warehouse_branch_id,
     'warehouse' stock_location,w.name warehouse_name,w.code warehouse_code,
     p.name product_name,p.barcode,p.buy_price,p.sell_price,p.alert_qty,
     b.name branch_name FROM warehouse_stock ws
     JOIN warehouses w ON w.id=ws.warehouse_id
     JOIN products p ON p.id=ws.product_id
     JOIN branches b ON b.id=w.branch_id
     WHERE ${scope.sql} ORDER BY w.name,p.name LIMIT 2000`,scope.params);
   return{data:maskCost(req,rows),warehouse_stock:rows};});

 // ---------- Stock transfers ----------
 // Workflow: Create Transfer auto dispatch+receive in one transaction
 // (source minus, destination plus, status received). Cancel reverses
 // it exactly once. Legacy action routes stay for old in-flight rows.
 const trSelect=`SELECT t.*,fb.name from_branch_name,tb.name to_branch_name,
   w.name warehouse_name,fw.name from_warehouse_name,fw.code from_warehouse_code,
   tw.name to_warehouse_name,tw.code to_warehouse_code,
   u.full_name created_by_name,u.username created_by_username,
   au.full_name approved_by_name,au.username approved_by_username,
   du.full_name dispatched_by_name,ru.full_name received_by_name,
   dm.name delivery_man_name,dm.phone delivery_man_phone
  FROM stock_transfers t
  LEFT JOIN delivery_men dm ON dm.id=t.delivery_man_id
  JOIN branches fb ON fb.id=t.from_branch_id
  JOIN branches tb ON tb.id=t.to_branch_id
  LEFT JOIN warehouses w ON w.id=t.warehouse_id
  LEFT JOIN warehouses fw ON fw.id=t.from_warehouse_id
  LEFT JOIN warehouses tw ON tw.id=t.to_warehouse_id
  LEFT JOIN users u ON u.id=t.created_by
  LEFT JOIN users au ON au.id=t.approved_by
  LEFT JOIN users du ON du.id=t.dispatched_by
  LEFT JOIN users ru ON ru.id=t.received_by`;
 // Delivery Man master: add once (+ button), then search/select on
 // every transfer. Saved in DB; transfer keeps id + name snapshot.
 app.get('/delivery-men',{preHandler:requireAnyPerm(
   [['stocktransfer','view'],['stocktransferreport','view']])},async req=>{
   const rows=await q(`SELECT id,name,phone,status FROM delivery_men
    WHERE status='active' ORDER BY name LIMIT 500`);
   return{data:rows,delivery_men:rows};});
 app.post('/delivery-men',{preHandler:requirePerm('stocktransfer','create')},
  async(req,reply)=>{
   const name=reqStr(req.body.name,'Delivery man name',120);
   const phone=clean(req.body.phone,30);
   const dup=await one(`SELECT * FROM delivery_men WHERE status='active'
    AND LOWER(name)=LOWER(?) AND COALESCE(phone,'')=COALESCE(?,'')`,
    [name,phone]);
   if(dup){reply.code(200);return{ok:true,id:dup.id,...dup,existing:true};}
   const r=await q(`INSERT INTO delivery_men(name,phone,created_by)
    VALUES(?,?,?)`,[name,phone,req.user.id]);
   await audit(req,'Delivery Man Create',name,null);
   reply.code(201);
   return{ok:true,id:r.insertId,name,phone,status:'active'};});
 async function resolveDeliveryMan(conn,body){
  const dmId=id(body.delivery_man_id);
  if(!dmId)return{id:null,name:clean(body.driver_name,120)};
  const dm=await one(`SELECT id,name FROM delivery_men
   WHERE id=? AND status='active'`,[dmId],conn);
  if(!dm)throw bad('Delivery man not found — search and select again');
  return{id:dm.id,name:dm.name};}
 app.get('/stock-transfers',{preHandler:requireAnyPerm([['stocktransfer','view'],['stocktransferreport','view']])},
  async req=>{
   resolveBranch(req,req.query.branch_id);
   const scope=dualScope(req,'t.from_branch_id','t.to_branch_id');
   const where=[scope.sql];const args=[...scope.params];
   if(['draft','pending','in_transit','received','approved','completed',
     'rejected','cancelled'].includes(req.query.status)){
    where.push('t.status=?');args.push(req.query.status);}
   const rows=await q(`${trSelect} WHERE ${where.join(' AND ')}
    ORDER BY t.id DESC LIMIT 200`,args);
   if(rows.length){const items=await q(`SELECT sti.*,p.buy_price,p.sell_price
     FROM stock_transfer_items sti LEFT JOIN products p ON p.id=sti.product_id
     WHERE sti.transfer_id IN (${rows.map(()=>'?').join(',')}) ORDER BY sti.id`,
     rows.map(r=>r.id));attach(rows,items,'transfer_id');}
   return{data:maskCost(req,rows),stock_transfers:rows,transfers:rows};});
 async function transferWarehouse(conn,warehouseId,branchId,label){
  if(!warehouseId)return null;
  const w=await one(`SELECT * FROM warehouses WHERE id=? AND status='active'`,
   [warehouseId],conn);
  if(!w)throw bad(`${label} warehouse not found`);
  if(branchId&&Number(w.branch_id)!==Number(branchId))
   throw bad(`${label} warehouse does not belong to the selected branch`);
  return w;}
 app.post('/stock-transfers',{preHandler:requirePerm('stocktransfer','create')},
  async(req,reply)=>{
   const fromWhId=id(req.body.from_warehouse_id||req.body.warehouse_id);
   const toWhId=id(req.body.to_warehouse_id);
   if(fromWhId||toWhId)await assertWarehouseModuleEnabled();
   if(fromWhId&&toWhId&&fromWhId===toWhId)
    throw bad('From and To warehouse cannot be same');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'stock_transfer',id(req.body.from_branch_id));
    if(idem.replay)return idem.replay;
    const fromWh=await transferWarehouse(conn,fromWhId,
     id(req.body.from_branch_id),'From');
    const toWh=await transferWarehouse(conn,toWhId,
     id(req.body.to_branch_id),'To');
    const fromId=fromWh?Number(fromWh.branch_id)
     :reqId(req.body.from_branch_id,'From branch');
    const toId=toWh?Number(toWh.branch_id)
     :reqId(req.body.to_branch_id,'To branch');
    if(fromId===toId&&!fromWh&&!toWh)
     throw bad('From and To cannot be same');
    assertBranchAccess(req,fromId);
    if(!isAssigned(req,toId)&&!canCrossBranch(req))
     throw new HttpError(403,'FORBIDDEN',
      'Cross-Branch Transfer permission is required to transfer to another branch');
    req.branchId=fromId;
    await assertDatesOpen(conn,{branchId:fromId,accountId:id(req.body.account_id),userId:req.user.id,label:'Stock transfer'},[optDate(req.body.transfer_date)||today()]);
    await assertDatesOpen(conn,{branchId:toId,userId:req.user.id,label:'Stock transfer'},[optDate(req.body.transfer_date)||today()]);
    for(const bid of[fromId,toId]){
     const b=await one(`SELECT id FROM branches WHERE id=? AND status='active'`,
      [bid],conn);if(!b)throw bad('Branch not found');}
    const lines=mergeItems(req.body.items);
    const named=[];
    for(const l of lines){const p=await productRow(conn,l.product_id);
     const src=(req.body.items||[]).find(x=>Number(x.product_id)===l.product_id)||{};
     named.push({...l,product_name:p.name,barcode:p.barcode,
      batch_no:clean(src.batch_no||src.batch,80)});}
    const status='received'; // auto dispatch+receive below
    const cost=Math.max(0,cents(req.body.transport_cost||0));
    const dman=await resolveDeliveryMan(conn,req.body);
    const r=await q(`INSERT INTO stock_transfers(transfer_no,from_branch_id,
      to_branch_id,warehouse_id,from_warehouse_id,to_warehouse_id,
      transfer_date,reference_no,delivery_man_id,driver_name,
      transport_cost,account_id,status,note,created_by,
      approved_by,dispatched_by,dispatched_at,received_by,received_at,
      completed_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'received',?,?,?,?,NOW(),?,NOW(),NOW())`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,fromId,toId,
      fromWhId,fromWhId,toWhId,optDate(req.body.transfer_date)||today(),
      clean(req.body.reference_no,80),dman.id,dman.name,
      taka(cost),id(req.body.account_id),
      clean(req.body.note,500),req.user.id,
      req.user.id,req.user.id,req.user.id],conn);
    const transferNo=`TRF-${1000+r.insertId}`;
    await q(`UPDATE stock_transfers SET transfer_no=? WHERE id=?`,
     [transferNo,r.insertId],conn);
    for(const l of named)await q(`INSERT INTO stock_transfer_items
      (transfer_id,product_id,product_name,qty,barcode,batch_no)
      VALUES(?,?,?,?,?,?)`,
     [r.insertId,l.product_id,l.product_name,l.qty,l.barcode,l.batch_no],conn);
    // Automatic dispatch + receive: source minus, destination plus,
    // same transaction — insufficient stock rolls the whole create back.
    const tRow={id:r.insertId,transfer_no:transferNo,from_branch_id:fromId,
     to_branch_id:toId,from_warehouse_id:fromWhId,to_warehouse_id:toWhId,
     transport_cost:taka(cost),account_id:id(req.body.account_id),
     transfer_date:optDate(req.body.transfer_date)||today()};
    const dbItems=await q(`SELECT * FROM stock_transfer_items
     WHERE transfer_id=? ORDER BY product_id`,[r.insertId],conn);
    await dispatchStock(conn,tRow,dbItems);
    await transferCost(conn,req,tRow,1);
    await receiveStock(conn,tRow,dbItems,new Map());
    const result={ok:true,id:r.insertId,transfer_no:transferNo,
     delivery_man_id:dman.id,driver_name:dman.name,from_branch_id:fromId,
     to_branch_id:toId,warehouse_id:fromWhId,from_warehouse_id:fromWhId,
     to_warehouse_id:toWhId,status,items:named};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Stock Transfer Create',out.transfer_no,out.from_branch_id);
   reply.code(201);return maskCost(req,out);});
 // Lock branch+warehouse stock rows for items in global order.
 async function lockTransferStock(conn,t,items){
  for(const it of items){
   // Warehouse side never creates a branch_stock row: warehouse and
   // branch balances stay totally separate.
   if(!t.from_warehouse_id)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
    VALUES(?,?,0,0) ON DUPLICATE KEY UPDATE qty=qty`,
    [t.from_branch_id,it.product_id],conn);
   if(!t.to_warehouse_id)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
    VALUES(?,?,0,0) ON DUPLICATE KEY UPDATE qty=qty`,
    [t.to_branch_id,it.product_id],conn);
   if(t.from_warehouse_id)await q(`INSERT INTO warehouse_stock
    (warehouse_id,product_id,branch_id,qty) VALUES(?,?,?,0)
    ON DUPLICATE KEY UPDATE qty=qty`,
    [t.from_warehouse_id,it.product_id,t.from_branch_id],conn);
   if(t.to_warehouse_id)await q(`INSERT INTO warehouse_stock
    (warehouse_id,product_id,branch_id,qty) VALUES(?,?,?,0)
    ON DUPLICATE KEY UPDATE qty=qty`,
    [t.to_warehouse_id,it.product_id,t.to_branch_id],conn);}
  const pairs=[];
  for(const it of items){
   if(!t.from_warehouse_id)pairs.push([t.from_branch_id,it.product_id]);
   if(!t.to_warehouse_id)pairs.push([t.to_branch_id,it.product_id]);}
  pairs.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const locked=pairs.length?await q(`SELECT branch_id,product_id,qty FROM branch_stock
   WHERE ${pairs.map(()=>' (branch_id=? AND product_id=?)').join(' OR ')}
   ORDER BY branch_id,product_id FOR UPDATE`,pairs.flat(),conn):[];
  const branchQty={};for(const r of locked)
   branchQty[`${r.branch_id}:${r.product_id}`]=Number(r.qty);
  const whQty={};
  const whIds=[t.from_warehouse_id,t.to_warehouse_id].filter(Boolean);
  if(whIds.length){
   const rows=await q(`SELECT warehouse_id,product_id,qty FROM warehouse_stock
    WHERE warehouse_id IN (${whIds.map(()=>'?').join(',')})
     AND product_id IN (${items.map(()=>'?').join(',')})
    ORDER BY warehouse_id,product_id FOR UPDATE`,
    [...whIds,...items.map(i=>i.product_id)],conn);
   for(const r of rows)whQty[`${r.warehouse_id}:${r.product_id}`]=Number(r.qty);}
  return{branchQty,whQty};}
 // Source minus: branch stock always; warehouse stock too. Stock not yet
 // allocated to any warehouse in the branch may be allocated to the source
 // warehouse first (branch total unchanged by the allocation itself).
 // Separate balances: source location is the From warehouse when one
 // is selected, otherwise the From branch. Warehouse stock decreases
 // ONLY here (send/transfer out) — never on POS sale/return/exchange.
 async function dispatchStock(conn,t,items){
  await lockTransferStock(conn,t,items);
  // Duplicate product rows (legacy transfers) are checked on their
  // SUM so together they can never drive stock negative.
  for(const it of aggregateQty(items)){
   const avail=t.from_warehouse_id
    ?await warehouseQty(conn,t.from_warehouse_id,it.product_id)
    :Number((await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
      [t.from_branch_id,it.product_id],conn)||{}).qty||0)
     -await reservedQty(conn,t.from_branch_id,it.product_id);
   if(avail<Number(it.qty)-0.0001)
    throw new HttpError(400,avail<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
     `Not enough ${t.from_warehouse_id?'warehouse':'branch'} stock for ${it.product_name} — available ${Math.max(0,avail)}, requested ${Number(it.qty)}${t.from_warehouse_id?'':' (advance-booking reserve excluded)'}`,
     {product_id:it.product_id,product_name:it.product_name,
      available:Math.max(0,avail),requested:Number(it.qty)});}
  for(const it of items){
   const before=t.from_warehouse_id
    ?await warehouseQty(conn,t.from_warehouse_id,it.product_id)
    :await branchQty(conn,t.from_branch_id,it.product_id);
   let cuts=[];
   if(t.from_warehouse_id){
    await addWarehouseStock(conn,t.from_warehouse_id,t.from_branch_id,it.product_id,-Number(it.qty));
    cuts=await capRackAssignments(conn,t.from_warehouse_id,it.product_id)||[];
   }else await addBranchStock(conn,t.from_branch_id,it.product_id,-Number(it.qty));
   // Challan before/after snapshot + exact rack cuts, so cancel can
   // restore allocation and print never re-derives from current stock.
   await q(`UPDATE stock_transfer_items SET source_before=?,source_after=?,
     rack_restore=? WHERE id=?`,
    [before,before-Number(it.qty),cuts.length?JSON.stringify(cuts):null,it.id],conn);
   it.source_before=before;it.source_after=before-Number(it.qty);}}
 async function receiveStock(conn,t,items,received){
  await lockTransferStock(conn,t,items);
  for(const it of items){
   const got=received.get(Number(it.id));
   const qty=got?got.received_qty:Number(it.qty);
   const dmg=got?got.damage_qty:0;
   const short=Math.max(0,Number(it.qty)-qty-dmg);
   const before=t.to_warehouse_id
    ?await warehouseQty(conn,t.to_warehouse_id,it.product_id)
    :await branchQty(conn,t.to_branch_id,it.product_id);
   if(t.to_warehouse_id)
    await addWarehouseStock(conn,t.to_warehouse_id,t.to_branch_id,it.product_id,qty);
   else await addBranchStock(conn,t.to_branch_id,it.product_id,qty);
   await q(`UPDATE stock_transfer_items SET received_qty=?,damage_qty=?,
     short_qty=?,dest_before=?,dest_after=?,discrepancy_note=? WHERE id=?`,
    [qty,dmg,short,before,before+qty,got?got.discrepancy_note:null,it.id],conn);
   it.received_qty=qty;it.damage_qty=dmg;it.short_qty=short;
   it.dest_before=before;it.dest_after=before+qty;}}
 async function restockSource(conn,t,items){
  await lockTransferStock(conn,t,items);
  for(const it of items){
   if(t.from_warehouse_id){
    await addWarehouseStock(conn,t.from_warehouse_id,t.from_branch_id,it.product_id,Number(it.qty));
    let cuts=[];try{cuts=JSON.parse(it.rack_restore||'[]')}catch{}
    await restoreRackAssignments(conn,cuts);
   }else await addBranchStock(conn,t.from_branch_id,it.product_id,Number(it.qty));
   await q(`UPDATE stock_transfer_items SET source_after=source_before,
     rack_restore=NULL WHERE id=?`,[it.id],conn);}}
 // Transport cost = expense + cash ledger on dispatch; reversed on cancel.
 async function transferCost(conn,req,t,sign){
  const cost=cents(t.transport_cost||0);if(!cost)return;
  const accountId=await ledgerAccountId(conn,t.account_id,t.from_branch_id);
  if(sign>0){
   await q(`INSERT INTO expenses(branch_id,account_id,title,category,amount,
     expense_date,created_by) VALUES(?,?,?,?,?,?,?)`,
    [t.from_branch_id,accountId,`Stock Transfer ${t.transfer_no} Transport`,
     'Transport',taka(cost),t.transfer_date||today(),req.user.id],conn);
   await ledger(conn,{accountId,branchId:t.from_branch_id,type:'expense',
    amount:-taka(cost),refType:'stock_transfer',refId:t.id,
    date:t.transfer_date||today(),userId:req.user.id});
  }else{
   await q(`UPDATE expenses SET status='deleted' WHERE branch_id=?
     AND title=? AND category='Transport' AND amount=? AND status='active'
     LIMIT 1`,[t.from_branch_id,
     `Stock Transfer ${t.transfer_no} Transport`,taka(cost)],conn);
   await ledger(conn,{accountId,branchId:t.from_branch_id,type:'expense',
    amount:taka(cost),refType:'stock_transfer',refId:t.id,
    date:today(),userId:req.user.id});}}
 async function transferAction(req,action){
  const tid=reqId(req.params.id,'Stock transfer');
  // Delete (cancel) is destructive: the current user must re-enter
  // their login password, verified server-side with bcrypt BEFORE any
  // stock moves. Wrong/missing password = English error, stock and
  // transfer untouched. Correct password reverses stock exactly once
  // (row lock + status flip in the transaction below).
  if(action==='cancel'){
   const pw=req.body&&req.body.password;
   if(!pw)throw bad('Password is required to delete this stock transfer');
   const u=await one(`SELECT password_hash FROM users WHERE id=?`,[req.user.id]);
   if(!u||!await checkPassword(pw,u.password_hash))
    throw bad('Incorrect password — stock transfer was not deleted, stock unchanged');}
  const out=await tx(async conn=>{
   const idem=await idemBegin(conn,req,'stock_transfer_'+action,null);
   if(idem.replay)return idem.replay;
   const t=await one(`SELECT * FROM stock_transfers WHERE id=? FOR UPDATE`,
    [tid],conn);
   if(!t)throw notFound('Stock transfer not found');
   const fromSide=isAssigned(req,t.from_branch_id)
    ||Number(t.created_by)===Number(req.user.id);
   const toSide=isAssigned(req,t.to_branch_id);
   const allowed=['submit','dispatch','cancel'].includes(action)?fromSide
    :action==='receive'||action==='approve'?toSide
    :toSide||fromSide;
   if(!allowed)throw new HttpError(403,'FORBIDDEN',
    action==='receive'||action==='approve'
     ?'Only the destination branch or Admin can receive this transfer'
     :'Only the creator, From branch or Admin can do this transfer action');
   if((action==='approve'||action==='receive')&&!['admin','superadmin'].includes(req.user.role)
     &&Number(t.created_by)===Number(req.user.id)
     &&Number(t.from_branch_id)!==Number(t.to_branch_id))
    throw new HttpError(403,'FORBIDDEN',
     'You cannot approve your own stock transfer — another user or Admin must approve it');
   req.branchId=t.from_branch_id;
   if(['dispatch','receive','approve','cancel'].includes(action)){
    await assertDatesOpen(conn,{branchId:t.from_branch_id,accountId:t.account_id,userId:req.user.id,label:'Stock transfer'},[t.transfer_date,today()]);
    await assertDatesOpen(conn,{branchId:t.to_branch_id,userId:req.user.id,label:'Stock transfer'},[t.transfer_date,today()]);}
   const items=await q(`SELECT * FROM stock_transfer_items WHERE transfer_id=?
    ORDER BY product_id`,[tid],conn);
   if(!items.length)throw bad('Transfer has no items');
   const base={id:tid,transfer_no:t.transfer_no,
    from_branch_id:t.from_branch_id,to_branch_id:t.to_branch_id,items};
   if(action==='submit'){
    if(t.status!=='draft')throw bad('Only draft transfer can be submitted');
    await q(`UPDATE stock_transfers SET status='pending' WHERE id=?`,[tid],conn);
    return idemComplete(conn,idem,{ok:true,...base,status:'pending'},tid);}
   if(action==='reject'){
    if(!['draft','pending'].includes(t.status))
     throw bad('Only draft or pending transfer can be rejected');
    await q(`UPDATE stock_transfers SET status='rejected' WHERE id=?`,[tid],conn);
    return idemComplete(conn,idem,{ok:true,...base,status:'rejected'},tid);}
   if(action==='cancel'){
    // Exactly once: row is FOR UPDATE locked and status flips to
    // cancelled in the same transaction, so a second cancel is rejected.
    if(!['draft','pending','in_transit','received','completed'].includes(t.status))
     throw bad('This transfer is already '+t.status+' — it cannot be cancelled again');
    if(t.status==='in_transit'){await restockSource(conn,t,items);
     await transferCost(conn,req,t,-1);}
    if(['received','completed'].includes(t.status)){
     // Reverse: destination minus received qty, source plus same qty.
     await lockTransferStock(conn,t,items);
     for(const it of aggregateQty(items.map(x=>({...x,
       qty:x.received_qty==null?x.qty:x.received_qty})))){
      const avail=t.to_warehouse_id
       ?await warehouseQty(conn,t.to_warehouse_id,it.product_id)
       :Number((await one(`SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=? FOR UPDATE`,
         [t.to_branch_id,it.product_id],conn)||{}).qty||0);
      if(avail<Number(it.qty)-0.0001)
       throw new HttpError(400,'NOT_ENOUGH_STOCK',
        `Cannot delete — destination stock for ${it.product_name} is ${Math.max(0,avail)}, transfer received ${Number(it.qty)} (already sold or moved)`,
        {product_id:it.product_id,product_name:it.product_name,
         available:Math.max(0,avail),requested:Number(it.qty)});}
     for(const it of items){
      const qty=Number(it.received_qty==null?it.qty:it.received_qty);
      if(t.to_warehouse_id)
       await addWarehouseStock(conn,t.to_warehouse_id,t.to_branch_id,it.product_id,-qty);
      else await addBranchStock(conn,t.to_branch_id,it.product_id,-qty);
      if(t.from_warehouse_id){
       await addWarehouseStock(conn,t.from_warehouse_id,t.from_branch_id,it.product_id,qty);
       let cuts=[];try{cuts=JSON.parse(it.rack_restore||'[]')}catch{}
       await restoreRackAssignments(conn,cuts);}
      else await addBranchStock(conn,t.from_branch_id,it.product_id,qty);
      await q(`UPDATE stock_transfer_items SET received_qty=0,short_qty=qty,
        source_after=source_before,dest_after=dest_before,rack_restore=NULL
        WHERE id=?`,[it.id],conn);}
     await transferCost(conn,req,t,-1);}
    await q(`UPDATE stock_transfers SET status='cancelled' WHERE id=?`,[tid],conn);
    return idemComplete(conn,idem,{ok:true,...base,status:'cancelled'},tid);}
   if(action==='dispatch'){
    if(t.status!=='pending')
     throw bad('Only pending transfer can be dispatched');
    await dispatchStock(conn,t,items);
    await transferCost(conn,req,t,1);
    await q(`UPDATE stock_transfers SET status='in_transit',dispatched_by=?,
     dispatched_at=NOW() WHERE id=?`,[req.user.id,tid],conn);
    return idemComplete(conn,idem,{ok:true,...base,status:'in_transit'},tid);}
   // receive / approve
   const received=new Map();
   const overallNote=clean(req.body&&req.body.discrepancy_note,500);
   for(const line of(req.body&&req.body.items)||[]){
    const it=items.find(x=>Number(x.id)===Number(line.id)
     ||Number(x.product_id)===Number(line.product_id));
    if(!it)throw bad('A received item does not match this transfer — refresh and try again');
    const got=line.received_qty===undefined?Number(it.qty):Number(line.received_qty);
    const dmg=Number(line.damage_qty||0);
    if(!(got>=0)||got>Number(it.qty)+0.0001||!(dmg>=0)
      ||got+dmg>Number(it.qty)+0.0001)
     throw bad(`Received plus damage quantity cannot exceed sent quantity for ${it.product_name}`);
    const short=Math.max(0,Number(it.qty)-got-dmg);
    const lineNote=clean(line.discrepancy_note,500);
    if((short>0.0001||dmg>0.0001)&&!lineNote&&!overallNote)
     throw bad(`Discrepancy note is required for short/damage quantity of ${it.product_name} — write the reason, then receive again`);
    const prev=received.get(Number(it.id));
    const agg={received_qty:(prev?prev.received_qty:0)+got,
     damage_qty:(prev?prev.damage_qty:0)+dmg,
     discrepancy_note:lineNote||(prev&&prev.discrepancy_note)};
    if(agg.received_qty+agg.damage_qty>Number(it.qty)+0.0001)
     throw bad(`Received plus damage quantity cannot exceed sent quantity for ${it.product_name}`);
    received.set(Number(it.id),agg);}
   const note=overallNote;
   if(t.status==='pending'&&action==='approve'){
    // Legacy one-step approve: source minus + destination plus together.
    await dispatchStock(conn,t,items);
    await transferCost(conn,req,t,1);
    await receiveStock(conn,t,items,received);
    await q(`UPDATE stock_transfers SET status='completed',approved_by=?,
     dispatched_by=?,dispatched_at=NOW(),received_by=?,received_at=NOW(),
     completed_at=NOW(),discrepancy_note=COALESCE(?,discrepancy_note)
     WHERE id=?`,[req.user.id,req.user.id,req.user.id,note,tid],conn);
    return idemComplete(conn,idem,{ok:true,...base,status:'completed'},tid);}
   if(t.status!=='in_transit')
    throw bad('Only in-transit transfer can be received');
   await receiveStock(conn,t,items,received);
   await q(`UPDATE stock_transfers SET status='received',approved_by=?,
    received_by=?,received_at=NOW(),completed_at=NOW(),
    discrepancy_note=COALESCE(?,discrepancy_note) WHERE id=?`,
    [req.user.id,req.user.id,note,tid],conn);
   return idemComplete(conn,idem,{ok:true,...base,status:'received'},tid);});
  if(!out.idempotent_replay)await audit(req,`Stock Transfer ${action}`,out.transfer_no,out.from_branch_id);
  return maskCost(req,out);}
 for(const action of['submit','dispatch','receive','approve','reject','cancel'])
  app.post(`/stock-transfers/:id/${action}`,
   // Delete re-checks the login password: rate-limit it like
   // change-password / branch delete so it cannot be brute-forced.
   {preHandler:requirePerm('stocktransfer',
     action==='cancel'?'delete':'edit'),
    ...(action==='cancel'
     ?{config:{rateLimit:{max:10,timeWindow:'15 minutes'}}}:{})},
   async req=>transferAction(req,action));

 // Admin direct send: warehouse -> selected branch in one step.
 // Warehouse minus, branch plus, total unchanged. Returns full print
 // details (product/qty/purchase price/sell price/total/branch/date/user).
 app.post('/warehouses/:id/direct-send',
  {preHandler:requirePerm('stocktransfer','create')},
  async(req,reply)=>{
   const wid=reqId(req.params.id,'Warehouse');
   await assertWarehouseModuleEnabled();
   const toBranchId=reqId(req.body.to_branch_id||req.body.branch_id,'Branch');
   const date=optDate(req.body.transfer_date||req.body.date)||today();
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'warehouse_direct_send',toBranchId);
    if(idem.replay)return idem.replay;
    const wh=await one(`SELECT w.*,b.name branch_name FROM warehouses w
     JOIN branches b ON b.id=w.branch_id WHERE w.id=? AND w.status='active' FOR UPDATE`,
     [wid],conn);
    if(!wh)throw notFound('Warehouse not found');
    // Permission strict: Admin any branch; others need cross-branch
    // transfer permission plus assigned source warehouse branch.
    if(req.user.role!=='superadmin'
     &&!can(req.user,'stocktransfer','edit'))
     throw new HttpError(403,'FORBIDDEN',
      'Stock Transfer create and edit permission is required for direct send');
    if(!['admin','superadmin'].includes(req.user.role)){
     assertBranchAccess(req,wh.branch_id);
     if(!canCrossBranch(req)&&!isAssigned(req,toBranchId))
      throw new HttpError(403,'FORBIDDEN',
       'Cross-Branch Transfer permission is required to send stock to another branch');
    }
    const toBranch=await one(`SELECT * FROM branches WHERE id=? AND status='active'`,
     [toBranchId],conn);
    if(!toBranch)throw bad('Branch not found');
    await assertDatesOpen(conn,{branchId:wh.branch_id,userId:req.user.id,
     label:'Warehouse send'},[date]);
    await assertDatesOpen(conn,{branchId:toBranchId,userId:req.user.id,
     label:'Warehouse send'},[date]);
    const lines=mergeItems(req.body.items);
    const named=[];
    for(const l of lines){const prod=await productRow(conn,l.product_id);
     named.push({...l,product_name:prod.name,barcode:prod.barcode,
      buy_price:Number(prod.buy_price),sell_price:Number(prod.sell_price),
      total_buy:taka(Math.round(cents(prod.buy_price)*l.qty)),
      total_sell:taka(Math.round(cents(prod.sell_price)*l.qty))});}
    const cost=Math.max(0,cents(req.body.transport_cost||0));
    const dman=await resolveDeliveryMan(conn,req.body);
    const r=await q(`INSERT INTO stock_transfers(transfer_no,from_branch_id,
      to_branch_id,warehouse_id,from_warehouse_id,to_warehouse_id,
      transfer_date,reference_no,delivery_man_id,driver_name,
      transport_cost,account_id,status,note,created_by,
      approved_by,dispatched_by,dispatched_at,received_by,received_at,
      completed_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'received',?,?,?,?,NOW(),?,NOW(),NOW())`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,wh.branch_id,toBranchId,
      wid,wid,null,date,clean(req.body.reference_no,80),dman.id,
      dman.name,
      taka(cost),id(req.body.account_id),clean(req.body.note,500),
      req.user.id,req.user.id,req.user.id,req.user.id],conn);
    const transferNo=`TRF-${1000+r.insertId}`;
    await q(`UPDATE stock_transfers SET transfer_no=? WHERE id=?`,
     [transferNo,r.insertId],conn);
    for(const l of named)await q(`INSERT INTO stock_transfer_items
      (transfer_id,product_id,product_name,qty,received_qty,barcode)
      VALUES(?,?,?,?,?,?)`,
     [r.insertId,l.product_id,l.product_name,l.qty,l.qty,l.barcode],conn);
    const snaps=await sendWarehouseToBranch(conn,{warehouse:wh,branchId:toBranchId,items:named});
    for(const l of named){const sn=snaps[l.product_id];if(!sn)continue;
     l.source_before=sn.source_before;l.source_after=sn.source_after;
     l.dest_before=sn.dest_before;l.dest_after=sn.dest_after;
     await q(`UPDATE stock_transfer_items SET received_qty=?,short_qty=0,
       source_before=?,source_after=?,dest_before=?,dest_after=?,rack_restore=?
       WHERE transfer_id=? AND product_id=?`,
      [l.qty,sn.source_before,sn.source_after,sn.dest_before,sn.dest_after,
       sn.rack_restore&&sn.rack_restore.length?JSON.stringify(sn.rack_restore):null,
       r.insertId,l.product_id],conn);}
    if(cost>0)await transferCost(conn,req,{id:r.insertId,transfer_no:transferNo,
     from_branch_id:wh.branch_id,transport_cost:taka(cost),
     account_id:id(req.body.account_id),transfer_date:date},1);
    const result={ok:true,id:r.insertId,transfer_no:transferNo,status:'received',
     warehouse_id:wid,warehouse_name:wh.name,from_branch_id:wh.branch_id,
     from_branch_name:wh.branch_name,to_branch_id:toBranchId,
     to_branch_name:toBranch.name,transfer_date:date,
     user:req.user.full_name||req.user.username,items:named,
     total_qty:named.reduce((a,l)=>a+Number(l.qty),0),
     total_buy:taka(named.reduce((a,l)=>a+cents(l.total_buy),0)),
     total_sell:taka(named.reduce((a,l)=>a+cents(l.total_sell),0))};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Warehouse Direct Send',out.transfer_no,out.to_branch_id);
   reply.code(201);return maskCost(req,out);});
 // ---------- Racks + product rack assignment ----------
 const rackSelect=`SELECT r.*,b.name branch_name,w.name warehouse_name,
   w.code warehouse_code,COALESCE(pa.assigned_qty,0) assigned_qty,
   COALESCE(pa.product_count,0) product_count
  FROM racks r JOIN branches b ON b.id=r.branch_id
  LEFT JOIN warehouses w ON w.id=r.warehouse_id
  LEFT JOIN (SELECT rack_id,SUM(qty) assigned_qty,
    COUNT(DISTINCT product_id) product_count
   FROM product_rack_assignments GROUP BY rack_id) pa ON pa.rack_id=r.id`;
 const rackLocation=(warehouseCode,r,bin)=>{
  const parts=[warehouseCode||'WH',r.zone,r.aisle,
   r.code||r.name,r.shelf,bin].filter(Boolean)
   .map(x=>String(x).trim().toUpperCase().replace(/\s+/g,'-'));
  return parts.join('-');};
 app.get('/racks',{preHandler:requirePerm('rackmanagement','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'r.branch_id');
  const rows=await q(`${rackSelect} WHERE ${scope.sql}
   ORDER BY r.id DESC LIMIT 200`,scope.params);
  return{data:maskCost(req,rows),racks:rows};});
 async function rackWarehouse(conn,warehouseId,branchId){
  if(!warehouseId)return null;
  const w=await one(`SELECT * FROM warehouses WHERE id=? AND status='active'`,
   [warehouseId],conn);
  if(!w)throw bad('Warehouse not found');
  if(Number(w.branch_id)!==Number(branchId))
   throw bad('Warehouse does not belong to this branch');
  return w;}
 app.post('/racks',{preHandler:requirePerm('rackmanagement','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const name=reqStr(req.body.name,'Rack name',120);
   const wh=await rackWarehouse(null,id(req.body.warehouse_id),branchId);
   const fields={name,code:clean(req.body.code,60),
    zone:clean(req.body.zone,60),aisle:clean(req.body.aisle,60),
    shelf:clean(req.body.shelf,60)};
   const location=clean(req.body.location_code,120)
    ||rackLocation(wh&&wh.code,fields,null);
   const r=await q(`INSERT INTO racks(branch_id,warehouse_id,name,code,
     description,zone,aisle,shelf,capacity_qty,location_code,status)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[branchId,wh?wh.id:null,name,fields.code,
     clean(req.body.description),fields.zone,fields.aisle,fields.shelf,
     optNum(req.body.capacity_qty),location,
     statusOf(req.body.status,['active','inactive'],'active')]);
   await audit(req,'Rack Create',name,branchId);
   reply.code(201);return{id:r.insertId,branch_id:branchId,
    warehouse_id:wh?wh.id:null,...fields,location_code:location,
    capacity_qty:optNum(req.body.capacity_qty)};});
 app.put('/racks/:id',{preHandler:requirePerm('rackmanagement','edit')},async req=>{
  const rid=reqId(req.params.id,'Rack');
  const rack=await one(`SELECT * FROM racks WHERE id=?`,[rid]);
  if(!rack)throw notFound('Rack not found');resolveBranch(req,rack.branch_id);
  const branchId=req.body.branch_id!==undefined
   ?resolveBranch(req,req.body.branch_id,{required:true}):rack.branch_id;
  const wh=req.body.warehouse_id!==undefined
   ?await rackWarehouse(null,id(req.body.warehouse_id),branchId)
   :(rack.warehouse_id?await one(`SELECT * FROM warehouses WHERE id=?`,
     [rack.warehouse_id]):null);
  if(wh&&Number(wh.branch_id)!==Number(branchId))
   throw bad('Warehouse does not belong to this branch');
  if(Number(branchId)!==Number(rack.branch_id)){
   const used=await one(`SELECT COUNT(*) c FROM product_rack_assignments
    WHERE rack_id=? AND qty>0`,[rid]);
   if(Number(used.c)>0)throw bad(
    'Rack branch cannot be changed while products are assigned to it — remove the assignments first, then edit');}
  if(req.body.capacity_qty!==undefined&&req.body.capacity_qty!==null){
   const cap=optNum(req.body.capacity_qty);
   const used=await one(`SELECT COALESCE(SUM(qty),0) s
    FROM product_rack_assignments WHERE rack_id=?`,[rid]);
   if(cap!==null&&cap<Number(used.s)-0.0001)throw bad(
    `Rack capacity cannot be less than assigned quantity ${Number(used.s)}`);}
  const fields={
   name:req.body.name!==undefined?reqStr(req.body.name,'Rack name',120):rack.name,
   code:req.body.code!==undefined?clean(req.body.code,60):rack.code,
   zone:req.body.zone!==undefined?clean(req.body.zone,60):rack.zone,
   aisle:req.body.aisle!==undefined?clean(req.body.aisle,60):rack.aisle,
   shelf:req.body.shelf!==undefined?clean(req.body.shelf,60):rack.shelf};
  const location=req.body.location_code!==undefined
   ?clean(req.body.location_code,120)
   :rackLocation(wh&&wh.code,fields,null);
  await q(`UPDATE racks SET branch_id=?,warehouse_id=?,name=?,code=?,
    description=?,zone=?,aisle=?,shelf=?,capacity_qty=?,location_code=?,
    status=? WHERE id=?`,[branchId,wh?wh.id:null,fields.name,fields.code,
    req.body.description!==undefined?clean(req.body.description):rack.description,
    fields.zone,fields.aisle,fields.shelf,
    req.body.capacity_qty!==undefined?optNum(req.body.capacity_qty):rack.capacity_qty,
    location,statusOf(req.body.status,['active','inactive'],rack.status),rid]);
  await audit(req,'Rack Update',String(rid),branchId);
  const row=await one(`${rackSelect} WHERE r.id=?`,[rid]);
  return{ok:true,id:rid,rack:row,data:row};});
 app.delete('/racks/:id',{preHandler:requirePerm('rackmanagement','delete')},
  async req=>{const rid=reqId(req.params.id,'Rack');
   const rack=await one(`SELECT * FROM racks WHERE id=?`,[rid]);
   if(!rack)throw notFound('Rack not found');resolveBranch(req,rack.branch_id);
   await q(`UPDATE racks SET status='inactive' WHERE id=?`,[rid]);
   await audit(req,'Rack Delete',rack.name,rack.branch_id);
   return{ok:true,id:rid,status:'inactive'};});
 app.patch('/racks/:id/status',
  {preHandler:requireAnyPerm([['rackmanagement','edit'],['rackmanagement','delete']])},
  async req=>statusToggle(req,'racks','Rack'));
 const assignSelect=`SELECT pa.*,p.name product_name,p.barcode,
   r.name rack_name,r.code rack_code,r.zone,r.aisle,r.shelf,
   r.location_code,r.capacity_qty,w.name warehouse_name,w.code warehouse_code,
   b.name branch_name FROM product_rack_assignments pa
  JOIN products p ON p.id=pa.product_id JOIN racks r ON r.id=pa.rack_id
  LEFT JOIN warehouses w ON w.id=pa.warehouse_id
  JOIN branches b ON b.id=pa.branch_id`;
 app.get('/product-racks',{preHandler:requirePerm('rackmanagement','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'pa.branch_id');
   const rows=await q(`${assignSelect} WHERE ${scope.sql}
    ORDER BY pa.branch_id,p.name,pa.id LIMIT 2000`,scope.params);
   for(const r of rows)r.full_location_code=rackLocation(r.warehouse_code,
    {zone:r.zone,aisle:r.aisle,code:r.rack_code,name:r.rack_name,shelf:r.shelf},
    r.bin);
   return{data:maskCost(req,rows),product_racks:rows};});
 // Put-away: qty assignment allocates branch stock into the rack's
 // warehouse (branch total unchanged). Legacy call without qty replaces
 // the product's location in the branch (single-location behaviour).
 app.post('/product-racks',
  {preHandler:requireAnyPerm([['rackmanagement','create'],['rackmanagement','edit']])},
  async(req,reply)=>{
   const productId=reqId(req.body.product_id,'Product');
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const rackId=reqId(req.body.rack_id,'Rack');
   const qty=req.body.qty===undefined?0:Number(req.body.qty);
   if(!(qty>=0)||qty>100000)throw bad('Invalid quantity');
   const bin=clean(req.body.bin,60)||'';
   const batch=clean(req.body.batch_no||req.body.batch,80)||'';
   const out=await tx(async conn=>{
    await productRow(conn,productId);
    const rack=await one(`SELECT r.*,w.code warehouse_code FROM racks r
     LEFT JOIN warehouses w ON w.id=r.warehouse_id
     WHERE r.id=? AND r.status='active' FOR UPDATE`,[rackId],conn);
    if(!rack)throw bad('Rack not found');
    if(Number(rack.branch_id)!==Number(branchId))
     throw bad('Rack does not belong to this branch');
    if(rack.capacity_qty!==null&&qty>0){
     const used=await one(`SELECT COALESCE(SUM(qty),0) s
      FROM product_rack_assignments WHERE rack_id=?
       AND NOT(product_id=? AND bin=? AND batch_no=?)`,
      [rackId,productId,bin,batch],conn);
     if(Number(used.s)+qty>Number(rack.capacity_qty)+0.0001)
      throw bad(`Rack capacity exceeded — capacity ${Number(rack.capacity_qty)}, already assigned ${Number(used.s)}`);}
    // Rack allocation is INSIDE the warehouse: assignment qty is a
    // location share of warehouse_stock. Put-away never allocates
    // branch stock and never changes either balance.
    if(qty>0){
     if(!rack.warehouse_id)
      throw bad('Select a warehouse rack for put-away quantity');
     const whQty=await warehouseQty(conn,rack.warehouse_id,productId);
     const assigned=await one(`SELECT COALESCE(SUM(qty),0) s
      FROM product_rack_assignments WHERE warehouse_id=? AND product_id=?
       AND NOT(rack_id=? AND bin=? AND batch_no=?)`,
      [rack.warehouse_id,productId,rackId,bin,batch],conn);
     if(Number(assigned.s)+qty>whQty+0.0001)
      throw bad(`Rack quantity exceeds warehouse stock — warehouse stock ${whQty}, already in racks ${Number(assigned.s)}`);
    }
    if(qty===0&&!id(req.body.assignment_id))
     await q(`DELETE FROM product_rack_assignments
      WHERE product_id=? AND branch_id=?`,[productId,branchId],conn);
    await q(`INSERT INTO product_rack_assignments
      (product_id,branch_id,warehouse_id,rack_id,bin,batch_no,qty)
      VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE
      warehouse_id=VALUES(warehouse_id),qty=VALUES(qty)`,
     [productId,branchId,rack.warehouse_id,rackId,bin,batch,qty],conn);
    // Keep legacy single-location table in sync for old clients.
    await q(`INSERT INTO product_racks(product_id,branch_id,rack_id,bin)
      VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE rack_id=VALUES(rack_id),
      bin=VALUES(bin)`,[productId,branchId,rackId,bin||null],conn);
    const row=await one(`SELECT * FROM product_rack_assignments
     WHERE product_id=? AND branch_id=? AND rack_id=? AND bin=? AND batch_no=?`,
     [productId,branchId,rackId,bin,batch],conn);
    return{...row,full_location_code:rackLocation(rack.warehouse_code,rack,bin)};});
   await audit(req,'Product Rack Assign',
    `${productId} -> rack ${rackId} qty ${qty}`,branchId);
   reply.code(201);return{ok:true,...out};});
 // Bin transfer: move an assignment to another rack/bin; total stock and
 // warehouse stock only change when the destination rack is in another
 // warehouse (same branch), branch total never changes.
 app.post('/product-racks/bin-transfer',
  {preHandler:requireAnyPerm([['rackmanagement','create'],['rackmanagement','edit']])},
  async req=>{
   const assignmentId=reqId(req.body.assignment_id,'Assignment');
   const toRackId=reqId(req.body.to_rack_id||req.body.rack_id,'Rack');
   const out=await tx(async conn=>{
    const cur=await one(`SELECT * FROM product_rack_assignments WHERE id=?
     FOR UPDATE`,[assignmentId],conn);
    if(!cur)throw notFound('Product rack assignment not found');
    resolveBranch(req,cur.branch_id);
    const rack=await one(`SELECT r.*,w.code warehouse_code FROM racks r
     LEFT JOIN warehouses w ON w.id=r.warehouse_id
     WHERE r.id=? AND r.status='active' FOR UPDATE`,[toRackId],conn);
    if(!rack)throw bad('Rack not found');
    if(Number(rack.branch_id)!==Number(cur.branch_id))
     throw bad('Rack does not belong to this branch');
    const bin=req.body.bin!==undefined?clean(req.body.bin,60)||'':cur.bin;
    const batch=req.body.batch_no!==undefined
     ?clean(req.body.batch_no,80)||'':cur.batch_no;
    if(rack.capacity_qty!==null&&Number(cur.qty)>0){
     const used=await one(`SELECT COALESCE(SUM(qty),0) s
      FROM product_rack_assignments WHERE rack_id=? AND id<>?`,
      [toRackId,assignmentId],conn);
     if(Number(used.s)+Number(cur.qty)>Number(rack.capacity_qty)+0.0001)
      throw bad('Rack capacity exceeded');}
    const clash=await one(`SELECT id FROM product_rack_assignments
     WHERE product_id=? AND branch_id=? AND rack_id=? AND bin=?
      AND batch_no=? AND id<>?`,
     [cur.product_id,cur.branch_id,toRackId,bin,batch,assignmentId],conn);
    if(clash)throw conflict('Product already assigned to that rack bin');
    if(Number(cur.warehouse_id||0)!==Number(rack.warehouse_id||0)
      &&Number(cur.qty)>0){
     // Moving the rack location to another warehouse moves that qty
     // between warehouse balances; branch stock never changes.
     if(!cur.warehouse_id||!rack.warehouse_id)
      throw bad('Rack quantity can only move between warehouse racks');
     const avail=await warehouseQty(conn,cur.warehouse_id,cur.product_id);
     if(avail<Number(cur.qty)-0.0001)
      throw bad('Warehouse stock is less than rack quantity — refresh and try again');
     await addWarehouseStock(conn,cur.warehouse_id,cur.branch_id,cur.product_id,-Number(cur.qty));
     await addWarehouseStock(conn,rack.warehouse_id,cur.branch_id,cur.product_id,Number(cur.qty));}
    await q(`UPDATE product_rack_assignments SET rack_id=?,warehouse_id=?,
     bin=?,batch_no=? WHERE id=?`,
     [toRackId,rack.warehouse_id,bin,batch,assignmentId],conn);
    await q(`INSERT INTO product_racks(product_id,branch_id,rack_id,bin)
      VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE rack_id=VALUES(rack_id),
      bin=VALUES(bin)`,
     [cur.product_id,cur.branch_id,toRackId,bin||null],conn);
    return{id:assignmentId,rack_id:toRackId,bin,batch_no:batch,
     qty:Number(cur.qty),branch_id:cur.branch_id,
     full_location_code:rackLocation(rack.warehouse_code,rack,bin)};});
   await audit(req,'Product Bin Transfer',String(assignmentId),out.branch_id);
   return{ok:true,...out};});
 app.delete('/product-racks',
  {preHandler:requireAnyPerm([['rackmanagement','edit'],['rackmanagement','delete']])},
  async req=>{
   const src={...(req.query||{}),...(req.body||{})};
   const branchId=resolveBranch(req,src.branch_id,{required:true});
   let r;
   if(id(src.assignment_id)){
    r=await q(`DELETE FROM product_rack_assignments
     WHERE id=? AND branch_id=?`,[id(src.assignment_id),branchId]);
   }else{
    const productId=reqId(src.product_id,'Product');
    r=await q(`DELETE FROM product_rack_assignments
     WHERE product_id=? AND branch_id=?`,[productId,branchId]);
    await q(`DELETE FROM product_racks WHERE product_id=? AND branch_id=?`,
     [productId,branchId]);}
   if(!r.affectedRows)throw notFound('Product rack assignment not found');
   await audit(req,'Product Rack Remove',
    String(src.assignment_id||src.product_id),branchId);
   return{ok:true};});

 app.delete('/salary-payments/:id',{preHandler:requirePerm('salary','delete')},
  async req=>{
   const spid=reqId(req.params.id,'Salary payment');const cause=deleteCause(req);
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'salary_payment_delete',null);
    if(idem.replay)return idem.replay;
    const sp=await one(`SELECT sp.*,e.name employee_name FROM salary_payments sp
      JOIN employees e ON e.id=sp.employee_id WHERE sp.id=? FOR UPDATE`,[spid],conn);
    if(!sp)throw notFound('Salary payment not found');
    resolveBranch(req,sp.branch_id);
    await assertDatesOpen(conn,{branchId:sp.branch_id,userId:req.user.id,label:'Salary payment delete'},[String(sp.payment_date).slice(0,10),today()]);
    // HRM isolation: payroll money never touches supershop expenses,
    // cash ledger, accounts, dashboard or profit. Only the HRM rows
    // below move, all in this one transaction, so the payroll item,
    // payroll totals/status and employee advance recovery stay in
    // sync with the payments that remain.
    const amountC=cents(sp.amount);
    if(amountC<=0)throw bad(
     'Salary payment amount is invalid — cannot delete safely');
    let itemOut=null;
    if(sp.payroll_item_id){
     // Lock payroll item + payroll together (join FOR UPDATE).
     const it=await one(`SELECT i.*,p.status payroll_status
      FROM payroll_items i JOIN payrolls p ON p.id=i.payroll_id
      WHERE i.id=? FOR UPDATE`,[sp.payroll_item_id],conn);
     if(it){
      if(Number(it.employee_id)!==Number(sp.employee_id)
        ||Number(it.branch_id)!==Number(sp.branch_id))
       throw bad('Salary payment does not match its payroll item — cannot delete safely');
      const paidC=cents(it.paid_amount);
      if(amountC>paidC)throw bad(
       'Salary payment amount is more than the payroll paid amount — cannot delete safely, check the payroll first');
      const newPaidC=paidC-amountC;
      const bd=typeof it.breakdown==='string'
       ?JSON.parse(it.breakdown||'{}'):(it.breakdown||{});
      // Reverse employee advance recovery exactly from the recorded
      // allocations for this payment; legacy payments (paid before
      // allocations existed) fall back to breakdown math, capped.
      const allocs=await q(`SELECT * FROM payroll_advance_allocations
       WHERE salary_payment_id=? ORDER BY id FOR UPDATE`,[spid],conn);
      let reverseC=0;
      const reverseAdvance=async(advanceId,wantC)=>{
       if(wantC<=0)return 0;
       const adv=await one(`SELECT * FROM employee_advances
        WHERE id=? FOR UPDATE`,[advanceId],conn);
       if(!adv)return 0;
       const takeC=Math.min(wantC,cents(adv.paid_amount));
       if(takeC<=0)return 0;
       const advPaidC=cents(adv.paid_amount)-takeC;
       await q(`UPDATE employee_advances SET paid_amount=?,
        status=? WHERE id=?`,
        [taka(advPaidC),
         advPaidC>=cents(adv.amount)?'closed':'active',advanceId],conn);
       return takeC;};
      if(allocs.length){
       for(const a of allocs){
        reverseC+=cents(a.amount);
        await reverseAdvance(a.employee_advance_id,cents(a.amount));}
       await q(`DELETE FROM payroll_advance_allocations
        WHERE salary_payment_id=?`,[spid],conn);
      }else{
       const installmentC=cents(bd.advance_installment||0);
       const recoveredC=bd.advance_recovered!==undefined
        ?cents(bd.advance_recovered||0)
        :Math.min(paidC,installmentC);
       // Recovery that should remain for the payments left behind:
       // min(remaining paid, installment). Reverse only the excess,
       // never more than was recovered or than this payment itself.
       let wantC=Math.max(0,Math.min(recoveredC,amountC,
        recoveredC-Math.min(newPaidC,installmentC)));
       if(wantC>0){
        const advs=await q(`SELECT id FROM employee_advances
         WHERE employee_id=? AND paid_amount>0
          AND advance_date<=? ORDER BY id DESC FOR UPDATE`,
         [it.employee_id,String(sp.payment_date).slice(0,10)],conn);
        for(const a of advs){if(wantC<=0)break;
         const doneC=await reverseAdvance(a.id,wantC);
         reverseC+=doneC;wantC-=doneC;}}
      }
      if(reverseC>0||allocs.length){
       bd.advance_recovered=taka(Math.max(0,
        cents(bd.advance_recovered||0)-reverseC));
       await q(`UPDATE payroll_items SET breakdown=? WHERE id=?`,
        [JSON.stringify(bd),it.id],conn);}
      await q(`DELETE FROM salary_payments WHERE id=?`,[spid],conn);
      // Payment method/ref/date follow the latest remaining payment,
      // or clear when none is left.
      const latest=await one(`SELECT * FROM salary_payments
       WHERE payroll_item_id=? ORDER BY payment_date DESC,id DESC LIMIT 1`,
       [it.id],conn);
      const itemStatus=newPaidC<=0?'pending'
       :newPaidC>=cents(it.net)?'paid':'partial';
      await q(`UPDATE payroll_items SET paid_amount=?,status=?,
       payment_method=?,transaction_ref=?,payment_date=?,account_id=NULL
       WHERE id=?`,
       [taka(newPaidC),itemStatus,
        latest?latest.payment_method:null,
        latest?latest.transaction_ref:null,
        latest?String(latest.payment_date).slice(0,10):null,it.id],conn);
      await payrollTotals(conn,it.payroll_id);
      // A paid payroll with an unpaid item again goes back to locked
      // so the balance can be paid again.
      let payrollStatus=it.payroll_status;
      if(payrollStatus==='paid'){
       const left=await one(`SELECT COUNT(*) c FROM payroll_items
        WHERE payroll_id=? AND status<>'paid'`,[it.payroll_id],conn);
       if(Number(left.c)){
        await q(`UPDATE payrolls SET status='locked' WHERE id=?`,
         [it.payroll_id],conn);payrollStatus='locked';}}
      itemOut={payroll_item_id:it.id,payroll_id:it.payroll_id,
       paid_amount:taka(newPaidC),status:itemStatus,
       payroll_status:payrollStatus,
       advance_recovery_reversed:taka(reverseC)};
     }else{
      // Orphan payment whose payroll item is already gone: nothing
      // left to desync, delete the HRM payment record only.
      await q(`DELETE FROM salary_payments WHERE id=?`,[spid],conn);}
    }else{
     await q(`DELETE FROM salary_payments WHERE id=?`,[spid],conn);}
    await logDeleted(conn,req,{branchId:sp.branch_id,type:'salary_payment',
     recordId:spid,recordNo:'SAL-'+spid,party:sp.employee_name,amount:sp.amount,cause,
     detail:`Salary payment ${sp.amount} to ${sp.employee_name} on ${String(sp.payment_date).slice(0,10)}`});
    const result={ok:true,id:spid,...(itemOut||{})};
    await idemComplete(conn,idem,result,spid);return result;});
   if(!out.idempotent_replay)await audit(req,'Salary Payment Delete',String(spid));return out;});

 // ---------- Cashier shifts ----------
 // Advance convert posts the FULL payment (advance + extra) to the
 // sale ledger so the account stays correct, but the advance part is
 // not cash this cashier received in this shift when the booking was
 // made on an earlier day or by another user — exclude that portion
 // from shift expected/sales (same-day, same-user advance counts).
 // The exclusion is capped at the shift sales sum so sales never go
 // below zero and expected cash is never reduced past the sale.
 const shiftWindow=`l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.created_at>=s.opened_at
    AND (s.closed_at IS NULL OR l.created_at<=s.closed_at)`;
 const shiftLedgerSum=`COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
    WHERE ${shiftWindow}
    AND l.type NOT IN ('advance_booking','advance_refund')),0)`;
 const shiftSalesSum=`COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
    WHERE ${shiftWindow}
    AND l.type IN ('sale','exchange_payment','exchange_refund','sale_return')),0)`;
 const shiftAdvanceExcluded=`LEAST(COALESCE((SELECT
    SUM(LEAST(ab.advance,l.amount)) FROM cash_ledger l
    JOIN advance_bookings ab ON ab.invoice_id=l.ref_id
    WHERE ${shiftWindow} AND l.type='sale' AND l.ref_type='invoice'
    AND (COALESCE(ab.booking_date,DATE(ab.created_at))<l.entry_date
     OR ab.created_by IS NULL OR ab.created_by<>s.user_id)),0),
   GREATEST(0,${shiftSalesSum}))`;
 const shiftSums=`(${shiftLedgerSum}-${shiftAdvanceExcluded}) ledger_total,
   GREATEST(0,${shiftSalesSum}-${shiftAdvanceExcluded}) sales_total,
   ${shiftAdvanceExcluded} prior_advance_excluded,
   COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.type='collection'
    AND l.created_at>=s.opened_at
    AND (s.closed_at IS NULL OR l.created_at<=s.closed_at)),0) collection_total,
   COALESCE((SELECT SUM(-l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.type='expense'
    AND l.created_at>=s.opened_at
    AND (s.closed_at IS NULL OR l.created_at<=s.closed_at)),0) expense_total`;
 app.get('/cashier-shifts',{preHandler:requirePerm('cashiershift','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'s.branch_id');
   const where=[scope.sql];const args=[...scope.params];
   if(['open','closed'].includes(req.query.status)){
    where.push('s.status=?');args.push(req.query.status);}
   // Staff see only their own shifts (own dashboard data scope);
   // manager/admin see every salesman in their branch.
   if(!isBossUser(req)){
    where.push('s.user_id=?');args.push(req.user.id);}
   else if(id(req.query.user_id)){where.push('s.user_id=?');args.push(id(req.query.user_id));}
   const rows=await q(`SELECT s.*,b.name branch_name,u.full_name user_name,
     a.name account_name,${shiftSums} FROM cashier_shifts s
     JOIN branches b ON b.id=s.branch_id JOIN users u ON u.id=s.user_id
     LEFT JOIN accounts a ON a.id=s.account_id
     WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 200`,args);
   for(const r of rows)r.live_expected_cash=
    taka(cents(r.opening_cash)+cents(r.ledger_total));
   return{data:rows,cashier_shifts:rows,shifts:rows};});
 app.post('/cashier-shifts',{preHandler:requirePerm('cashiershift','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const openingC=cents(req.body.opening_cash??0);
   if(openingC<0)throw bad('Opening cash cannot be negative');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'cashier_shift_open',branchId);
    if(idem.replay)return idem.replay;
    await assertDatesOpen(conn,{branchId,accountId:req.body.account_id||null,
     userId:req.user.id,dates:[today()]});
    // Lock own user row: two terminals cannot open two shifts at once.
    await one(`SELECT id FROM users WHERE id=? FOR UPDATE`,[req.user.id],conn);
    const open=await one(`SELECT id FROM cashier_shifts
     WHERE user_id=? AND branch_id=? AND status='open' FOR UPDATE`,
     [req.user.id,branchId],conn);
    if(open)throw conflict('A shift is already open for you in this branch');
    const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
    const r=await q(`INSERT INTO cashier_shifts(branch_id,user_id,account_id,
      opening_cash,status,note) VALUES(?,?,?,?,?,?)`,
     [branchId,req.user.id,accountId,taka(openingC),'open',
      clean(req.body.note,500)],conn);
    const res={ok:true,id:r.insertId,branch_id:branchId,user_id:req.user.id,
     account_id:accountId,opening_cash:taka(openingC),status:'open'};
    await idemComplete(conn,idem,res,r.insertId);return res;});
   if(!out.idempotent_replay)
    await audit(req,'Cashier Shift Open',String(out.id),branchId);
   reply.code(201);return out;});
 app.post('/cashier-shifts/:id/close',
  {preHandler:requirePerm('cashiershift','edit')},async req=>{
   const sid=reqId(req.params.id,'Cashier shift');
   if(req.body.counted_cash===undefined)throw bad('Counted cash is required');
   const countedC=cents(req.body.counted_cash);
   if(countedC<0)throw bad('Counted cash cannot be negative');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'cashier_shift_close',null);
    if(idem.replay)return idem.replay;
    const s=await one(`SELECT * FROM cashier_shifts WHERE id=? FOR UPDATE`,
     [sid],conn);
    if(!s)throw notFound('Cashier shift not found');
    resolveBranch(req,s.branch_id);
    if(!isBossUser(req)&&Number(s.user_id)!==Number(req.user.id))
     throw new HttpError(403,'FORBIDDEN','You can only close your own cashier shift');
    if(s.status!=='open')throw bad('Shift is already closed');
    await assertDatesOpen(conn,{branchId:s.branch_id,accountId:s.account_id,
     userId:req.user.id,dates:[today()]});
    const sum=await one(`SELECT COALESCE(SUM(amount),0) total,
     COALESCE(SUM(CASE WHEN type IN
      ('sale','exchange_payment','exchange_refund','sale_return')
      THEN amount END),0) sales_total,
     COALESCE((SELECT SUM(LEAST(ab.advance,l.amount)) FROM cash_ledger l
      JOIN advance_bookings ab ON ab.invoice_id=l.ref_id
      WHERE l.account_id=? AND l.branch_id=? AND l.created_by=?
       AND l.type='sale' AND l.ref_type='invoice' AND l.created_at>=?
       AND (COALESCE(ab.booking_date,DATE(ab.created_at))<l.entry_date
        OR ab.created_by IS NULL OR ab.created_by<>?)),0)
      prior_advance_excluded
     FROM cash_ledger
     WHERE account_id=? AND branch_id=? AND created_by=? AND type NOT IN ('advance_booking','advance_refund') AND created_at>=?`,
     [s.account_id,s.branch_id,s.user_id,s.opened_at,s.user_id,
      s.account_id,s.branch_id,s.user_id,s.opened_at],conn);
    // Advance cash booked earlier / by someone else is not cash this
    // cashier received in this shift (capped at shift sales, >= 0).
    const excludedC=Math.min(cents(sum.prior_advance_excluded),
     Math.max(0,cents(sum.sales_total)));
    const ledgerC=cents(sum.total)-excludedC;
    const expectedC=cents(s.opening_cash)+ledgerC;
    const diffC=countedC-expectedC;
    await q(`UPDATE cashier_shifts SET expected_cash=?,counted_cash=?,
      difference=?,status='closed',closed_at=NOW(),
      note=COALESCE(?,note) WHERE id=?`,
     [taka(expectedC),taka(countedC),taka(diffC),
      clean(req.body.note,500),sid],conn);
    const res={ok:true,id:sid,branch_id:s.branch_id,status:'closed',
     opening_cash:Number(s.opening_cash),ledger_total:taka(ledgerC),
     prior_advance_excluded:taka(excludedC),
     expected_cash:taka(expectedC),counted_cash:taka(countedC),
     difference:taka(diffC)};
    await idemComplete(conn,idem,res,sid);return res;});
   if(!out.idempotent_replay)await audit(req,'Cashier Shift Close',
    `#${sid} difference ${out.difference}`,out.branch_id);
   return out;});

 // ---------- HRM: employees / attendance / salary / payroll ----------
 const EMP_STATUSES=['active','inactive','resigned','terminated','archived'];
 const ATT_STATUSES=['present','late','half_day','absent','leave','holiday','weekly_off'];
 const PAY_TYPES=['Fixed','Daily','Hourly'];
 const SHIFT_NAMES=['Morning','Evening','Full-Day'];
 const moneyField=(b,k,cur)=>{if(b[k]===undefined)return cur[k]??0;
  const n=Number(b[k]);
  if(b[k]===null||b[k]===''||typeof b[k]==='boolean'
    ||!Number.isFinite(n)||n<0||n>1e9)
   throw bad(`${k.replace(/_/g,' ')} must be a valid amount (0 or more)`);
  return taka(cents(n));};
 const empDate=(v,label,cur)=>{if(v===undefined)
   return cur?String(cur).slice(0,10):null;
  if(v===null||v==='')return null;
  const d=validDate(v);if(!d)throw bad(`${label} must be a valid date (YYYY-MM-DD)`);
  return d;};
 const empFields=(b,cur={})=>{const f={
  name:b.name!==undefined?reqStr(b.name,'Employee name',120):cur.name,
  employee_code:b.employee_code!==undefined?clean(b.employee_code,40):(cur.employee_code??null),
  photo_url:b.photo_url!==undefined?(b.photo_url&&String(b.photo_url).length>1500000
   ?(()=>{throw bad('Photo is too large (max about 1 MB)')})():clean(b.photo_url,1500000)):(cur.photo_url??null),
  phone:b.phone!==undefined?clean(b.phone,30):(cur.phone??null),
  email:b.email!==undefined?clean(b.email,160):(cur.email??null),
  emergency_contact:b.emergency_contact!==undefined?clean(b.emergency_contact,60):(cur.emergency_contact??null),
  nid:b.nid!==undefined?clean(b.nid,40):(cur.nid??null),
  designation:b.designation!==undefined?clean(b.designation,80):(cur.designation??null),
  department:b.department!==undefined?clean(b.department,80):(cur.department??null),
  employment_type:b.employment_type!==undefined?clean(b.employment_type,30)||'Full Time':(cur.employment_type||'Full Time'),
  join_date:empDate(b.join_date,'Join date',cur.join_date),
  exit_date:empDate(b.exit_date,'Exit date',cur.exit_date),
  payment_method:b.payment_method!==undefined?clean(b.payment_method,30)||'Cash':(cur.payment_method||'Cash'),
  bank_name:b.bank_name!==undefined?clean(b.bank_name,80):(cur.bank_name??null),
  bank_account:b.bank_account!==undefined?clean(b.bank_account,60):(cur.bank_account??null),
  mobile_banking_no:b.mobile_banking_no!==undefined?clean(b.mobile_banking_no,30):(cur.mobile_banking_no??null),
  leave_balance:b.leave_balance!==undefined
   ?(()=>{const n=Number(b.leave_balance);
     if(b.leave_balance===null||b.leave_balance===''||!Number.isFinite(n)
       ||n<0||n>366)throw bad('Leave balance must be between 0 and 366 days');
     return Math.round(n*10)/10;})():(cur.leave_balance??0),
  guarantor_name:b.guarantor_name!==undefined?clean(b.guarantor_name,120):(cur.guarantor_name??null),
  guarantor_phone:b.guarantor_phone!==undefined?clean(b.guarantor_phone,30):(cur.guarantor_phone??null),
  guarantor_relation:b.guarantor_relation!==undefined?clean(b.guarantor_relation,60):(cur.guarantor_relation??null),
  guarantor_nid:b.guarantor_nid!==undefined?clean(b.guarantor_nid,40):(cur.guarantor_nid??null),
  pay_type:b.pay_type!==undefined
   ?(PAY_TYPES.includes(b.pay_type)?b.pay_type
     :(()=>{throw bad('Pay type must be Fixed, Daily or Hourly')})())
   :(cur.pay_type||'Fixed'),
  shift_name:b.shift_name!==undefined
   ?(SHIFT_NAMES.includes(b.shift_name)?b.shift_name
     :(()=>{throw bad('Shift must be Morning, Evening or Full-Day')})())
   :(cur.shift_name||'Full-Day'),
  weekly_off_day:b.weekly_off_day!==undefined&&b.weekly_off_day!==null&&b.weekly_off_day!==''
   ?(()=>{const n=Number(b.weekly_off_day);
     if(!Number.isInteger(n)||n<0||n>6)
      throw bad('Weekly off day must be a day number from 0 (Sunday) to 6 (Saturday)');
     return n;})():(b.weekly_off_day!==undefined?null:(cur.weekly_off_day??null)),
  user_id:b.user_id!==undefined&&b.user_id!==null&&b.user_id!==''
   ?(id(b.user_id)||(()=>{throw bad('Linked user is invalid')})())
   :(b.user_id!==undefined?null:(cur.user_id??null)),
  status:b.status!==undefined
   ?(EMP_STATUSES.includes(String(b.status).toLowerCase())
     ?String(b.status).toLowerCase()
     :(()=>{throw bad('Invalid employee status')})())
   :(cur.status||'active')};
  for(const k of['basic_salary','house_rent','medical_allowance','transport_allowance',
   'other_allowance','tax_deduction','pf_deduction','hourly_rate','daily_rate'])f[k]=moneyField(b,k,cur);
  if(b.salary!==undefined&&b.basic_salary===undefined)
   f.basic_salary=moneyField(b,'salary',{});
  if(f.join_date&&f.exit_date&&f.exit_date<f.join_date)
   throw bad('Exit date cannot be before join date');
  if(f.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email))
   throw bad('Employee email is not valid');
  if(['resigned','terminated'].includes(f.status)&&!f.exit_date)
   f.exit_date=today();
  f.salary=taka(cents(f.basic_salary)+cents(f.house_rent)+cents(f.medical_allowance)
   +cents(f.transport_allowance)+cents(f.other_allowance));
  return f;};
 const EMP_COLS=['name','employee_code','photo_url','phone','email','emergency_contact','nid',
  'designation','department','employment_type','salary','basic_salary','house_rent',
  'medical_allowance','transport_allowance','other_allowance','tax_deduction','pf_deduction',
  'payment_method','bank_name','bank_account','mobile_banking_no','leave_balance',
  'guarantor_name','guarantor_phone','guarantor_relation','guarantor_nid',
  'pay_type','hourly_rate','daily_rate','shift_name',
  'weekly_off_day','user_id','join_date','exit_date','status'];
 app.get('/employees',{preHandler:requirePerm('employees','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'e.branch_id');
  const rows=await q(`SELECT e.*,b.name branch_name FROM employees e
   JOIN branches b ON b.id=e.branch_id WHERE ${scope.sql}
   ORDER BY e.id DESC LIMIT 500`,scope.params);
  return{data:rows,employees:rows};});
 async function assertEmpUser(f,branchId){
  if(!f.user_id)return;
  const u=await one(`SELECT id,branch_id,role FROM users WHERE id=?`,[f.user_id]);
  if(!u)throw bad('Linked user was not found');
  if(u.branch_id&&Number(u.branch_id)!==Number(branchId)
    &&!['admin','superadmin'].includes(u.role))
   throw bad('Linked user belongs to another branch');}
 app.post('/employees',{preHandler:requirePerm('employees','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const f=empFields(req.body);await assertEmpUser(f,branchId);
   if(f.employee_code){const dup=await one(
    `SELECT id FROM employees WHERE employee_code=?`,[f.employee_code]);
    if(dup)throw conflict('Employee ID already exists');}
   const r=await q(`INSERT INTO employees(branch_id,${EMP_COLS.join(',')},created_by)
    VALUES(${['?',...EMP_COLS.map(()=>'?'),'?'].join(',')})`,
    [branchId,...EMP_COLS.map(k=>f[k]),req.user.id]);
   await audit(req,'Employee Create',f.name,branchId);
   reply.code(201);return{id:r.insertId,branch_id:branchId,...f};});
 app.put('/employees/:id',{preHandler:requirePerm('employees','edit')},async req=>{
  const eid=reqId(req.params.id,'Employee');
  const e=await one(`SELECT * FROM employees WHERE id=?`,[eid]);
  if(!e)throw notFound('Employee not found');resolveBranch(req,e.branch_id);
  const branchId=req.body.branch_id!==undefined
   ?resolveBranch(req,req.body.branch_id,{required:true}):e.branch_id;
  const f=empFields(req.body,e);await assertEmpUser(f,branchId);
  if(f.employee_code){const dup=await one(
   `SELECT id FROM employees WHERE employee_code=? AND id<>?`,[f.employee_code,eid]);
   if(dup)throw conflict('Employee ID already exists');}
  await q(`UPDATE employees SET branch_id=?,${EMP_COLS.map(k=>k+'=?').join(',')} WHERE id=?`,
   [branchId,...EMP_COLS.map(k=>f[k]),eid]);
  await audit(req,'Employee Update',f.name,branchId);return{ok:true,id:eid,...f};});
 app.delete('/employees/:id',{preHandler:requirePerm('employees','delete')},
  async req=>{const eid=reqId(req.params.id,'Employee');
   const e=await one(`SELECT * FROM employees WHERE id=?`,[eid]);
   if(!e)throw notFound('Employee not found');resolveBranch(req,e.branch_id);
   const st=statusOf(String(req.body&&req.body.status||'archived').toLowerCase(),
    ['archived','resigned','terminated','inactive'],'archived');
   await q(`UPDATE employees SET status=?,exit_date=COALESCE(exit_date,?) WHERE id=?`,[st,today(),eid]);
   await audit(req,'Employee '+st,e.name,e.branch_id);
   return{ok:true,id:eid,status:st};});
 app.patch('/employees/:id/status',
  {preHandler:requireAnyPerm([['employees','edit'],['employees','delete']])},
  async req=>{const eid=reqId(req.params.id,'Employee');
   const status=statusOf(String(req.body&&req.body.status||'').toLowerCase(),EMP_STATUSES,null);
   if(!status)throw bad('Invalid employee status');
   const e=await one(`SELECT * FROM employees WHERE id=?`,[eid]);
   if(!e)throw notFound('Employee not found');resolveBranch(req,e.branch_id);
   await q(`UPDATE employees SET status=? WHERE id=?`,[status,eid]);
   await audit(req,'Employee Status '+status,e.name,e.branch_id);
   return{ok:true,id:eid,status};});
 app.get('/employees/:id/documents',{preHandler:requirePerm('employees','view')},
  async req=>{const eid=reqId(req.params.id,'Employee');
   const e=await one(`SELECT * FROM employees WHERE id=?`,[eid]);
   if(!e)throw notFound('Employee not found');resolveBranch(req,e.branch_id);
   const rows=await q(`SELECT id,employee_id,branch_id,doc_type,file_name,mime_type,
    created_at,(data_url IS NOT NULL) has_file FROM employee_documents
    WHERE employee_id=? ORDER BY id DESC`,[eid]);
   return{data:rows};});
 app.post('/employees/:id/documents',{preHandler:requirePerm('employees','edit')},
  async(req,reply)=>{const eid=reqId(req.params.id,'Employee');
   const e=await one(`SELECT * FROM employees WHERE id=?`,[eid]);
   if(!e)throw notFound('Employee not found');resolveBranch(req,e.branch_id);
   const dataUrl=req.body.data_url?String(req.body.data_url):null;
   if(dataUrl&&dataUrl.length>2800000)throw bad('Document is too large (max about 2 MB)');
   if(dataUrl&&!/^data:(image\/(png|jpe?g|webp|gif)|application\/pdf);base64,/.test(dataUrl))
    throw bad('Only image or PDF documents are allowed');
   const r=await q(`INSERT INTO employee_documents(employee_id,branch_id,doc_type,
    file_name,mime_type,data_url,created_by) VALUES(?,?,?,?,?,?,?)`,
    [eid,e.branch_id,reqStr(req.body.doc_type||'Document','Document type',40),
     reqStr(req.body.file_name,'File name',160),clean(req.body.mime_type,80),
     dataUrl,req.user.id]);
   await audit(req,'Employee Document Add',e.name,e.branch_id);
   reply.code(201);return{id:r.insertId,employee_id:eid};});
 app.get('/employee-documents/:id/preview',
  {preHandler:requirePerm('employees','view')},async req=>{
   const did=reqId(req.params.id,'Document');
   const d=await one(`SELECT id,employee_id,branch_id,doc_type,file_name,
    mime_type,data_url,created_at FROM employee_documents WHERE id=?`,[did]);
   if(!d)throw notFound('Document not found');resolveBranch(req,d.branch_id);
   return{data:d};});
 app.put('/employee-documents/:id',{preHandler:requirePerm('employees','edit')},
  async req=>{const did=reqId(req.params.id,'Document');
   const d=await one(`SELECT * FROM employee_documents WHERE id=?`,[did]);
   if(!d)throw notFound('Document not found');resolveBranch(req,d.branch_id);
   const dataUrl=req.body.data_url?String(req.body.data_url):null;
   if(!dataUrl)throw bad('Replacement file required');
   if(dataUrl.length>2800000)throw bad('Document is too large (max about 2 MB)');
   if(!/^data:(image\/(png|jpe?g|webp|gif)|application\/pdf);base64,/.test(dataUrl))
    throw bad('Only image or PDF documents are allowed');
   await q(`UPDATE employee_documents SET file_name=?,mime_type=?,data_url=?
    WHERE id=?`,[reqStr(req.body.file_name,'File name',160),
    clean(req.body.mime_type,80),dataUrl,did]);
   const e=await one(`SELECT name FROM employees WHERE id=?`,[d.employee_id]);
   await audit(req,'Employee Document Replace',e?e.name:'',d.branch_id);
   return{ok:true,id:did};});
 app.delete('/employee-documents/:id',{preHandler:requirePerm('employees','delete')},
  async req=>{const did=reqId(req.params.id,'Document');
   const d=await one(`SELECT * FROM employee_documents WHERE id=?`,[did]);
   if(!d)throw notFound('Document not found');resolveBranch(req,d.branch_id);
   await q(`DELETE FROM employee_documents WHERE id=?`,[did]);
   const e=await one(`SELECT name FROM employees WHERE id=?`,[d.employee_id]);
   await audit(req,'Employee Document Delete',e?e.name:'',d.branch_id);
   return{ok:true,id:did};});
 // Shift settings per branch
 const shiftFor=async(branchId,conn)=>await one(
  `SELECT * FROM hrm_shift_settings WHERE branch_id=?`,[branchId],conn)
  ||{branch_id:branchId,start_time:'09:00:00',end_time:'18:00:00',grace_minutes:15,
     half_day_minutes:240,late_penalty:0,overtime_rate:0,weekend_days:'5'};
 app.get('/hrm/shift-settings',{preHandler:requirePerm('attendance','view')},
  async req=>{const branchId=resolveBranch(req,req.query.branch_id,{required:true});
   return{data:await shiftFor(branchId)};});
 app.put('/hrm/shift-settings',{preHandler:requirePerm('attendance','edit')},
  async req=>{const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   // Per-branch settings: this branch's row only, and omitted fields
   // keep THIS branch's current values (never defaults, never
   // another branch's settings).
   const cur=await shiftFor(branchId);
   const time=(v,label,fallback)=>{if(v===undefined)return fallback;
    const m=/^(\d{2}):(\d{2})(:(\d{2}))?$/.exec(String(v||''));
    if(!m||Number(m[1])>23||Number(m[2])>59||Number(m[4]||0)>59)
     throw bad(`${label} must be a valid time (HH:MM)`);
    return v;};
   const start=time(req.body.start_time,'Start time',cur.start_time);
   const end=time(req.body.end_time,'End time',cur.end_time);
   const intField=(v,label,fallback,min,max)=>{if(v===undefined)return fallback;
    const n=Number(v);
    if(!Number.isInteger(n)||n<min||n>max)
     throw bad(`${label} must be between ${min} and ${max}`);
    return n;};
   const money=(v,label,fallback)=>{if(v===undefined)return fallback;
    const n=Number(v);
    if(v===null||v===''||!Number.isFinite(n)||n<0||n>1e7)
     throw bad(`${label} must be a valid amount (0 or more)`);
    return taka(cents(n));};
   let weekend=cur.weekend_days??'5';
   if(req.body.weekend_days!==undefined){
    const raw=Array.isArray(req.body.weekend_days)
     ?req.body.weekend_days.join(','):String(req.body.weekend_days??'');
    const days=raw.split(',').map(x=>x.trim()).filter(x=>x!=='');
    if(days.some(d=>!/^[0-6]$/.test(d)))
     throw bad('Weekend days must be day numbers from 0 (Sunday) to 6 (Saturday)');
    weekend=[...new Set(days)].join(',');}
   await q(`INSERT INTO hrm_shift_settings(branch_id,start_time,end_time,grace_minutes,
    half_day_minutes,late_penalty,overtime_rate,weekend_days) VALUES(?,?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE start_time=VALUES(start_time),end_time=VALUES(end_time),
    grace_minutes=VALUES(grace_minutes),half_day_minutes=VALUES(half_day_minutes),
    late_penalty=VALUES(late_penalty),overtime_rate=VALUES(overtime_rate),
    weekend_days=VALUES(weekend_days)`,
    [branchId,start,end,
     intField(req.body.grace_minutes,'Grace minutes',cur.grace_minutes,0,720),
     intField(req.body.half_day_minutes,'Half day minutes',cur.half_day_minutes,1,1440),
     money(req.body.late_penalty,'Late penalty',cur.late_penalty),
     money(req.body.overtime_rate,'Overtime rate',cur.overtime_rate),
     weekend]);
   await audit(req,'HRM Shift Settings','Branch '+branchId,branchId);
   return{ok:true,data:await shiftFor(branchId)};});
 const mins=t=>{if(!t)return null;const p=String(t).split(':');
  return (+p[0])*60+(+p[1]||0);};
 app.get('/attendance',{preHandler:requirePerm('attendance','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'a.branch_id');
  const where=[scope.sql];const args=[...scope.params];
  const date=optDate(req.query.date||req.query.att_date);
  if(date){where.push('a.att_date=?');args.push(date);}
  else if(optDate(req.query.from)&&optDate(req.query.to)){
   where.push('a.att_date BETWEEN ? AND ?');args.push(req.query.from,req.query.to);}
  if(id(req.query.employee_id)){where.push('a.employee_id=?');
   args.push(id(req.query.employee_id));}
  const rows=await q(`SELECT a.*,e.name employee_name,e.designation,b.name branch_name
   FROM employee_attendance a JOIN employees e ON e.id=a.employee_id
   JOIN branches b ON b.id=a.branch_id
   WHERE ${where.join(' AND ')} ORDER BY a.att_date DESC,a.id DESC LIMIT 1000`,args);
  return{data:rows,attendance:rows};});
 app.get('/attendance/summary',{preHandler:requirePerm('attendance','view')},
  async req=>{resolveBranch(req,req.query.branch_id);
   const month=/^\d{4}-\d{2}$/.test(req.query.month||'')?req.query.month:today().slice(0,7);
   const scope=branchScope(req,'e.branch_id');
   const rows=await q(`SELECT e.id employee_id,e.name employee_name,e.branch_id,
    SUM(a.status IN ('present','late')) present_days,
    SUM(a.status='late') late_days,SUM(a.status='half_day') half_days,
    SUM(a.status='absent') absent_days,SUM(a.status='leave') leave_days,
    SUM(a.status='holiday') holiday_days,SUM(a.status='weekly_off') weekly_off_days,
    COALESCE(SUM(a.overtime_minutes),0)/60 overtime_hours,
    COALESCE(SUM(a.working_minutes),0)/60 working_hours
    FROM employees e LEFT JOIN employee_attendance a ON a.employee_id=e.id
     AND DATE_FORMAT(a.att_date,'%Y-%m')=?
    WHERE ${scope.sql} GROUP BY e.id,e.name,e.branch_id ORDER BY e.name`,
    [month,...scope.params]);
   return{month,data:rows.map(r=>({...r,
    present_days:Number(r.present_days||0)+Number(r.half_days||0)*0.5,
    overtime_hours:Math.round(Number(r.overtime_hours||0)*100)/100,
    working_hours:Math.round(Number(r.working_hours||0)*100)/100}))};});
 app.post('/attendance',
  {preHandler:requireAnyPerm([['attendance','create'],['attendance','edit']])},
  async(req,reply)=>{
   const records=Array.isArray(req.body.records)?req.body.records
    :Array.isArray(req.body.attendance)?req.body.attendance:[req.body];
   if(!records.length||records.length>1000)
    throw bad('Attendance records required (max 1000)');
   const seenAtt=new Set();
   for(const rec of records){
    const key=`${rec&&rec.employee_id}:${(rec&&(rec.att_date||rec.date))||today()}`;
    if(seenAtt.has(key))throw bad(
     'Duplicate attendance record for the same employee and date — keep one line');
    seenAtt.add(key);}
   const saved=await tx(async conn=>{
    const out=[];
    for(const rec of records){
     const employeeId=reqId(rec.employee_id,'Employee');
     const rawDate=rec.att_date||rec.date;
     const attDate=rawDate?validDate(rawDate):today();
     if(!attDate)throw bad('Attendance date must be a valid date (YYYY-MM-DD)');
     const emp=await one(`SELECT * FROM employees WHERE id=?`,[employeeId],conn);
     if(!emp)throw bad('Employee not found');
     assertBranchAccess(req,emp.branch_id);
     const joinD=emp.join_date?String(emp.join_date).slice(0,10):null;
     const exitD=emp.exit_date?String(emp.exit_date).slice(0,10):null;
     if(joinD&&attDate<joinD)throw bad(
      `Attendance date is before ${emp.name} joined (${joinD})`);
     if(exitD&&attDate>exitD)throw bad(
      `Attendance date is after ${emp.name} left (${exitD})`);
     const baseShift=await shiftFor(emp.branch_id,conn);
     const shiftName=rec.shift_name!==undefined
      ?(SHIFT_NAMES.includes(rec.shift_name)?rec.shift_name
        :(()=>{throw bad('Shift must be Morning, Evening or Full-Day')})())
      :(emp.shift_name||'Full-Day');
     const namedShift=await one(`SELECT * FROM hrm_shifts WHERE branch_id=? AND name=?`,
      [emp.branch_id,shiftName],conn);
     const shiftDefaults={Morning:{start_time:'08:00:00',end_time:'16:00:00'},
      Evening:{start_time:'14:00:00',end_time:'22:00:00'}};
     const shift={...baseShift,...(namedShift||shiftDefaults[shiftName]||{}),
      grace_minutes:namedShift?namedShift.grace_minutes:baseShift.grace_minutes};
     const timeField=(v,label)=>{if(v===undefined||v===null||v==='')return null;
      const m=/^(\d{2}):(\d{2})(:(\d{2}))?$/.exec(String(v));
      if(!m||Number(m[1])>23||Number(m[2])>59||Number(m[4]||0)>59)
       throw bad(`${label} must be a valid time (HH:MM)`);
      return v;};
     const checkIn=timeField(rec.check_in,'Check in');
     const checkOut=timeField(rec.check_out,'Check out');
     if(checkOut&&!checkIn)throw bad('Check in is required when check out is given');
     let status=null;
     if(rec.status!==undefined&&rec.status!==null&&rec.status!==''){
      status=String(rec.status).toLowerCase().replace('-','_')
       .replace('half day','half_day');
      if(!ATT_STATUSES.includes(status))throw bad('Invalid attendance status');}
     // Approved leave / holiday / weekend always win over absent.
     const leave=await one(`SELECT id FROM leave_requests WHERE employee_id=?
      AND status='approved' AND ? BETWEEN from_date AND to_date`,[employeeId,attDate],conn);
     const holiday=await one(`SELECT id FROM holidays WHERE holiday_date=?
      AND (branch_id IS NULL OR branch_id=?)`,[attDate,emp.branch_id],conn);
     const dow=new Date(attDate+'T00:00:00Z').getUTCDay();
     const weekend=String(shift.weekend_days||'5').split(',').map(Number).includes(dow);
     const weeklyOff=emp.weekly_off_day!==null&&emp.weekly_off_day!==undefined
      &&Number(emp.weekly_off_day)===dow;
     const offDay=!!(weeklyOff||holiday||weekend);
     if(leave)status='leave';
     else if(offDay&&(checkIn||status==='present'||status==='late'))
      status='present'; // worked on off day: present + full overtime
     else if(weeklyOff)status='weekly_off';
     else if(holiday||weekend)status='holiday';
     const workedOffDay=offDay&&status==='present'&&!!checkIn;
     if(!status){
      if(!checkIn)status='absent';
      else status=mins(checkIn)>mins(shift.start_time)+Number(shift.grace_minutes||0)
       ?'late':'present';}
     const breakOut=timeField(rec.break_out,'Break out');
     const breakIn=timeField(rec.break_in,'Break in');
     if((breakOut&&!breakIn)||(!breakOut&&breakIn))
      throw bad('Break out and break in must be given together');
     let breakMins=0;
     if(rec.break_minutes!==undefined){
      breakMins=Number(rec.break_minutes);
      if(!Number.isInteger(breakMins)||breakMins<0||breakMins>1440)
       throw bad('Break minutes must be between 0 and 1440');}
     else if(breakOut&&breakIn){
      breakMins=mins(breakIn)-mins(breakOut);
      if(breakMins<0)breakMins+=1440; // break across midnight
     }
     let work=0,ot=0;
     if(checkIn&&checkOut){
      // Overnight shift: check-out earlier than check-in is next day.
      let span=mins(checkOut)-mins(checkIn);
      if(span<0)span+=1440;
      if(breakMins>span)throw bad('Break cannot be longer than working time');
      work=span-breakMins;
      let shiftMins=mins(shift.end_time)-mins(shift.start_time);
      if(shiftMins<=0)shiftMins+=1440;
      // Work on a holiday / weekly off is overtime in full; a normal
      // day earns overtime only beyond the shift length.
      ot=workedOffDay?work:Math.max(0,work-shiftMins);
      if(status==='present'||status==='late'){
       if(work>0&&work<Number(shift.half_day_minutes||240))status='half_day';}}
     await q(`INSERT INTO employee_attendance(employee_id,branch_id,att_date,status,
      check_in,check_out,working_minutes,overtime_minutes,note,shift_name,
      break_out,break_in,break_minutes)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE branch_id=VALUES(branch_id),
      status=VALUES(status),check_in=VALUES(check_in),check_out=VALUES(check_out),
      working_minutes=VALUES(working_minutes),overtime_minutes=VALUES(overtime_minutes),
      note=VALUES(note),shift_name=VALUES(shift_name),break_out=VALUES(break_out),
      break_in=VALUES(break_in),break_minutes=VALUES(break_minutes)`,
      [employeeId,emp.branch_id,attDate,status,checkIn,checkOut,work,ot,clean(rec.note),
       shiftName,breakOut,breakIn,breakMins],conn);
     out.push({employee_id:employeeId,branch_id:emp.branch_id,att_date:attDate,
      status,check_in:checkIn,check_out:checkOut,working_minutes:work,overtime_minutes:ot,
      shift_name:shiftName,break_out:breakOut,break_in:breakIn,break_minutes:breakMins});}
    return out;});
   await audit(req,'Attendance Save',`${saved.length} record(s)`,saved[0]?.branch_id);
   reply.code(201);return{ok:true,data:saved,attendance:saved};});
 // Leave + holidays
 app.get('/leave-requests',{preHandler:requirePerm('attendance','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'l.branch_id');
  const rows=await q(`SELECT l.*,e.name employee_name,e.leave_balance
   FROM leave_requests l JOIN employees e ON e.id=l.employee_id
   WHERE ${scope.sql} ORDER BY l.id DESC LIMIT 500`,scope.params);
  return{data:rows};});
 const leaveDays=(from,to)=>{const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;return days;};
 const leaveRange=(b,cur={})=>{
  const from=b.from_date!==undefined?validDate(b.from_date)
   :String(cur.from_date||'').slice(0,10);
  const to=b.to_date!==undefined?validDate(b.to_date)
   :(b.from_date!==undefined?from:String(cur.to_date||'').slice(0,10));
  if(!from||!to||to<from)throw bad('Valid leave dates required');
  const days=leaveDays(from,to);
  if(!(days>0)||days>366)throw bad('Leave range must be 1 to 366 days');
  return{from,to,days};};
 // No overlapping leave for one employee: a pending or approved
 // request covering any of these dates blocks a new/edited one, so
 // balance and attendance can never be deducted/marked twice.
 async function assertNoLeaveOverlap(conn,employeeId,from,to,excludeId){
  const clash=await one(`SELECT id,from_date,to_date,status
   FROM leave_requests WHERE employee_id=?
    AND status IN ('pending','approved')
    AND from_date<=? AND to_date>=? ${excludeId?'AND id<>?':''}
   ORDER BY id LIMIT 1`,
   excludeId?[employeeId,to,from,excludeId]:[employeeId,to,from],conn);
  if(clash)throw conflict(
   `Leave overlaps an existing ${clash.status} leave `+
   `(${String(clash.from_date).slice(0,10)} to ${String(clash.to_date).slice(0,10)}) — `+
   'edit or cancel that leave first');}
 async function markLeaveAttendance(conn,l){
  for(let ds=String(l.from_date).slice(0,10);ds<=String(l.to_date).slice(0,10);ds=addDays(ds,1))
   await q(`INSERT INTO employee_attendance(employee_id,branch_id,att_date,status,note)
    VALUES(?,?,?,'leave','Approved leave')
    ON DUPLICATE KEY UPDATE status='leave'`,[l.employee_id,l.branch_id,ds],conn);}
 async function unmarkLeaveAttendance(conn,l){
  await q(`DELETE FROM employee_attendance WHERE employee_id=?
   AND branch_id=? AND status='leave' AND att_date BETWEEN ? AND ?`,
   [l.employee_id,l.branch_id,String(l.from_date).slice(0,10),
    String(l.to_date).slice(0,10)],conn);}
 app.post('/leave-requests',{preHandler:requirePerm('attendance','create')},
  async(req,reply)=>{const employeeId=reqId(req.body.employee_id,'Employee');
   const reason=clean(req.body.reason,500);
   if(!reason)throw bad('Leave reason is required');
   const {from,to,days}=leaveRange(req.body);
   const out=await tx(async conn=>{
    const emp=await one(`SELECT * FROM employees WHERE id=? FOR UPDATE`,
     [employeeId],conn);
    if(!emp)throw bad('Employee not found');assertBranchAccess(req,emp.branch_id);
    await assertNoLeaveOverlap(conn,employeeId,from,to,null);
    const r=await q(`INSERT INTO leave_requests(employee_id,branch_id,from_date,to_date,
     days,leave_type,reason,created_by) VALUES(?,?,?,?,?,?,?,?)`,
     [employeeId,emp.branch_id,from,to,days,
      clean(req.body.leave_type,40)||'Casual',reason,req.user.id],conn);
    return{id:r.insertId,employee_name:emp.name,branch_id:emp.branch_id};});
   await audit(req,'Leave Request',out.employee_name,out.branch_id);
   reply.code(201);
   return{id:out.id,employee_id:employeeId,from_date:from,to_date:to,
    days,reason,status:'pending'};});
 // Edit leave: pending freely; approved reworks balance + attendance
 // marks by the exact day difference in one transaction.
 app.put('/leave-requests/:id',{preHandler:requirePerm('attendance','edit')},
  async req=>{const lid=reqId(req.params.id,'Leave request');
   const out=await tx(async conn=>{
    const l=await one(`SELECT l.*,e.name employee_name,e.leave_balance
     FROM leave_requests l JOIN employees e ON e.id=l.employee_id
     WHERE l.id=? FOR UPDATE`,[lid],conn);
    if(!l)throw notFound('Leave request not found');
    resolveBranch(req,l.branch_id);
    if(l.status==='rejected')throw bad('Rejected leave cannot be edited');
    const {from,to,days}=leaveRange(req.body,l);
    const reason=req.body.reason!==undefined
     ?clean(req.body.reason,500):l.reason;
    if(!reason)throw bad('Leave reason is required');
    await assertNoLeaveOverlap(conn,l.employee_id,from,to,lid);
    if(l.status==='approved'){
     const diff=days-Number(l.days);
     if(diff>Number(l.leave_balance))throw bad(
      'Insufficient leave balance ('+l.leave_balance+' day(s) left)');
     await unmarkLeaveAttendance(conn,l);
     if(diff)await q(`UPDATE employees SET leave_balance=leave_balance-?
      WHERE id=?`,[diff,l.employee_id],conn);}
    await q(`UPDATE leave_requests SET from_date=?,to_date=?,days=?,
     leave_type=?,reason=? WHERE id=?`,
     [from,to,days,clean(req.body.leave_type,40)||l.leave_type,reason,lid],conn);
    if(l.status==='approved')
     await markLeaveAttendance(conn,{...l,from_date:from,to_date:to});
    return{...l,from_date:from,to_date:to,days,reason};});
   await audit(req,'Leave Edit',out.employee_name,out.branch_id);
   return{ok:true,id:lid,from_date:out.from_date,to_date:out.to_date,
    days:out.days,reason:out.reason,status:out.status};});
 // Cancel leave (pending or approved): approved cancellation returns
 // the balance and removes the leave attendance marks. The row is
 // removed (status enum has no 'cancelled'); audit log keeps history.
 async function cancelLeave(req,lid){
  const out=await tx(async conn=>{
   const l=await one(`SELECT l.*,e.name employee_name
    FROM leave_requests l JOIN employees e ON e.id=l.employee_id
    WHERE l.id=? FOR UPDATE`,[lid],conn);
   if(!l)throw notFound('Leave request not found');
   resolveBranch(req,l.branch_id);
   if(l.status==='approved'){
    await q(`UPDATE employees SET leave_balance=leave_balance+?
     WHERE id=?`,[l.days,l.employee_id],conn);
    await unmarkLeaveAttendance(conn,l);}
   await q(`DELETE FROM leave_requests WHERE id=?`,[lid],conn);
   return l;});
  await audit(req,'Leave Cancel',out.employee_name,out.branch_id);
  return{ok:true,id:lid,status:'cancelled'};}
 app.delete('/leave-requests/:id',
  {preHandler:requirePerm('attendance','edit')},
  async req=>cancelLeave(req,reqId(req.params.id,'Leave request')));
 app.post('/leave-requests/:id/:action',{preHandler:requirePerm('attendance','edit')},
  async req=>{const lid=reqId(req.params.id,'Leave request');
   if(req.params.action==='cancel')return cancelLeave(req,lid);
   if(!['approve','reject'].includes(req.params.action))throw bad('Invalid action');
   const out=await tx(async conn=>{
    const l=await one(`SELECT l.*,e.name employee_name,e.leave_balance
     FROM leave_requests l JOIN employees e ON e.id=l.employee_id
     WHERE l.id=? FOR UPDATE`,[lid],conn);
    if(!l)throw notFound('Leave request not found');
    resolveBranch(req,l.branch_id);
    if(l.status!=='pending')throw bad('Leave request already '+l.status);
    const st=req.params.action==='approve'?'approved':'rejected';
    if(st==='approved'){
     if(Number(l.leave_balance)<Number(l.days))
      throw bad('Insufficient leave balance ('+l.leave_balance+' day(s) left)');
     // Legacy overlapping pendings: first approval wins.
     const clash=await one(`SELECT id FROM leave_requests
      WHERE employee_id=? AND status='approved' AND id<>?
       AND from_date<=? AND to_date>=? LIMIT 1`,
      [l.employee_id,lid,String(l.to_date).slice(0,10),
       String(l.from_date).slice(0,10)],conn);
     if(clash)throw conflict(
      'Leave overlaps an already approved leave — cancel one of them first');}
    await q(`UPDATE leave_requests SET status=?,reviewed_by=? WHERE id=?`,
     [st,req.user.id,lid],conn);
    if(st==='approved'){
     await q(`UPDATE employees SET leave_balance=leave_balance-? WHERE id=?`,
      [l.days,l.employee_id],conn);
     await markLeaveAttendance(conn,l);}
    return{...l,status:st};});
   await audit(req,'Leave '+out.status,out.employee_name,out.branch_id);
   return{ok:true,id:lid,status:out.status};});
 app.get('/holidays',{preHandler:requirePerm('attendance','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const scope=entityScope(req,'h.branch_id');
  const rows=await q(`SELECT h.*,b.name branch_name FROM holidays h
   LEFT JOIN branches b ON b.id=h.branch_id WHERE ${scope.sql}
   ORDER BY h.holiday_date DESC LIMIT 500`,scope.params);
  return{data:rows};});
 app.post('/holidays',{preHandler:requirePerm('attendance','create')},
  async(req,reply)=>{const date=optDate(req.body.holiday_date||req.body.date);
   if(!date)throw bad('Holiday date required');
   const branchId=newEntityBranch(req,req.body.branch_id,'Holiday');
   if(branchId===null){ // NULL branch never hits the unique key
    const dup=await one(`SELECT id FROM holidays
     WHERE branch_id IS NULL AND holiday_date=?`,[date]);
    if(dup){await q(`UPDATE holidays SET name=? WHERE id=?`,
      [reqStr(req.body.name,'Holiday name',120),dup.id]);
     reply.code(201);return{id:dup.id,holiday_date:date};}}
   const r=await q(`INSERT INTO holidays(branch_id,holiday_date,name,created_by)
    VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name)`,
    [branchId,date,reqStr(req.body.name,'Holiday name',120),req.user.id]);
   reply.code(201);return{id:r.insertId,holiday_date:date};});
 app.delete('/holidays/:id',{preHandler:requirePerm('attendance','delete')},
  async req=>{const hid=reqId(req.params.id,'Holiday');
   const h=await one(`SELECT * FROM holidays WHERE id=?`,[hid]);
   if(!h)throw notFound('Holiday not found');
   if(h.branch_id)resolveBranch(req,h.branch_id);
   else if(!['admin','superadmin'].includes(req.user.role))
    throw bad('Only Admin can delete an all-branch holiday');
   await q(`DELETE FROM holidays WHERE id=?`,[hid]);return{ok:true,id:hid};});

 // Named shifts (Morning/Evening/Full-Day) + shift swap
 app.get('/hrm/shifts',{preHandler:requirePerm('attendance','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'branch_id');
  const rows=await q(`SELECT * FROM hrm_shifts WHERE ${scope.sql} ORDER BY branch_id,name`,scope.params);
  return{data:rows};});
 app.post('/hrm/shifts',{preHandler:requirePerm('attendance','edit')},async(req,reply)=>{
  const branchId=resolveBranch(req,req.body.branch_id,{required:true});
  const name=statusOf(req.body.name,SHIFT_NAMES,null);
  if(!name)throw bad('Shift must be Morning, Evening or Full-Day');
  const existing=await one(`SELECT * FROM hrm_shifts
   WHERE branch_id=? AND name=?`,[branchId,name]);
  const time=(v,label,fallback)=>{if(v===undefined)return fallback||null;
   const m=/^(\d{2}):(\d{2})(:(\d{2}))?$/.exec(String(v||''));
   if(!m||Number(m[1])>23||Number(m[2])>59||Number(m[4]||0)>59)
    throw bad(`${label} must be a valid time (HH:MM)`);
   return v;};
  const start=time(req.body.start_time,'Start time',existing&&existing.start_time);
  const end=time(req.body.end_time,'End time',existing&&existing.end_time);
  if(!start||!end)throw bad('Start and end time required (HH:MM)');
  let grace=existing?existing.grace_minutes:15;
  if(req.body.grace_minutes!==undefined){
   grace=Number(req.body.grace_minutes);
   if(!Number.isInteger(grace)||grace<0||grace>720)
    throw bad('Grace minutes must be between 0 and 720');}
  await q(`INSERT INTO hrm_shifts(branch_id,name,start_time,end_time,grace_minutes,created_by)
   VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE start_time=VALUES(start_time),
   end_time=VALUES(end_time),grace_minutes=VALUES(grace_minutes)`,
   [branchId,name,start,end,grace,req.user.id]);
  await audit(req,'HRM Shift Save',name,branchId);reply.code(201);
  return{ok:true,name,branch_id:branchId};});
 app.get('/shift-swaps',{preHandler:requirePerm('attendance','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'s.branch_id');
  const rows=await q(`SELECT s.*,e.name employee_name,e2.name swap_employee_name
   FROM shift_swaps s JOIN employees e ON e.id=s.employee_id
   LEFT JOIN employees e2 ON e2.id=s.swap_employee_id
   WHERE ${scope.sql} ORDER BY s.id DESC LIMIT 500`,scope.params);
  return{data:rows};});
 app.post('/shift-swaps',{preHandler:requirePerm('attendance','create')},async(req,reply)=>{
  const employeeId=reqId(req.body.employee_id,'Employee');
  const emp=await one(`SELECT * FROM employees WHERE id=?`,[employeeId]);
  if(!emp)throw bad('Employee not found');assertBranchAccess(req,emp.branch_id);
  const swapId=id(req.body.swap_employee_id)||null;
  if(swapId){const e2=await one(`SELECT * FROM employees WHERE id=?`,[swapId]);
   if(!e2||Number(e2.branch_id)!==Number(emp.branch_id))
    throw bad('Swap employee must be in the same branch');}
  const date=optDate(req.body.swap_date)||today();
  const toShift=statusOf(req.body.to_shift,SHIFT_NAMES,null);
  if(!toShift)throw bad('To shift must be Morning, Evening or Full-Day');
  const r=await q(`INSERT INTO shift_swaps(branch_id,employee_id,swap_employee_id,
   swap_date,from_shift,to_shift,reason,created_by) VALUES(?,?,?,?,?,?,?,?)`,
   [emp.branch_id,employeeId,swapId,date,emp.shift_name||'Full-Day',toShift,
    clean(req.body.reason,500),req.user.id]);
  await audit(req,'Shift Swap Request',emp.name,emp.branch_id);reply.code(201);
  return{ok:true,id:r.insertId,status:'pending'};});
 app.post('/shift-swaps/:id/:action',{preHandler:requirePerm('attendance','edit')},async req=>{
  const sid=reqId(req.params.id,'Shift swap');
  if(!['approve','reject'].includes(req.params.action))throw bad('Invalid action');
  const out=await tx(async conn=>{
   const sw=await one(`SELECT * FROM shift_swaps WHERE id=? FOR UPDATE`,[sid],conn);
   if(!sw)throw notFound('Shift swap not found');resolveBranch(req,sw.branch_id);
   if(sw.status!=='pending')throw bad('Shift swap already '+sw.status);
   const st=req.params.action==='approve'?'approved':'rejected';
   await q(`UPDATE shift_swaps SET status=?,reviewed_by=? WHERE id=?`,[st,req.user.id,sid],conn);
   if(st==='approved'){
    const emp=await one(`SELECT * FROM employees WHERE id=? FOR UPDATE`,[sw.employee_id],conn);
    if(sw.swap_employee_id){
     const e2=await one(`SELECT * FROM employees WHERE id=? FOR UPDATE`,[sw.swap_employee_id],conn);
     if(e2)await q(`UPDATE employees SET shift_name=? WHERE id=?`,[emp.shift_name||'Full-Day',e2.id],conn);}
    await q(`UPDATE employees SET shift_name=? WHERE id=?`,[sw.to_shift,sw.employee_id],conn);}
   return{...sw,status:st};});
  await audit(req,'Shift Swap '+out.status,String(sid),out.branch_id);
  return{ok:true,id:sid,status:out.status};});

 // Advances / loans
 app.get('/employee-advances',{preHandler:requirePerm('salary','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'a.branch_id');
  const rows=await q(`SELECT a.*,e.name employee_name,
   (a.amount-a.paid_amount) balance FROM employee_advances a
   JOIN employees e ON e.id=a.employee_id WHERE ${scope.sql}
   ORDER BY a.id DESC LIMIT 500`,scope.params);
  return{data:rows};});
 app.post('/employee-advances',{preHandler:requirePerm('salary','create')},
  async(req,reply)=>{const employeeId=reqId(req.body.employee_id,'Employee');
   const amountC=cents(req.body.amount);
   if(!(Number(req.body.amount)>0)||amountC<=0)throw bad('Advance amount required');
   const installmentC=cents(req.body.installment||0);
   if(installmentC<0||installmentC>amountC)
    throw bad('Monthly installment cannot be more than the advance amount');
   if(req.body.advance_date&&!validDate(req.body.advance_date))
    throw bad('Advance date must be a valid date (YYYY-MM-DD)');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'employee_advance',null);
    if(idem.replay)return idem.replay;
    const emp=await one(`SELECT * FROM employees WHERE id=? FOR UPDATE`,[employeeId],conn);
    if(!emp)throw bad('Employee not found');assertBranchAccess(req,emp.branch_id);
    if(emp.status!=='active')throw bad('Advance can only be given to an active employee');
    const date=optDate(req.body.advance_date)||today();
    await assertDatesOpen(conn,{branchId:emp.branch_id,userId:req.user.id,label:'Employee advance'},[date]);
    const cause=statusOf(req.body.cause,
     ['Advance','Loan','Cash Shortage','Staff Credit','Damage','Other'],'Advance');
    const r=await q(`INSERT INTO employee_advances(employee_id,branch_id,amount,
     installment,advance_date,cause,note,created_by) VALUES(?,?,?,?,?,?,?,?)`,
     [employeeId,emp.branch_id,taka(amountC),
      taka(installmentC),date,cause,
      clean(req.body.note,500),req.user.id],conn);
    // HRM-internal only: recovery happens through payroll deduction.
    const result={ok:true,id:r.insertId,employee_id:employeeId,amount:taka(amountC)};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Employee Advance',String(out.id));
   reply.code(201);return out;});
 // Salary payments (manual, legacy) + payroll
 app.get('/salary-payments',{preHandler:requirePerm('salary','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'sp.branch_id');
  const rows=await q(`SELECT sp.*,e.name employee_name,b.name branch_name,
    a.name account_name,u.full_name created_by_name FROM salary_payments sp
    JOIN employees e ON e.id=sp.employee_id JOIN branches b ON b.id=sp.branch_id
    LEFT JOIN accounts a ON a.id=sp.account_id
    LEFT JOIN users u ON u.id=sp.created_by
    WHERE ${scope.sql} ORDER BY sp.id DESC LIMIT 500`,scope.params);
  return{data:rows,salary_payments:rows};});
 app.post('/salary-payments',{preHandler:requirePerm('salary','create')},
  async(req,reply)=>{
   const employeeId=reqId(req.body.employee_id,'Employee');
   const amountC=cents(req.body.amount);
   if(!(Number(req.body.amount)>0)||amountC<=0)throw bad('Salary amount required');
   const monthLabel=reqStr(req.body.month_label||req.body.month,'Month',40);
   if((req.body.payment_date||req.body.date)
     &&!validDate(req.body.payment_date||req.body.date))
    throw bad('Payment date must be a valid date (YYYY-MM-DD)');
   const payDate=optDate(req.body.payment_date||req.body.date)||today();
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'salary_payment',null);
    if(idem.replay)return idem.replay;
    const emp=await one(`SELECT * FROM employees WHERE id=? FOR UPDATE`,[employeeId],conn);
    if(!emp)throw bad('Employee not found');
    assertBranchAccess(req,emp.branch_id);
    await assertDatesOpen(conn,{branchId:emp.branch_id,userId:req.user.id,label:'Salary payment'},[payDate]);
    const branchId=emp.branch_id;
    const r=await q(`INSERT INTO salary_payments(employee_id,branch_id,account_id,
      month_label,amount,payment_date,payment_method,transaction_ref,status,note,created_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
     [employeeId,branchId,null,monthLabel,taka(amountC),payDate,
      clean(req.body.payment_method,30)||emp.payment_method||'Cash',
      clean(req.body.transaction_ref,80),'paid',clean(req.body.note,500),req.user.id],conn);
    const result={ok:true,id:r.insertId,employee_id:employeeId,employee_name:emp.name,
     branch_id:branchId,account_id:null,month_label:monthLabel,
     amount:taka(amountC),payment_date:payDate};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Salary Payment',`${out.employee_name} ${monthLabel} ${out.amount}`,out.branch_id);
   reply.code(201);return out;});
 const payrollTotals=async(conn,payrollId)=>{
  const t=await one(`SELECT COALESCE(SUM(gross),0) g,COALESCE(SUM(additions),0) a,
   COALESCE(SUM(deductions),0) d,COALESCE(SUM(net),0) n,COALESCE(SUM(paid_amount),0) p
   FROM payroll_items WHERE payroll_id=?`,[payrollId],conn);
  await q(`UPDATE payrolls SET total_gross=?,total_additions=?,total_deductions=?,
   total_net=?,total_paid=? WHERE id=?`,[t.g,t.a,t.d,t.n,t.p,payrollId],conn);
  return t;};
 app.get('/payrolls',{preHandler:requirePerm('salary','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'p.branch_id');
  const rows=await q(`SELECT p.*,b.name branch_name FROM payrolls p
   JOIN branches b ON b.id=p.branch_id WHERE ${scope.sql}
   ORDER BY p.month_label DESC,p.id DESC LIMIT 200`,scope.params);
  return{data:rows};});
 app.get('/payrolls/:id',{preHandler:requirePerm('salary','view')},async req=>{
  const pid=reqId(req.params.id,'Payroll');
  const p=await one(`SELECT p.*,b.name branch_name FROM payrolls p
   JOIN branches b ON b.id=p.branch_id WHERE p.id=?`,[pid]);
  if(!p)throw notFound('Payroll not found');resolveBranch(req,p.branch_id);
  const items=await q(`SELECT i.*,e.name employee_name,e.employee_code,e.designation,
   e.department,e.payment_method emp_payment_method,e.bank_name,e.bank_account,
   e.mobile_banking_no FROM payroll_items i JOIN employees e ON e.id=i.employee_id
   WHERE i.payroll_id=? ORDER BY e.name`,[pid]);
  for(const it of items)it.adjustments=await q(
   `SELECT * FROM payroll_adjustments WHERE payroll_item_id=? ORDER BY id`,[it.id]);
  return{data:{...p,items}};});
 app.post('/payrolls/generate',{preHandler:requirePerm('salary','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const cycle=req.body.cycle!==undefined
    ?(['Monthly','Weekly','Daily'].includes(req.body.cycle)?req.body.cycle
      :(()=>{throw bad('Payroll cycle must be Monthly, Weekly or Daily')})())
    :'Monthly';
   let periodStart,periodEnd,label;
   if(cycle==='Monthly'){
    label=/^\d{4}-\d{2}$/.test(req.body.month||req.body.period||'')
     ?(req.body.month||req.body.period):today().slice(0,7);
    if(!validDate(label+'-01'))throw bad('Payroll month must be a valid month (YYYY-MM)');
    const [y,m]=label.split('-').map(Number);
    periodStart=label+'-01';
    periodEnd=label+'-'+String(new Date(Date.UTC(y,m,0)).getUTCDate()).padStart(2,'0');
   }else{
    periodStart=(req.body.period||req.body.month)
     ?validDate(req.body.period||req.body.month):today();
    if(!periodStart)throw bad('Payroll period must be a valid date (YYYY-MM-DD)');
    const d=new Date(periodStart+'T00:00:00Z');
    if(cycle==='Weekly')d.setUTCDate(d.getUTCDate()+6);
    periodEnd=d.toISOString().slice(0,10);label=periodStart;}
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'payroll_generate',branchId);
    if(idem.replay)return idem.replay;
    await assertDatesOpen(conn,{branchId,userId:req.user.id,label:'Payroll'},[periodEnd]);
    let p=await one(`SELECT * FROM payrolls WHERE branch_id=? AND cycle=? AND month_label=? FOR UPDATE`,
     [branchId,cycle,label],conn);
    if(p&&p.status!=='draft')throw bad('Payroll for '+label+' is already '+p.status);
    if(!p){const r=await q(`INSERT INTO payrolls(branch_id,month_label,cycle,period_start,period_end,created_by)
      VALUES(?,?,?,?,?,?)`,[branchId,label,cycle,periodStart,periodEnd,req.user.id],conn);
     p={id:r.insertId,branch_id:branchId,month_label:label,cycle,status:'draft'};}
    else await q(`UPDATE payrolls SET period_start=?,period_end=? WHERE id=?`,
     [periodStart,periodEnd,p.id],conn);
    // Preserve manual adjustments across regenerate (keyed by employee).
    const savedAdj=await q(`SELECT i.employee_id,a.kind,a.label,a.amount,a.created_by
     FROM payroll_adjustments a JOIN payroll_items i ON i.id=a.payroll_item_id
     WHERE i.payroll_id=? ORDER BY a.id`,[p.id],conn);
    await q(`DELETE FROM payroll_items WHERE payroll_id=?`,[p.id],conn);
    const shift=await shiftFor(branchId,conn);
    const weekend=String(shift.weekend_days||'5').split(',')
     .filter(x=>x!=='').map(Number);
    const holidayRows=await q(`SELECT holiday_date FROM holidays
     WHERE holiday_date BETWEEN ? AND ? AND (branch_id IS NULL OR branch_id=?)`,
     [periodStart,periodEnd,branchId],conn);
    const holidaySet=new Set(holidayRows.map(r=>String(r.holiday_date).slice(0,10)));
    const workingBetween=(from,to)=>{let n=0;
     for(let d=new Date(from+'T00:00:00Z');d<=new Date(to+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1))
      if(!weekend.includes(d.getUTCDay())
        &&!holidaySet.has(d.toISOString().slice(0,10)))n++;
     return n;};
    const workingDays=Math.max(1,workingBetween(periodStart,periodEnd));
    // Join/resign prorate: anyone employed during the period is in
    // the payroll (resigned mid-month still gets final salary);
    // joined after / left before the period is out.
    const emps=await q(`SELECT * FROM employees WHERE branch_id=?
     AND (status='active' OR exit_date IS NOT NULL)
     AND (join_date IS NULL OR join_date<=?)
     AND (exit_date IS NULL OR exit_date>=?)
     ORDER BY name`,[branchId,periodEnd,periodStart],conn);
    for(const e of emps){
     const joinD=e.join_date?String(e.join_date).slice(0,10):null;
     const exitD=e.exit_date?String(e.exit_date).slice(0,10):null;
     const eligStart=joinD&&joinD>periodStart?joinD:periodStart;
     const eligEnd=exitD&&exitD<periodEnd?exitD:periodEnd;
     const eligWorking=workingBetween(eligStart,eligEnd);
     const prorate=Math.min(1,eligWorking/workingDays);
     const att=await one(`SELECT SUM(status IN ('present','late')) present_days,
      SUM(status='late') late_days,SUM(status='half_day') half_days,
      SUM(status='absent') absent_days,SUM(status='leave') leave_days,
      SUM(status='weekly_off') weekly_off_days,
      COALESCE(SUM(overtime_minutes),0) ot_mins,
      COALESCE(SUM(working_minutes),0) work_mins FROM employee_attendance
      WHERE employee_id=? AND att_date BETWEEN ? AND ?`,[e.id,eligStart,eligEnd],conn);
     const presentEq=Number(att.present_days||0)+Number(att.half_days||0)*0.5;
     const structureC=cents(e.basic_salary||e.salary)+cents(e.house_rent)
      +cents(e.medical_allowance)+cents(e.transport_allowance)+cents(e.other_allowance);
     const payType=e.pay_type||'Fixed';
     let grossC=Math.round(structureC*prorate);
     if(payType==='Daily')grossC=Math.round(cents(e.daily_rate)*presentEq);
     else if(payType==='Hourly')grossC=Math.round(cents(e.hourly_rate)*Number(att.work_mins||0)/60);
     else if(cycle!=='Monthly')grossC=Math.round(structureC*
      (cycle==='Weekly'?7:1)/30*prorate);
     const perDayC=cycle==='Monthly'?Math.round(structureC/workingDays)
      :Math.round(structureC/30);
     const absentDays=Number(att.absent_days||0)+Number(att.half_days||0)*0.5;
     const absentC=(payType==='Daily'||payType==='Hourly')?0:Math.round(perDayC*absentDays);
     const lateC=cents(shift.late_penalty)*Number(att.late_days||0);
     const otHours=Math.round(Number(att.ot_mins||0)/60*100)/100;
     let shiftSpan=mins(shift.end_time)-mins(shift.start_time);
     if(shiftSpan<=0)shiftSpan+=1440;
     const otRateC=cents(shift.overtime_rate)
      ||Math.round(perDayC/Math.max(1,shiftSpan/60));
     const otC=payType==='Hourly'?0:Math.round(otRateC*otHours);
     const adv=await one(`SELECT COALESCE(SUM(LEAST(installment,amount-paid_amount)),0) due
      FROM employee_advances WHERE employee_id=? AND status='active'
       AND installment>0 AND advance_date<=?`,
      [e.id,periodEnd],conn);
     // Advance installment is monthly: prorate for weekly/daily and
     // never deduct again what an overlapping payroll already took.
     const cycleDays=cycle==='Monthly'?30:cycle==='Weekly'?7:1;
     let advC=Math.round(cents(adv.due)*cycleDays/30);
     const already=await q(`SELECT i.breakdown FROM payroll_items i
      JOIN payrolls pp ON pp.id=i.payroll_id
      WHERE i.employee_id=? AND pp.id<>? AND pp.period_start<=?
       AND pp.period_end>=?`,[e.id,p.id,periodEnd,periodStart],conn);
     let alreadyC=0;
     for(const r of already){const bd=typeof r.breakdown==='string'
       ?JSON.parse(r.breakdown||'{}'):(r.breakdown||{});
      alreadyC+=cents(bd.advance_installment||0);}
     advC=Math.max(0,advC-alreadyC);
     const advCauses=await q(`SELECT cause,
      COALESCE(SUM(LEAST(installment,amount-paid_amount)),0) due
      FROM employee_advances WHERE employee_id=? AND status='active'
       AND installment>0 AND advance_date<=?
      GROUP BY cause`,[e.id,periodEnd],conn);
     // Cause lines always sum to the installment actually deducted
     // (after cycle prorate + overlapping-payroll subtraction).
     const causeLines=[];let causeLeftC=advC;
     const causeTotalC=advCauses.reduce((a,r)=>a+cents(r.due),0);
     advCauses.forEach((r,i)=>{
      const amtC=i===advCauses.length-1?causeLeftC
       :(causeTotalC?Math.round(advC*cents(r.due)/causeTotalC):0);
      causeLeftC-=amtC;
      if(amtC>0)causeLines.push({cause:r.cause||'Advance',amount:taka(amtC)});});
     const taxC=cycle==='Monthly'?Math.round(cents(e.tax_deduction)*prorate):0;
     const pfC=cycle==='Monthly'?Math.round(cents(e.pf_deduction)*prorate):0;
     const additionsC=otC;
     const deductionsC=absentC+lateC+taxC+pfC+advC;
     const netC=Math.max(0,grossC+additionsC-deductionsC);
     const breakdown={basic:Number(e.basic_salary||e.salary),house_rent:Number(e.house_rent),
      medical:Number(e.medical_allowance),transport:Number(e.transport_allowance),
      other_allowance:Number(e.other_allowance),working_days:workingDays,
      cycle,pay_type:payType,period_start:periodStart,period_end:periodEnd,
      absent_deduction:taka(absentC),late_penalty:taka(lateC),
      overtime_pay:taka(otC),
      tax:taka(taxC),pf:taka(pfC),advance_installment:taka(advC),
      advance_causes:causeLines,eligible_from:eligStart,eligible_to:eligEnd,
      eligible_working_days:eligWorking,prorate_ratio:Math.round(prorate*10000)/10000};
     const itemR=await q(`INSERT INTO payroll_items(payroll_id,employee_id,branch_id,gross,
      additions,deductions,net,present_days,late_days,absent_days,leave_days,
      overtime_hours,breakdown) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [p.id,e.id,branchId,taka(grossC),taka(additionsC),taka(deductionsC),taka(netC),
       presentEq,Number(att.late_days||0),absentDays,Number(att.leave_days||0),
       otHours,JSON.stringify(breakdown)],conn);
     const myAdj=savedAdj.filter(a=>Number(a.employee_id)===Number(e.id));
     if(myAdj.length){
      let addC=additionsC,dedC=deductionsC;
      for(const a of myAdj){
       await q(`INSERT INTO payroll_adjustments(payroll_item_id,kind,label,amount,created_by)
        VALUES(?,?,?,?,?)`,[itemR.insertId,a.kind,a.label,a.amount,a.created_by],conn);
       if(a.kind==='addition')addC+=cents(a.amount);else dedC+=cents(a.amount);}
      await q(`UPDATE payroll_items SET additions=?,deductions=?,net=? WHERE id=?`,
       [taka(addC),taka(dedC),taka(Math.max(0,grossC+addC-dedC)),itemR.insertId],conn);}}
    const t=await payrollTotals(conn,p.id);
    const result={ok:true,id:p.id,branch_id:branchId,month_label:label,cycle,
     period_start:periodStart,period_end:periodEnd,status:'draft',
     employees:emps.length,total_net:Number(t.n)};
    await idemComplete(conn,idem,result,p.id);return result;});
   if(!out.idempotent_replay)await audit(req,'Payroll Generate',cycle+' '+label,branchId);
   reply.code(201);return out;});
 app.post('/payroll-items/:id/adjustments',{preHandler:requirePerm('salary','edit')},
  async(req,reply)=>{const iid=reqId(req.params.id,'Payroll item');
   const kind=statusOf(req.body.kind,['addition','deduction'],null);
   if(!kind)throw bad('Kind must be addition or deduction');
   const amountC=cents(req.body.amount);if(amountC<=0)throw bad('Amount required');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'payroll_adjustment',null);
    if(idem.replay)return idem.replay;
    const it=await one(`SELECT i.*,p.status payroll_status,p.period_end FROM payroll_items i
     JOIN payrolls p ON p.id=i.payroll_id WHERE i.id=? FOR UPDATE`,[iid],conn);
    if(!it)throw notFound('Payroll item not found');
    resolveBranch(req,it.branch_id);
    await assertDatesOpen(conn,{branchId:it.branch_id,userId:req.user.id,label:'Payroll adjustment'},[it.period_end]);
    if(it.payroll_status!=='draft')throw bad('Payroll is '+it.payroll_status+' — adjustments are locked');
    const r=await q(`INSERT INTO payroll_adjustments(payroll_item_id,kind,label,amount,created_by)
     VALUES(?,?,?,?,?)`,[iid,kind,reqStr(req.body.label,'Label',80),taka(amountC),req.user.id],conn);
    const addC=cents(it.additions)+(kind==='addition'?amountC:0);
    const dedC=cents(it.deductions)+(kind==='deduction'?amountC:0);
    const netC=Math.max(0,cents(it.gross)+addC-dedC);
    await q(`UPDATE payroll_items SET additions=?,deductions=?,net=? WHERE id=?`,
     [taka(addC),taka(dedC),taka(netC),iid],conn);
    await payrollTotals(conn,it.payroll_id);
    const result={ok:true,id:r.insertId,item_id:iid,net:taka(netC)};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   reply.code(201);return out;});
 app.post('/payrolls/:id/:action',{preHandler:requirePerm('salary','edit')},
  async req=>{const pid=reqId(req.params.id,'Payroll');
   const flow={approve:['draft','approved'],lock:['approved','locked']};
   if(!flow[req.params.action])throw bad('Invalid action');
   const p=await one(`SELECT * FROM payrolls WHERE id=?`,[pid]);
   if(!p)throw notFound('Payroll not found');resolveBranch(req,p.branch_id);
   if(p.status!==flow[req.params.action][0])
    throw bad('Payroll is '+p.status+', cannot '+req.params.action);
   await q(`UPDATE payrolls SET status=?,approved_by=? WHERE id=?`,
    [flow[req.params.action][1],req.user.id,pid]);
   await audit(req,'Payroll '+req.params.action,p.month_label,p.branch_id);
   return{ok:true,id:pid,status:flow[req.params.action][1]};});
 app.post('/payroll-items/:id/pay',{preHandler:requirePerm('salary','create')},
  async req=>{const iid=reqId(req.params.id,'Payroll item');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'payroll_pay',null);
    if(idem.replay)return idem.replay;
    const it=await one(`SELECT i.*,p.status payroll_status,p.month_label,
     p.period_end,
     e.name employee_name,e.payment_method emp_payment_method
     FROM payroll_items i JOIN payrolls p ON p.id=i.payroll_id
     JOIN employees e ON e.id=i.employee_id WHERE i.id=? FOR UPDATE`,[iid],conn);
    if(!it)throw notFound('Payroll item not found');
    resolveBranch(req,it.branch_id);
    if(!['approved','locked','paid'].includes(it.payroll_status))
     throw bad('Payroll must be approved before payment');
    const dueC=cents(it.net)-cents(it.paid_amount);
    if(dueC<=0)throw bad('This salary is already fully paid');
    const amountC=req.body.amount!==undefined?cents(req.body.amount):dueC;
    if(amountC<=0||amountC>dueC)throw bad('Amount must be between 0 and '+taka(dueC));
    if(req.body.payment_date&&!validDate(req.body.payment_date))
     throw bad('Payment date must be a valid date (YYYY-MM-DD)');
    const payDate=optDate(req.body.payment_date)||today();
    await assertDatesOpen(conn,{branchId:it.branch_id,userId:req.user.id,label:'Payroll payment'},[payDate]);
    const method=clean(req.body.payment_method,30)||it.emp_payment_method||'Cash';
    const ref=clean(req.body.transaction_ref,80);
    const r=await q(`INSERT INTO salary_payments(employee_id,branch_id,account_id,
     payroll_item_id,month_label,amount,payment_date,payment_method,transaction_ref,
     status,note,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
     [it.employee_id,it.branch_id,null,iid,it.month_label,taka(amountC),payDate,
      method,ref,amountC===dueC?'paid':'partial','Payroll '+it.month_label,req.user.id],conn);
    const paidC=cents(it.paid_amount)+amountC;
    const st=paidC>=cents(it.net)?'paid':'partial';
    await q(`UPDATE payroll_items SET paid_amount=?,status=?,payment_method=?,
     transaction_ref=?,payment_date=?,account_id=? WHERE id=?`,
     [taka(paidC),st,method,ref,payDate,null,iid],conn);
    // Advance installment recovery on full/partial pay (proportional cap).
    // Every taka recovered is recorded per advance in
    // payroll_advance_allocations so deleting this payment later
    // reverses exactly what this payment recovered.
    const bd=typeof it.breakdown==='string'?JSON.parse(it.breakdown||'{}'):(it.breakdown||{});
    let recoverC=Math.min(amountC,Math.max(0,
     cents(bd.advance_installment||0)-cents(bd.advance_recovered||0)));
    let recoveredC=0;
    if(recoverC>0){
     const advs=await q(`SELECT * FROM employee_advances WHERE employee_id=?
      AND status='active' AND advance_date<=?
      ORDER BY advance_date,id FOR UPDATE`,
      [it.employee_id,it.period_end?String(it.period_end).slice(0,10):today()],conn);
     for(const a of advs){if(recoverC<=0)break;
      const balC=cents(a.amount)-cents(a.paid_amount);
      const takeC=Math.min(recoverC,balC,Math.max(cents(a.installment),balC));
      if(takeC<=0)continue;
      await q(`UPDATE employee_advances SET paid_amount=paid_amount+?,
       status=IF(paid_amount+?>=amount,'closed','active') WHERE id=?`,
       [taka(takeC),taka(takeC),a.id],conn);
      await q(`INSERT INTO payroll_advance_allocations
       (salary_payment_id,payroll_item_id,employee_advance_id,amount)
       VALUES(?,?,?,?)`,[r.insertId,iid,a.id,taka(takeC)],conn);
      recoverC-=takeC;recoveredC+=takeC;}}
    if(recoveredC>0){
     bd.advance_recovered=taka(cents(bd.advance_recovered||0)+recoveredC);
     await q(`UPDATE payroll_items SET breakdown=? WHERE id=?`,
      [JSON.stringify(bd),iid],conn);}
    await payrollTotals(conn,it.payroll_id);
    const left=await one(`SELECT COUNT(*) c FROM payroll_items
     WHERE payroll_id=? AND status<>'paid'`,[it.payroll_id],conn);
    if(!Number(left.c))await q(`UPDATE payrolls SET status='paid' WHERE id=?`,
     [it.payroll_id],conn);
    const result={ok:true,id:iid,paid_amount:taka(paidC),status:st,amount:taka(amountC)};
    await idemComplete(conn,idem,result,iid);return result;});
   if(!out.idempotent_replay)await audit(req,'Payroll Pay',String(iid));
   return out;});
 app.get('/hrm/summary',{preHandler:requireAnyPerm(
  [['employees','view'],['attendance','view'],['salary','view']])},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'branch_id');
  const emp=await one(`SELECT COUNT(*) total,SUM(status='active') active
   FROM employees WHERE ${scope.sql}`,scope.params);
  const att=await one(`SELECT SUM(status IN ('present','late','half_day')) present,
   SUM(status='late') late,SUM(status='absent') absent,SUM(status='leave') on_leave
   FROM employee_attendance WHERE att_date=? AND ${scope.sql}`,[today(),...scope.params]);
  const pay=await one(`SELECT status,total_net,total_paid FROM payrolls
   WHERE month_label=? AND ${scope.sql}
   ORDER BY id DESC LIMIT 1`,[dhakaMonth(),...scope.params]);
  return{total_employees:Number(emp.total||0),active_employees:Number(emp.active||0),
   today:{present:Number(att.present||0),late:Number(att.late||0),
    absent:Number(att.absent||0),on_leave:Number(att.on_leave||0)},
   payroll:pay||null};});

 // ---------- Advance bookings ----------
 // A typed customer name is a real named customer (never walking):
 // find the saved customer or create one so booking/invoice due syncs
 // to that customer. Only blank / Walk-in names stay walking (null id).
 const isWalkingName=n=>/^(walking|walk[- ]?in)( customer)?$/i.test(
  String(n||'').trim());
 async function resolveBookingCustomer(conn,{customerId,customerName,phone,branchId}){
  if(customerId){const c=await one(
    `SELECT * FROM customers WHERE id=? AND status='active'`,[customerId],conn);
   if(!c)throw bad('Selected customer not found');
   if(c.branch_id&&Number(c.branch_id)!==Number(branchId))
    throw bad('Selected customer belongs to another branch');
   return c;}
  const name=String(customerName||'').trim();
  if(!name||isWalkingName(name))return null;
  const mobile=clean(phone,30);
  // Never match an existing customer by name/mobile: same-name
  // customers are distinct people with distinct due. A typed name
  // with no selected customer ID creates a new customer record.
  const r=await q(`INSERT INTO customers(name,mobile,branch_id)
   VALUES(?,?,?)`,[name,mobile,branchId],conn);
  return{id:r.insertId,name,mobile};}
 app.get('/advance-bookings',{preHandler:requirePerm('advancebooking','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'ab.branch_id');
   const where=[scope.sql];const args=[...scope.params];
   if(['booked','converted','cancelled'].includes(req.query.status)){
    where.push('ab.status=?');args.push(req.query.status);}
   const rows=await q(`SELECT ab.*,b.name branch_name,u.full_name created_by_name,u.username created_by_username,
     i.invoice_no FROM advance_bookings ab JOIN branches b ON b.id=ab.branch_id
     LEFT JOIN users u ON u.id=ab.created_by
     LEFT JOIN invoices i ON i.id=ab.invoice_id
     WHERE ${where.join(' AND ')} ORDER BY ab.id DESC LIMIT 200`,args);
   if(rows.length){const items=await q(`SELECT * FROM advance_booking_items
     WHERE booking_id IN (${rows.map(()=>'?').join(',')}) ORDER BY id`,
     rows.map(r=>r.id));attach(rows,items,'booking_id');}
   for(const r of rows)r.customer_code=r.customer_id
    ?'CUS-'+String(Number(r.customer_id)).padStart(6,'0'):null;
   return{data:rows,advance_bookings:rows,bookings:rows};});
 app.post('/advance-bookings',{preHandler:requirePerm('advancebooking','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const lines=mergeItems(req.body.items);
   const advanceC=cents(req.body.advance??0);
   if(advanceC<0)throw bad('Advance cannot be negative');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'advance_booking',branchId);
    if(idem.replay)return idem.replay;
    await assertDatesOpen(conn,{branchId,accountId:id(req.body.account_id),userId:req.user.id,label:'Advance booking'},[today()]);
    const typedName=clean(req.body.customer_name,120);
    if(!req.body.customer_id&&!typedName)
     throw bad('Customer name is required');
    const customer=await resolveBookingCustomer(conn,{
     customerId:req.body.customer_id,customerName:typedName,
     phone:req.body.phone,branchId});
    const customerName=customer?.name||typedName;
    let totalC=0;const named=[];
    for(const l of lines){
     const row=await one(`SELECT p.*,bs.discount branch_discount FROM products p
       LEFT JOIN branch_stock bs ON bs.product_id=p.id AND bs.branch_id=?
       WHERE p.id=? AND p.status='active'`,[branchId,l.product_id],conn);
     if(!row)throw bad('A product is not available in this branch');
     // Rate is locked to the product final price (sell - branch
     // discount); client-sent rate is ignored. Extra discount is
     // allowed but never below Purchase Price.
     const buyC=cents(row.buy_price);
     const rateC=Math.max(buyC,
      cents(row.sell_price)-cents(row.branch_discount||0));
     const discC=cents(l.discount||0);
     if(discC<0)throw bad('Discount cannot be negative');
     if(rateC-discC<buyC)throw bad(
      `Discount for ${row.name} cannot take price below Purchase Price`+
      ` — maximum discount ${taka(rateC-buyC)}`);
     const lineC=Math.round((rateC-discC)*l.qty);totalC+=lineC;
     named.push({product_id:l.product_id,product_name:row.name,
      rate:taka(rateC),discount:taka(discC),qty:l.qty,
      line_total:taka(lineC)});}
    if(totalC<=0)throw bad('Booking total required');
    if(advanceC>totalC)throw bad(
     `Advance payment is too much: entered ৳${taka(advanceC).toFixed(2)}, but booking total is ৳${taka(totalC).toFixed(2)} (extra ৳${taka(advanceC-totalC).toFixed(2)}). Advance cannot exceed booking total — correct the amount and save again.`);
    const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
    // Dhaka business date the advance cash was received: counter /
    // shift closing uses it to tell same-day advance cash (counts for
    // the salesman who took it) from prior-day advance (excluded).
    const bookingDate=today();
    const r=await q(`INSERT INTO advance_bookings(booking_no,branch_id,customer_id,
      customer_name,phone,total,advance,due,delivery_date,booking_date,status,account_id,note,
      reserve_stock,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,branchId,customer?.id||null,
      customerName,customer?.mobile||clean(req.body.phone,30),taka(totalC),
      taka(advanceC),taka(totalC-advanceC),optDate(req.body.delivery_date),
      bookingDate,
      'booked',accountId,clean(req.body.note,500),
      1,req.user.id],conn); // always reserve booked qty (incl. future arrivals)
    const bookingNo=`BKG-${1000+r.insertId}`;
    await q(`UPDATE advance_bookings SET booking_no=? WHERE id=?`,
     [bookingNo,r.insertId],conn);
    for(const l of named)await q(`INSERT INTO advance_booking_items
      (booking_id,product_id,product_name,rate,discount,qty,line_total)
      VALUES(?,?,?,?,?,?,?)`,
     [r.insertId,l.product_id,l.product_name,l.rate,l.discount,l.qty,
      l.line_total],conn);
    // Advance isolation: held pre-order cash writes NO cash-ledger row,
    // so sales/income/account/cash-flow never reflect it. It shows only
    // in Advance Booking / Pre Order Payment + dashboard Advance Payment.
    const result={ok:true,id:r.insertId,booking_no:bookingNo,branch_id:branchId,
     customer_id:customer?.id||null,
     customer_code:customer?.id?'CUS-'+String(Number(customer.id)).padStart(6,'0'):null,
     customer_name:customerName,
     total:taka(totalC),advance:taka(advanceC),due:taka(totalC-advanceC),
     booking_date:bookingDate,reserve_stock:1,
     status:'booked',account_id:accountId,items:named};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Advance Booking',out.booking_no,branchId);
   reply.code(201);return out;});
 app.post('/advance-bookings/:id/convert',
  {preHandler:requirePerm('advancebooking','edit')},async req=>{
   const bid=reqId(req.params.id,'Advance booking');
   const extraInC=cents(req.body.payment??req.body.extra_payment??
    req.body.extra??0);
   if(extraInC<0)throw bad('Payment cannot be negative');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'advance_booking_convert',null);
    if(idem.replay)return idem.replay;
    const bk=await one(`SELECT * FROM advance_bookings WHERE id=? FOR UPDATE`,
     [bid],conn);
    if(!bk)throw notFound('Advance booking not found');
    resolveBranch(req,bk.branch_id);
    await assertDatesOpen(conn,{branchId:bk.branch_id,accountId:bk.account_id,userId:req.user.id,label:'Advance booking convert'},[today()]);
    if(bk.status!=='booked')throw bad('Only booked booking can be converted');
    const items=await q(`SELECT * FROM advance_booking_items WHERE booking_id=?
     ORDER BY product_id`,[bid],conn);
    if(!items.length)throw bad('Booking has no items');
    const totalC=cents(bk.total),advanceC=cents(bk.advance);
    if(advanceC+extraInC>totalC)throw bad(
     `Payment is too much: advance ৳${taka(advanceC).toFixed(2)} + extra payment ৳${taka(extraInC).toFixed(2)} = ৳${taka(advanceC+extraInC).toFixed(2)}, but booking total is ৳${taka(totalC).toFixed(2)} (extra ৳${taka(advanceC+extraInC-totalC).toFixed(2)}). Correct the extra payment and convert again.`);
    const paymentC=advanceC+extraInC;
    const extraC=extraInC; // advance was isolated; full payment hits ledger at convert
    const dueC=totalC-paymentC;
    // Named customer (typed name, legacy booking without customer_id)
    // is not walking: link/create the customer so due stays on them.
    // Extra payment covering the due also converts with no message.
    if(!bk.customer_id&&!isWalkingName(bk.customer_name)){
     const c=await resolveBookingCustomer(conn,{customerName:bk.customer_name,
      phone:bk.phone,branchId:bk.branch_id});
     if(c){bk.customer_id=c.id;bk.customer_name=c.name;
      await q(`UPDATE advance_bookings SET customer_id=?,customer_name=?
       WHERE id=?`,[c.id,c.name,bid],conn);}}
    if(dueC>0&&!bk.customer_id)
     throw bad('Walking customer cannot keep due — take full payment');
    let costC=0;const lines=[];
    // Duplicate product rows are checked/deducted on their SUM so
    // together they can never drive branch stock negative.
    const aggItems=aggregateQty(items.map(it=>({...it})));
    for(const it of aggItems){
     const row=await one(`SELECT p.name,p.status,p.buy_price,p.sell_price,bs.qty FROM products p
       LEFT JOIN branch_stock bs ON bs.product_id=p.id AND bs.branch_id=?
       WHERE p.id=? FOR UPDATE`,[bk.branch_id,it.product_id],conn);
     if(!row||row.status!=='active')throw bad(
      `Product ${it.product_name} was deleted, so this booking cannot be converted. The booking is still open — cancel it and refund the advance, or restore/re-add the product first.`);
     // Own reserve is usable here; other bookings' reserve is not.
     const avail=Number(row.qty||0)
      -await reservedQty(conn,bk.branch_id,it.product_id,bid);
     if(avail<Number(it.qty)-0.0001)
      throw new HttpError(400,avail<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
       `Not enough stock for ${it.product_name} — available ${Math.max(0,avail)}, requested ${Number(it.qty)}`,
       {product_id:it.product_id,product_name:it.product_name,
        available:Math.max(0,avail),requested:Number(it.qty)});
     costC+=Math.round(cents(row.buy_price)*Number(it.qty));
     lines.push({...it,buy_price:Number(row.buy_price)});}
    for(const l of lines)await q(
     `UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,
     [l.qty,bk.branch_id,l.product_id],conn);
    // lines are aggregated per product; invoice items below keep the
    // original booking lines (rates/discounts may differ per line).
    const accountId=id(req.body.account_id)
     ?await resolveAccountId(conn,req.body.account_id,bk.branch_id)
     :await ledgerAccountId(conn,bk.account_id,bk.branch_id);
    const subtotalC=items.reduce((a,it)=>
     a+Math.round(cents(it.rate)*Number(it.qty)),0);
    const discountC=Math.max(0,subtotalC-totalC);
    const previousDue=bk.customer_id?await customerDue(bk.customer_id,conn):0;
    const saleDate=today();
    const r=await q(`INSERT INTO invoices(invoice_no,branch_id,customer_id,
      customer_name,customer_mobile,customer_address,created_by,account_id,
      subtotal,discount,vat,transport,total_bill,cost_total,payment,due,receive,
      change_amount,points_earned,points_used,previous_due,account,payment_method,
      customer_note,due_collection_date,sale_date,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,bk.branch_id,
      bk.customer_id||null,bk.customer_name,bk.phone||null,null,req.user.id,
      accountId,taka(subtotalC),taka(discountC),0,0,taka(totalC),
      taka(costC),taka(paymentC),
      taka(dueC),taka(extraC),0,0,0,previousDue,'cash','Advance Booking',
      `Advance booking ${bk.booking_no}`,null,saleDate,'completed'],conn);
    const invoiceNo=`INV-${1000+r.insertId}`;
    await q(`UPDATE invoices SET invoice_no=? WHERE id=?`,[invoiceNo,r.insertId],conn);
    const buyByProduct=new Map(lines.map(l=>[Number(l.product_id),l.buy_price]));
    for(const l of items)await q(`INSERT INTO invoice_items(invoice_id,product_id,
      product_name,description,rate,discount,price,buy_price,qty,line_total)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
     [r.insertId,l.product_id,l.product_name,null,l.rate,
      taka(cents(l.discount||0)),
      taka(cents(l.rate)-cents(l.discount||0)),
      buyByProduct.get(Number(l.product_id))||0,
      l.qty,l.line_total],conn);
    await ledger(conn,{accountId,branchId:bk.branch_id,type:'sale',
     amount:taka(paymentC),refType:'invoice',refId:r.insertId,date:saleDate,
     userId:req.user.id});
    await q(`UPDATE advance_bookings SET status='converted',invoice_id=?,due=?
     WHERE id=?`,[r.insertId,taka(dueC),bid],conn);
    const result={ok:true,id:bid,booking_no:bk.booking_no,status:'converted',
     invoice_id:r.insertId,invoice_no:invoiceNo,branch_id:bk.branch_id,
     customer_id:bk.customer_id||null,customer_name:bk.customer_name,
     total:taka(totalC),advance:taka(advanceC),extra_paid:taka(extraC),
     payment:taka(paymentC),due:taka(dueC)};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Advance Booking Convert',
    `${out.booking_no} -> ${out.invoice_no}`,out.branch_id);
   return out;});
 app.post('/advance-bookings/:id/cancel',
  {preHandler:requirePerm('advancebooking','edit')},async req=>{
   const bid=reqId(req.params.id,'Advance booking');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'advance_booking_cancel',null);
    if(idem.replay)return idem.replay;
    const bk=await one(`SELECT * FROM advance_bookings WHERE id=? FOR UPDATE`,
     [bid],conn);
    if(!bk)throw notFound('Advance booking not found');
    resolveBranch(req,bk.branch_id);
    await assertDatesOpen(conn,{branchId:bk.branch_id,accountId:bk.account_id,userId:req.user.id,label:'Advance booking cancel'},[today()]);
    if(bk.status!=='booked')throw bad('Only booked booking can be cancelled');
    const accountId=id(req.body.account_id)
     ?await resolveAccountId(conn,req.body.account_id,bk.branch_id)
     :await ledgerAccountId(conn,bk.account_id,bk.branch_id);
    // Advance isolation: refunding held advance is not expense/ledger.
    await q(`UPDATE advance_bookings SET status='cancelled',due=0 WHERE id=?`,
     [bid],conn);
    const result={ok:true,id:bid,booking_no:bk.booking_no,status:'cancelled',
     refund:Number(bk.advance),branch_id:bk.branch_id};
    await idemComplete(conn,idem,result,bid);return result;});
   if(!out.idempotent_replay)await audit(req,'Advance Booking Cancel',out.booking_no,out.branch_id);
   return out;});

 // ---------- Custom Barcode (label-only, no stock effect) ----------
 const cbValidate=b=>{
  const name=reqStr(b.name,'Product name',180);
  const price=cents(b.price),discount=cents(b.discount||0);
  if(!(price>=0)||price>100000000)throw bad('Price must be 0 or more');
  if(!(discount>=0))throw bad('Discount must be 0 or more');
  if(discount>price)throw bad('Discount cannot be more than price');
  return{name,price:taka(price),discount:taka(discount)};};
 app.get('/custom-barcodes',{preHandler:requirePerm('barcodecustom','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'c.branch_id');
  const rows=await q(`SELECT c.*,b.name branch_name FROM custom_barcode_products c
   JOIN branches b ON b.id=c.branch_id WHERE ${scope.sql}
   ORDER BY c.id DESC LIMIT 500`,scope.params);
  return{data:rows,custom_barcodes:rows};});
 app.post('/custom-barcodes',{preHandler:requirePerm('barcodecustom','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const v=cbValidate(req.body||{});
   const tmp='CB'+Date.now().toString(36).toUpperCase()+Math.floor(Math.random()*1e6);
   const r=await q(`INSERT INTO custom_barcode_products
    (branch_id,name,code,price,discount,created_by) VALUES(?,?,?,?,?,?)`,
    [branchId,v.name,tmp,v.price,v.discount,req.user.id]);
   const code='CB'+String(r.insertId).padStart(8,'0');
   await q(`UPDATE custom_barcode_products SET code=? WHERE id=?`,[code,r.insertId]);
   await audit(req,'Custom Barcode Create',v.name+' '+code,branchId);
   reply.code(201);return{ok:true,id:r.insertId,code};});
 app.put('/custom-barcodes/:id',{preHandler:requirePerm('barcodecustom','edit')},
  async req=>{
   const rowId=reqId(req.params.id,'Custom barcode');
   const row=await one(`SELECT * FROM custom_barcode_products WHERE id=?`,[rowId]);
   if(!row)throw notFound('Custom barcode not found');
   resolveBranch(req,row.branch_id);
   const v=cbValidate(req.body||{});
   await q(`UPDATE custom_barcode_products SET name=?,price=?,discount=? WHERE id=?`,
    [v.name,v.price,v.discount,rowId]);
   await audit(req,'Custom Barcode Edit',v.name+' '+row.code,row.branch_id);
   return{ok:true,id:rowId};});
 app.delete('/custom-barcodes/:id',{preHandler:requirePerm('barcodecustom','delete')},
  async req=>{
   const rowId=reqId(req.params.id,'Custom barcode');
   const row=await one(`SELECT * FROM custom_barcode_products WHERE id=?`,[rowId]);
   if(!row)throw notFound('Custom barcode not found');
   resolveBranch(req,row.branch_id);
   await q(`DELETE FROM custom_barcode_products WHERE id=?`,[rowId]);
   await audit(req,'Custom Barcode Delete',row.name+' '+row.code,row.branch_id);
   return{ok:true,id:rowId};});


 // ---------- Purchase Requisition (totally separate) ----------
 // A requisition is only a request/order note: it NEVER touches
 // stock, accounts, cash ledger, supplier due or dashboard. Tables
 // are created lazily (idempotent DDL) until the migration adds them.
 let reqTablesReady=null;
 function ensureReqTables(){
  if(!reqTablesReady)reqTablesReady=(async()=>{
   await pool.query(`CREATE TABLE IF NOT EXISTS purchase_requisitions(
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    requisition_no VARCHAR(30) NOT NULL UNIQUE,
    branch_id BIGINT UNSIGNED NOT NULL,
    supplier_id BIGINT UNSIGNED NULL,supplier_name VARCHAR(160) NULL,
    status ENUM('draft','pending','approved','rejected','ordered','cancelled')
     NOT NULL DEFAULT 'pending',
    required_date DATE NULL,requisition_date DATE NULL,note VARCHAR(500) NULL,
    total_estimated DECIMAL(14,2) NOT NULL DEFAULT 0,
    created_by BIGINT UNSIGNED NULL,reviewed_by BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
     ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_preq_branch_status(branch_id,status,created_at)) ENGINE=InnoDB`);
   await pool.query(`CREATE TABLE IF NOT EXISTS purchase_requisition_items(
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    requisition_id BIGINT UNSIGNED NOT NULL,
    product_id BIGINT UNSIGNED NULL,product_name VARCHAR(180) NOT NULL,
    qty DECIMAL(12,3) NOT NULL,estimated_price DECIMAL(12,2) NOT NULL DEFAULT 0,
    line_total DECIMAL(14,2) NOT NULL DEFAULT 0,note VARCHAR(255) NULL,
    INDEX idx_preqi_req(requisition_id)) ENGINE=InnoDB`);
   await pool.query(`CREATE TABLE IF NOT EXISTS purchase_requisition_history(
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    requisition_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(40) NOT NULL,from_status VARCHAR(20) NULL,
    to_status VARCHAR(20) NULL,note VARCHAR(500) NULL,
    created_by BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_preqh_req(requisition_id,created_at)) ENGINE=InnoDB`);
   await pool.query(`ALTER TABLE purchase_requisitions
    ADD COLUMN IF NOT EXISTS requisition_date DATE NULL`);
   await pool.query(`UPDATE purchase_requisitions
    SET requisition_date=DATE(created_at) WHERE requisition_date IS NULL`);
  })().catch(e=>{reqTablesReady=null;throw e;});
  return reqTablesReady;}
 async function reqHistory(conn,reqId2,action,from,to,note,userId){
  await q(`INSERT INTO purchase_requisition_history
   (requisition_id,action,from_status,to_status,note,created_by)
   VALUES(?,?,?,?,?,?)`,[reqId2,action,from||null,to||null,
   clean(note,500),userId],conn);}
 async function reqItemsValidate(conn,items,branchId){
  if(!Array.isArray(items)||!items.length)throw bad('Requisition items required');
  if(items.length>500)throw bad('Too many requisition items (max 500)');
  const merged=new Map();
  for(const it of items){
   const pid=id(it&&it.product_id);
   let name=clean(it&&it.product_name,180);
   if(pid){const prod=await one(
     `SELECT name FROM products WHERE id=? AND status='active'`,[pid],conn);
    if(!prod)throw bad('A requisition product is not available');
    name=name||prod.name;}
   if(!name)throw bad('Requisition product name is required');
   const qty=Number(it.qty);
   if(!Number.isFinite(qty)||!(qty>0)||qty>100000)
    throw bad(`Invalid quantity for ${name}`);
   const rawAmount=it.amount??it.line_total;
   const amountC=rawAmount==null?null:cents(rawAmount);
   if(amountC!=null&&amountC<0)
    throw bad(`Amount cannot be negative for ${name}`);
   const priceC=it.estimated_price??it.price??it.rate;
   const unitC=priceC==null
    ?(amountC==null?0:Math.round(amountC/qty)):cents(priceC);
   if(unitC<0)throw bad(`Estimated price cannot be negative for ${name}`);
   const lineC=amountC==null?Math.round(unitC*qty):amountC;
   const key=`${pid||name.toLowerCase()}@${unitC}@${lineC/qty}`;
   const cur=merged.get(key)||{product_id:pid,product_name:name,qty:0,
    estimated_price:taka(unitC),line_total_cents:0,
    note:clean(it.note,255)};
   cur.qty+=qty;cur.line_total_cents+=lineC;merged.set(key,cur);}
  const lines=[...merged.values()];
  for(const l of lines){l.line_total=taka(l.line_total_cents);
   delete l.line_total_cents;}
  return lines;}
 async function reqSupplier(conn,req,supplierId,branchId,supplierName){
  if(!supplierId)return{id:null,name:clean(supplierName,160)};
  const sup=await one(`SELECT id,company_name,branch_id FROM suppliers
   WHERE id=? AND status='active'`,[supplierId],conn);
  if(!sup)throw bad('Selected supplier was not found');
  if(sup.branch_id&&Number(sup.branch_id)!==Number(branchId))
   throw bad('Selected supplier belongs to another branch');
  return{id:sup.id,name:sup.company_name};}
 const reqSelect=`SELECT r.*,
   DATE_FORMAT(COALESCE(r.requisition_date,DATE(r.created_at)),'%Y-%m-%d')
    requisition_date,b.name branch_name,
   COALESCE(u.full_name,u.username) created_by_name,
   COALESCE(ru.full_name,ru.username) reviewed_by_name
  FROM purchase_requisitions r JOIN branches b ON b.id=r.branch_id
  LEFT JOIN users u ON u.id=r.created_by
  LEFT JOIN users ru ON ru.id=r.reviewed_by`;
 async function attachReq(rows,withHistory){
  if(!rows.length)return rows;
  const ids=rows.map(r=>r.id);
  const items=await q(`SELECT * FROM purchase_requisition_items
   WHERE requisition_id IN (${ids.map(()=>'?').join(',')}) ORDER BY id`,ids);
  attach(rows,items,'requisition_id');
  if(withHistory){
   const hist=await q(`SELECT h.*,COALESCE(u.full_name,u.username) created_by_name
    FROM purchase_requisition_history h
    LEFT JOIN users u ON u.id=h.created_by
    WHERE h.requisition_id IN (${ids.map(()=>'?').join(',')})
    ORDER BY h.id`,ids);
   const by={};for(const h of hist)(by[h.requisition_id]||=[]).push(h);
   for(const r of rows)r.history=by[r.id]||[];}
  return rows;}
 app.get('/purchase-requisitions',{preHandler:requireAnyPerm(
   [['purchaserequisition','view'],['purchase','view']])},async req=>{
  await ensureReqTables();
  resolveBranch(req,req.query.branch_id);
  const scope=branchScope(req,'r.branch_id');
  const where=[scope.sql];const args=[...scope.params];
  if(['draft','pending','approved','rejected','ordered','cancelled']
    .includes(req.query.status)){
   where.push('r.status=?');args.push(req.query.status);}
  if(req.query.search){
   where.push('(r.requisition_no LIKE ? OR r.supplier_name LIKE ?)');
   const l='%'+String(req.query.search).replace(/[%_\\]/g,'\\$&')+'%';
   args.push(l,l);}
  const rows=await q(`${reqSelect} WHERE ${where.join(' AND ')}
   ORDER BY r.id DESC LIMIT 200`,args);
  await attachReq(rows,false);
  return{data:rows,purchase_requisitions:rows,requisitions:rows};});
 app.get('/purchase-requisitions/:id',{preHandler:requireAnyPerm(
   [['purchaserequisition','view'],['purchaserequisition','print'],
    ['purchase','view']])},async req=>{
  await ensureReqTables();
  const rid=reqId(req.params.id,'Purchase requisition');
  const row=await one(`${reqSelect} WHERE r.id=?`,[rid]);
  if(!row)throw notFound('Purchase requisition not found');
  resolveBranch(req,row.branch_id);
  await attachReq([row],true);
  return{data:row,purchase_requisition:row};});
 app.post('/purchase-requisitions',
  {preHandler:requirePerm('purchaserequisition','create')},
  async(req,reply)=>{
   await ensureReqTables();
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const status=statusOf(req.body.status,['draft','pending'],'pending');
   const requiredDate=req.body.required_date
    ?validDate(req.body.required_date):null;
   if(req.body.required_date&&!requiredDate)
    throw bad('Required date must be a valid date (YYYY-MM-DD)');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'purchase_requisition',branchId);
    if(idem.replay)return idem.replay;
    const supplier=await reqSupplier(conn,req,id(req.body.supplier_id),
     branchId,req.body.supplier_name);
    const lines=await reqItemsValidate(conn,req.body.items,branchId);
    const totalC=lines.reduce((a,l)=>a+cents(l.line_total),0);
    const requisitionDate=today();
    const r=await q(`INSERT INTO purchase_requisitions(requisition_no,
      branch_id,supplier_id,supplier_name,status,required_date,
      requisition_date,note,total_estimated,created_by)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,branchId,supplier.id,
      supplier.name,status,requiredDate,requisitionDate,
      clean(req.body.note,500),taka(totalC),req.user.id],conn);
    const no=`REQ-${1000+r.insertId}`;
    await q(`UPDATE purchase_requisitions SET requisition_no=? WHERE id=?`,
     [no,r.insertId],conn);
    for(const l of lines)await q(`INSERT INTO purchase_requisition_items
      (requisition_id,product_id,product_name,qty,estimated_price,line_total,note)
      VALUES(?,?,?,?,?,?,?)`,[r.insertId,l.product_id,l.product_name,l.qty,
      l.estimated_price,l.line_total,l.note],conn);
    await reqHistory(conn,r.insertId,'create',null,status,
     req.body.note,req.user.id);
    const result={ok:true,id:r.insertId,requisition_no:no,branch_id:branchId,
     supplier_id:supplier.id,supplier_name:supplier.name,status,
     required_date:requiredDate,requisition_date:requisitionDate,
     date:requisitionDate,total_estimated:taka(totalC),items:lines};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Purchase Requisition Create',
    out.requisition_no,branchId);
   reply.code(201);return out;});
 app.put('/purchase-requisitions/:id',
  {preHandler:requirePerm('purchaserequisition','edit')},async req=>{
   await ensureReqTables();
   const rid=reqId(req.params.id,'Purchase requisition');
   const out=await tx(async conn=>{
    const cur=await one(`SELECT * FROM purchase_requisitions WHERE id=? FOR UPDATE`,
     [rid],conn);
    if(!cur)throw notFound('Purchase requisition not found');
    resolveBranch(req,cur.branch_id);
    if(!['draft','pending'].includes(cur.status))
     throw bad(`Requisition is ${cur.status} — it can no longer be edited`);
    const branchId=req.body.branch_id!==undefined
     ?resolveBranch(req,req.body.branch_id,{required:true}):cur.branch_id;
    const supplier=req.body.supplier_id!==undefined
      ||req.body.supplier_name!==undefined
     ?await reqSupplier(conn,req,id(req.body.supplier_id),branchId,
       req.body.supplier_name)
     :{id:cur.supplier_id,name:cur.supplier_name};
    const requiredDate=req.body.required_date!==undefined
     ?(req.body.required_date?validDate(req.body.required_date):null)
     :(cur.required_date?String(cur.required_date).slice(0,10):null);
    if(req.body.required_date&&!requiredDate)
     throw bad('Required date must be a valid date (YYYY-MM-DD)');
    let lines=null,totalC=cents(cur.total_estimated);
    if(req.body.items!==undefined){
     lines=await reqItemsValidate(conn,req.body.items,branchId);
     totalC=lines.reduce((a,l)=>a+cents(l.line_total),0);
     await q(`DELETE FROM purchase_requisition_items WHERE requisition_id=?`,
      [rid],conn);
     for(const l of lines)await q(`INSERT INTO purchase_requisition_items
       (requisition_id,product_id,product_name,qty,estimated_price,line_total,note)
       VALUES(?,?,?,?,?,?,?)`,[rid,l.product_id,l.product_name,l.qty,
       l.estimated_price,l.line_total,l.note],conn);}
    await q(`UPDATE purchase_requisitions SET branch_id=?,supplier_id=?,
      supplier_name=?,required_date=?,note=?,total_estimated=? WHERE id=?`,
     [branchId,supplier.id,supplier.name,requiredDate,
      req.body.note!==undefined?clean(req.body.note,500):cur.note,
      taka(totalC),rid],conn);
    await reqHistory(conn,rid,'edit',cur.status,cur.status,
     req.body.note,req.user.id);
    return{id:rid,requisition_no:cur.requisition_no,branch_id:branchId,
     status:cur.status,total_estimated:taka(totalC),items:lines};});
   await audit(req,'Purchase Requisition Edit',out.requisition_no,out.branch_id);
   return{ok:true,...out};});
 app.post('/purchase-requisitions/:id/:action',
  {preHandler:requirePerm('purchaserequisition','edit')},async req=>{
   await ensureReqTables();
   const rid=reqId(req.params.id,'Purchase requisition');
   const flow={submit:['draft','pending'],approve:['pending','approved'],
    reject:['pending','rejected'],order:['approved','ordered'],
    cancel:[['draft','pending','approved'],'cancelled']};
   const rule=flow[req.params.action];
   if(!rule)throw bad('Invalid action');
   const out=await tx(async conn=>{
    const cur=await one(`SELECT * FROM purchase_requisitions WHERE id=? FOR UPDATE`,
     [rid],conn);
    if(!cur)throw notFound('Purchase requisition not found');
    resolveBranch(req,cur.branch_id);
    const fromOk=Array.isArray(rule[0])?rule[0].includes(cur.status)
     :cur.status===rule[0];
    if(!fromOk)throw bad(
     `Requisition is ${cur.status} — cannot ${req.params.action} it now`);
    await q(`UPDATE purchase_requisitions SET status=?,reviewed_by=? WHERE id=?`,
     [rule[1],req.user.id,rid],conn);
    await reqHistory(conn,rid,req.params.action,cur.status,rule[1],
     req.body&&req.body.note,req.user.id);
    return{id:rid,requisition_no:cur.requisition_no,branch_id:cur.branch_id,
     status:rule[1]};});
   await audit(req,'Purchase Requisition '+req.params.action,
    out.requisition_no,out.branch_id);
   return{ok:true,...out};});
 app.delete('/purchase-requisitions/:id',
  {preHandler:requirePerm('purchaserequisition','delete')},async req=>{
   await ensureReqTables();
   const rid=reqId(req.params.id,'Purchase requisition');
   const out=await tx(async conn=>{
    const cur=await one(`SELECT * FROM purchase_requisitions WHERE id=? FOR UPDATE`,
     [rid],conn);
    if(!cur)throw notFound('Purchase requisition not found');
    resolveBranch(req,cur.branch_id);
    if(cur.status!=='draft')throw bad(
     'Only a draft requisition can be deleted — cancel it instead to keep history');
    await q(`DELETE FROM purchase_requisition_items WHERE requisition_id=?`,
     [rid],conn);
    await q(`DELETE FROM purchase_requisition_history WHERE requisition_id=?`,
     [rid],conn);
    await q(`DELETE FROM purchase_requisitions WHERE id=?`,[rid],conn);
    return cur;});
   await audit(req,'Purchase Requisition Delete',out.requisition_no,out.branch_id);
   return{ok:true,id:rid};});


 // ---------- Quotation Bill (More Features, totally separate) ----------
 // A quotation is only a price estimate: it NEVER touches stock,
 // accounts, cash ledger, customer due or dashboard. Money/stock move
 // only when the quotation is selected into POS and a normal sale is
 // saved there. Tables are created lazily (idempotent DDL) and by
 // migration 2026-12-26-quotation-bill.sql.
 let qtTablesReady=null;
 function ensureQtTables(){
  if(!qtTablesReady)qtTablesReady=(async()=>{
   await pool.query(`CREATE TABLE IF NOT EXISTS quotations(
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    quotation_no VARCHAR(30) NOT NULL UNIQUE,
    branch_id BIGINT UNSIGNED NOT NULL,
    customer_id BIGINT UNSIGNED NULL,customer_name VARCHAR(160) NULL,
    phone VARCHAR(40) NULL,note VARCHAR(500) NULL,
    status ENUM('open','selected','cancelled') NOT NULL DEFAULT 'open',
    subtotal DECIMAL(14,2) NOT NULL DEFAULT 0,
    discount_total DECIMAL(14,2) NOT NULL DEFAULT 0,
    total DECIMAL(14,2) NOT NULL DEFAULT 0,
    created_by BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
     ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_qt_branch_status(branch_id,status,created_at)) ENGINE=InnoDB`);
   await pool.query(`CREATE TABLE IF NOT EXISTS quotation_items(
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    quotation_id BIGINT UNSIGNED NOT NULL,
    product_id BIGINT UNSIGNED NULL,
    custom_barcode_id BIGINT UNSIGNED NULL,
    product_name VARCHAR(180) NOT NULL,code VARCHAR(80) NULL,
    qty DECIMAL(12,3) NOT NULL,rate DECIMAL(12,2) NOT NULL DEFAULT 0,
    discount DECIMAL(12,2) NOT NULL DEFAULT 0,
    line_total DECIMAL(14,2) NOT NULL DEFAULT 0,
    INDEX idx_qti_qt(quotation_id)) ENGINE=InnoDB`);
  })().catch(e=>{qtTablesReady=null;throw e;});
  return qtTablesReady;}
 const qtSelect=`SELECT qt.*,b.name branch_name,
   COALESCE(u.full_name,u.username) created_by_name,u.username created_by_username
  FROM quotations qt JOIN branches b ON b.id=qt.branch_id
  LEFT JOIN users u ON u.id=qt.created_by`;
 async function attachQt(rows){
  if(!rows.length)return rows;
  const ids=rows.map(r=>r.id);
  const items=await q(`SELECT * FROM quotation_items
   WHERE quotation_id IN (${ids.map(()=>'?').join(',')}) ORDER BY id`,ids);
  attach(rows,items,'quotation_id');return rows;}
 app.get('/quotations',{preHandler:requirePerm('quotationbill','view')},
  async req=>{
   await ensureQtTables();
   resolveBranch(req,req.query.branch_id);
   const scope=branchScope(req,'qt.branch_id');
   const where=[scope.sql];const args=[...scope.params];
   if(req.query.search){
    where.push('(qt.quotation_no LIKE ? OR qt.customer_name LIKE ? OR qt.phone LIKE ?)');
    const l='%'+String(req.query.search).replace(/[%_\\]/g,'\\$&')+'%';
    args.push(l,l,l);}
   const rows=await q(`${qtSelect} WHERE ${where.join(' AND ')}
    ORDER BY qt.id DESC LIMIT 200`,args);
   await attachQt(rows);
   return{data:rows,quotations:rows};});
 app.post('/quotations',{preHandler:requirePerm('quotationbill','create')},
  async(req,reply)=>{
   await ensureQtTables();
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   if(!Array.isArray(req.body.items)||!req.body.items.length)
    throw bad('Quotation items required');
   if(req.body.items.length>500)throw bad('Too many quotation items (max 500)');
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'quotation',branchId);
    if(idem.replay)return idem.replay;
    let customerId=null,customerName=clean(req.body.customer_name,160),
     phone=clean(req.body.phone,40);
    if(id(req.body.customer_id)){
     const c=await one(`SELECT id,name,mobile,branch_id FROM customers
      WHERE id=? AND status='active'`,[id(req.body.customer_id)],conn);
     if(!c)throw bad('Selected customer was not found');
     if(c.branch_id&&Number(c.branch_id)!==Number(branchId))
      throw bad('Selected customer belongs to another branch');
     customerId=c.id;customerName=c.name;phone=phone||c.mobile||null;}
    const merged=new Map();
    for(const it of req.body.items){
     const qty=Number(it&&it.qty);
     if(!Number.isFinite(qty)||!(qty>0)||qty>100000)
      throw bad('Invalid quantity in quotation');
     const discC=cents(it.discount||0);
     if(discC<0)throw bad('Discount cannot be negative');
     let line;
     if(id(it.custom_barcode_id)){
      const cb=await one(`SELECT * FROM custom_barcode_products
       WHERE id=? AND branch_id=?`,[id(it.custom_barcode_id),branchId],conn);
      if(!cb)throw bad('A custom barcode product is not available in this branch');
      const rateC=cents(cb.price);
      if(discC>rateC)throw bad(
       `Discount for ${cb.name} cannot exceed its price`);
      line={product_id:null,custom_barcode_id:cb.id,
       product_name:cb.name,code:cb.code,qty,rate:taka(rateC),
       discount:taka(discC)};}
     else{
      const pid=id(it.product_id);
      if(!pid)throw bad('Quotation product is required');
      const prod=await one(`SELECT * FROM products
       WHERE id=? AND status='active'`,[pid],conn);
      if(!prod)throw bad('A quotation product is not available');
      // Rate is the product sell price; client-sent rate is ignored.
      // Discount never takes the price below Purchase Price.
      const rateC=cents(prod.sell_price),buyC=cents(prod.buy_price);
      const maxDiscC=Math.max(0,rateC-buyC);
      if(discC>maxDiscC)throw bad(
       `Discount for ${prod.name} cannot take price below Purchase Price`+
       ` — maximum discount ${taka(maxDiscC)}`);
      line={product_id:pid,custom_barcode_id:null,
       product_name:prod.name,code:prod.barcode||null,qty,
       rate:taka(rateC),discount:taka(discC)};}
     const key=`${line.product_id||'cb'+line.custom_barcode_id}@${cents(line.discount)}`;
     const cur=merged.get(key);
     if(cur)cur.qty+=qty;else merged.set(key,line);}
    const lines=[...merged.values()];
    let subC=0,discTotC=0,totalC=0;
    for(const l of lines){
     const rateC=cents(l.rate),discC=cents(l.discount);
     l.line_total=taka(Math.round((rateC-discC)*l.qty));
     subC+=Math.round(rateC*l.qty);
     discTotC+=Math.round(discC*l.qty);
     totalC+=cents(l.line_total);}
    const r=await q(`INSERT INTO quotations(quotation_no,branch_id,
      customer_id,customer_name,phone,note,status,subtotal,
      discount_total,total,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,branchId,customerId,
      customerName||null,phone||null,clean(req.body.note,500),'open',
      taka(subC),taka(discTotC),taka(totalC),req.user.id],conn);
    const no=`QT-${1000+r.insertId}`;
    await q(`UPDATE quotations SET quotation_no=? WHERE id=?`,[no,r.insertId],conn);
    for(const l of lines)await q(`INSERT INTO quotation_items
      (quotation_id,product_id,custom_barcode_id,product_name,code,qty,
       rate,discount,line_total) VALUES(?,?,?,?,?,?,?,?,?)`,
     [r.insertId,l.product_id,l.custom_barcode_id,l.product_name,l.code,
      l.qty,l.rate,l.discount,l.line_total],conn);
    const result={ok:true,id:r.insertId,quotation_no:no,branch_id:branchId,
     customer_id:customerId,customer_name:customerName,phone,
     status:'open',subtotal:taka(subC),discount_total:taka(discTotC),
     total:taka(totalC),items:lines};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Quotation Create',
    out.quotation_no,branchId);
   reply.code(201);return out;});
 app.post('/quotations/:id/select-pos',
  {preHandler:requirePerm('quotationbill','edit')},async req=>{
   await ensureQtTables();
   const qid=reqId(req.params.id,'Quotation');
   const row=await one(`SELECT * FROM quotations WHERE id=?`,[qid]);
   if(!row)throw notFound('Quotation not found');
   resolveBranch(req,row.branch_id);
   await q(`UPDATE quotations SET status='selected' WHERE id=?`,[qid]);
   await audit(req,'Quotation Select to POS',row.quotation_no,row.branch_id);
   return{ok:true,id:qid,quotation_no:row.quotation_no,status:'selected'};});
 app.delete('/quotations/:id',
  {preHandler:requirePerm('quotationbill','delete')},async req=>{
   await ensureQtTables();
   const qid=reqId(req.params.id,'Quotation');
   const out=await tx(async conn=>{
    const cur=await one(`SELECT * FROM quotations WHERE id=? FOR UPDATE`,
     [qid],conn);
    if(!cur)throw notFound('Quotation not found');
    resolveBranch(req,cur.branch_id);
    await q(`DELETE FROM quotation_items WHERE quotation_id=?`,[qid],conn);
    await q(`DELETE FROM quotations WHERE id=?`,[qid],conn);
    return cur;});
   await audit(req,'Quotation Delete',out.quotation_no,out.branch_id);
   return{ok:true,id:qid};});

 // ---------- Purchase Return list / print data ----------
 // Returns are recorded on the purchase itself (returned_amount,
 // return_date, per-item returned_qty) plus refund ledger rows; this
 // is the read-only list/print/history view over that data.
 const prSelect=`SELECT p.id,p.purchase_no,p.branch_id,b.name branch_name,
   p.supplier_id,p.supplier_name,p.purchase_date,p.return_date,
   p.returned_amount,p.total_amount,p.payment,p.due,p.status,
   p.challan_no,p.supplier_note
  FROM purchases p JOIN branches b ON b.id=p.branch_id`;
 async function attachPurchaseReturns(rows){
  if(!rows.length)return rows;
  const ids=rows.map(r=>r.id);
  const items=await q(`SELECT id,purchase_id,product_id,product_name,
    buy_price,sell_price,qty,returned_qty,discount,line_total
   FROM purchase_items WHERE purchase_id IN (${ids.map(()=>'?').join(',')})
    AND returned_qty>0 ORDER BY id`,ids);
  attach(rows,items,'purchase_id');
  const refunds=await q(`SELECT id,ref_id purchase_id,amount,entry_date,
    account_id,created_by FROM cash_ledger
   WHERE ref_type='purchase' AND type='purchase_return'
    AND ref_id IN (${ids.map(()=>'?').join(',')}) ORDER BY id`,ids);
  const by={};for(const f of refunds)(by[f.purchase_id]||=[]).push(f);
  for(const r of rows){r.refunds=by[r.id]||[];
   r.refund_total=taka(r.refunds.reduce((a,f)=>a+cents(f.amount),0));}
  return rows;}
 app.get('/purchase-returns',{preHandler:requireAnyPerm(
   [['purchasereturnlist','view'],['purchasereturnlist','print'],
    ['purchaseinvoicelist','view']])},async req=>{
  resolveBranch(req,req.query.branch_id);
  const scope=branchScope(req,'p.branch_id');
  const where=[scope.sql,`(p.returned_amount>0 OR p.status='returned')`];
  const args=[...scope.params];
  if(req.query.search){
   where.push('(p.purchase_no LIKE ? OR p.supplier_name LIKE ?)');
   const l='%'+String(req.query.search).replace(/[%_\\]/g,'\\$&')+'%';
   args.push(l,l);}
  const from=optDate(req.query.from),to=optDate(req.query.to);
  if(req.query.from&&!from)throw bad('Invalid from date');
  if(req.query.to&&!to)throw bad('Invalid to date');
  if(from){where.push('p.return_date>=?');args.push(from);}
  if(to){where.push('p.return_date<=?');args.push(to);}
  const rows=await q(`${prSelect} WHERE ${where.join(' AND ')}
   ORDER BY p.return_date DESC,p.id DESC LIMIT 200`,args);
  await attachPurchaseReturns(rows);
  const data=maskCost(req,rows);
  return{data,purchase_returns:data,
   total_returned:taka(rows.reduce((a,r)=>a+cents(r.returned_amount),0)),
   total_refund:taka(rows.reduce((a,r)=>a+cents(r.refund_total),0))};});
 app.get('/purchase-returns/:id',{preHandler:requireAnyPerm(
   [['purchasereturnlist','view'],['purchasereturnlist','print'],
    ['purchaseinvoicelist','view'],['purchaseinvoicelist','print']])},
  async req=>{
   const pid=reqId(req.params.id,'Purchase return');
   const row=await one(`${prSelect} WHERE p.id=?
    AND (p.returned_amount>0 OR p.status='returned')`,[pid]);
   if(!row)throw notFound('Purchase return not found');
   resolveBranch(req,row.branch_id);
   await attachPurchaseReturns([row]);
   const data=maskCost(req,row);
   return{data,purchase_return:data};});

 // ---------- Opening Balance / Closing Balance (split modules) ----------
 const OB_TYPES=['cash','bank_mfs','supplier_due','customer_due','stock_value'];
 const obSelect=`SELECT o.*,b.name branch_name,a.name account_name,
   c.name customer_name,s.company_name supplier_name,
   COALESCE(u.full_name,u.username) created_by_name,
   COALESCE(su.full_name,su.username) salesman_name
  FROM opening_balances o
  JOIN branches b ON b.id=o.branch_id
  LEFT JOIN accounts a ON a.id=o.account_id
  LEFT JOIN customers c ON c.id=o.customer_id
  LEFT JOIN suppliers s ON s.id=o.supplier_id
  LEFT JOIN users u ON u.id=o.created_by
  LEFT JOIN users su ON su.id=o.salesman_user_id`;
 const closeSelect=`SELECT x.*,b.name branch_name,a.name account_name,
   COALESCE(u.full_name,u.username) created_by_name,
   COALESCE(lu.full_name,lu.username) locked_by_name,
   COALESCE(su.full_name,su.username) salesman_name
  FROM closing_balances x JOIN branches b ON b.id=x.branch_id
  LEFT JOIN accounts a ON a.id=x.account_id
  LEFT JOIN users u ON u.id=x.created_by
  LEFT JOIN users lu ON lu.id=x.locked_by
  LEFT JOIN users su ON su.id=x.salesman_user_id`;
 // Salesman counter workflow: a salesman (staff) submits the cash in
 // hand before sitting at the counter and closes his own day/shift.
 // Manager/Admin see every salesman's opening/closing in their branch;
 // a salesman only ever sees/touches his own rows.
 const isBoss=isBossUser;
 // A counter opening is ONLY a salesman cash-in-hand row: salesman +
 // shift set, not applied to the account, not carried from a closing.
 // Legacy account-opening anchor rows (applied=1 and/or
 // source_closing_id set, salesman/shift usually NULL) are a different
 // thing: they must never count as a salesman's counter opening, never
 // block his submit, and never show as a phantom salesman entry.
 const isCounterOpening=row=>!!row&&row.salesman_user_id!=null
  &&!!row.shift_name&&!row.source_closing_id&&!Number(row.applied)
  &&row.balance_type==='cash';
 const counterOpeningSql=alias=>`${alias}.salesman_user_id IS NOT NULL
   AND ${alias}.shift_name IS NOT NULL
   AND ${alias}.source_closing_id IS NULL AND ${alias}.applied=0
   AND ${alias}.balance_type='cash'`;
 const ownScope=(req,col,creatorCol)=>isBoss(req)?{sql:'1=1',params:[]}
  :{sql:`(${col}=? OR (${col} IS NULL AND ${creatorCol}=?))`,
    params:[req.user.id,req.user.id]};
 // Opening list scope: staff see only their own counter rows; legacy
 // anchor rows they happened to create stay boss-only account data.
 const ownOpeningScope=req=>isBoss(req)?{sql:'1=1',params:[]}
  :{sql:`(o.salesman_user_id=? AND ${counterOpeningSql('o')})`,
    params:[req.user.id]};
 function assertOwnRow(req,row){
  if(isBoss(req))return;
  const mine=row&&('balance_type'in row?isCounterOpening(row)
   :row.salesman_user_id!=null)
   &&Number(row.salesman_user_id)===Number(req.user.id);
  if(!mine)
   throw new HttpError(403,'FORBIDDEN',
    'You can only access your own counter opening / closing');}
 async function resolveSalesman(req,rawId,branchId,curId){
  // Staff always act for themselves; manager/admin may enter for a
  // salesman of the branch. Returns null for legacy (non-counter) rows.
  if(!isBoss(req))return req.user.id;
  const sid=rawId!==undefined?id(rawId):(curId||null);
  if(!sid)return null;
  const u=await one(`SELECT id,branch_id,status FROM users WHERE id=?`,[sid]);
  if(!u||u.status!=='active')throw bad('Salesman not found');
  if(u.branch_id&&Number(u.branch_id)!==Number(branchId))
   throw bad('Salesman is not assigned to this branch');
  return sid;}
 async function assertNotLocked(conn,branchId,date,accountId,salesmanId,shiftName){
  // Counter opening is blocked only by that salesman's own locked
  // closing for the same date/shift; legacy opening by legacy closings.
  const lock=salesmanId?await one(`SELECT id,period_date FROM closing_balances
   WHERE branch_id=? AND status='locked' AND period_date=?
   AND salesman_user_id=? AND shift_name<=>?
   ORDER BY period_date LIMIT 1`,
   [branchId,date,salesmanId,shiftName||'Full-Day'],conn)
  :await one(`SELECT id,period_date FROM closing_balances
   WHERE branch_id=? AND status='locked' AND period_date>=?
   AND salesman_user_id IS NULL
   AND (account_id IS NULL OR account_id=?)
   ORDER BY period_date LIMIT 1`,[branchId,date,accountId||0],conn);
  if(lock)throw conflict(
   `Period is locked up to ${String(lock.period_date).slice(0,10)} — `+
   'unlock the closing first (Admin) or use a later date');}
 // Signed sync delta: cash/bank receivable +, payable -;
 // customer due receivable +, supplier due payable + (advance -).
 function obDelta(v){
  const a=cents(v.amount),pay=v.direction==='payable';
  if(v.balance_type==='cash'||v.balance_type==='bank_mfs')
   return{account:pay?-a:a};
  if(v.balance_type==='customer_due')return{customer:pay?-a:a};
  if(v.balance_type==='supplier_due')return{supplier:pay?a:-a};
  return{};}
 async function obApply(conn,v,sign){
  if(!v.applied)return;const d=obDelta(v);
  if(d.account&&v.account_id)await q(
   `UPDATE accounts SET opening_balance=opening_balance+? WHERE id=?`,
   [taka(sign*d.account),v.account_id],conn);
  if(d.customer&&v.customer_id)await q(
   `UPDATE customers SET opening_due=opening_due+? WHERE id=?`,
   [taka(sign*d.customer),v.customer_id],conn);
  if(d.supplier&&v.supplier_id)await q(
   `UPDATE suppliers SET opening_due=opening_due+? WHERE id=?`,
   [taka(sign*d.supplier),v.supplier_id],conn);}
 // Previous Due gate for Opening Balance: a customer_due/supplier_due
 // entry that moves customers/suppliers.opening_due (create, edit,
 // delete, or the reverse half of an edit) is a direct due adjustment,
 // not a collection/payment. Only Admin may do it, only with a written
 // adjustment_cause, and every party change lands in due_adjustments
 // in the same transaction. Entries that do not move a party's
 // opening_due (cash/bank/stock, counter opening, due entry with no
 // party, note-only edit) are untouched. `changes` is the list of
 // {v,sign} applications about to happen; net delta per party is what
 // is gated and audited. Call inside the transaction, before obApply.
 async function obDueAdjustments(conn,req,changes,fallbackCause){
  const byParty=new Map();
  for(const {v,sign} of changes){
   if(!v||!v.applied)continue;
   const d=obDelta(v);let partyType=null,partyId=null,deltaC=0;
   if(d.customer&&v.customer_id){
    partyType='customer';partyId=Number(v.customer_id);deltaC=sign*d.customer;}
   else if(d.supplier&&v.supplier_id){
    partyType='supplier';partyId=Number(v.supplier_id);deltaC=sign*d.supplier;}
   else continue;
   if(!deltaC)continue;
   const key=`${partyType}:${partyId}`;
   const agg=byParty.get(key)||{partyType,partyId,deltaC:0,
    branchId:v.branch_id};
   agg.deltaC+=deltaC;byParty.set(key,agg);}
  const moving=[...byParty.values()].filter(a=>a.deltaC)
   .sort((a,b)=>a.partyType.localeCompare(b.partyType)
    ||a.partyId-b.partyId);
  if(!moving.length)return[];
  if(!req.user||!can(req.user,'openingdue','edit'))
   throw forbidden('Opening Due permission is required to change '+
    'Previous Due through Opening Balance — collect the customer '+
    'due / pay the supplier due first, or ask Admin for an adjustment with cause');
  const cause=(req.body&&req.body.adjustment_cause)||fallbackCause||null;
  const recorded=[];
  for(const agg of moving){
   const table=agg.partyType==='customer'?'customers':'suppliers';
   const nameCol=agg.partyType==='customer'?'name':'company_name';
   const party=await one(`SELECT id,${nameCol} party_name,opening_due
    FROM ${table} WHERE id=? FOR UPDATE`,[agg.partyId],conn);
   if(!party)throw bad(
    `${agg.partyType==='customer'?'Customer':'Supplier'} not found`);
   // Admin + written cause enforced by the shared helper.
   const change=openingDueChange(
    {user:req.user,body:{adjustment_cause:cause}},
    party.opening_due,taka(cents(party.opening_due)+agg.deltaC),
    agg.partyType==='customer'?'Customer':'Supplier');
   await recordDueAdjustment(conn,req,{partyType:agg.partyType,
    partyId:agg.partyId,partyName:party.party_name,
    branchId:agg.branchId,change});
   recorded.push({party_type:agg.partyType,party_id:agg.partyId,
    party_name:party.party_name,old_due:change.oldDue,
    new_due:change.newDue,cause:change.cause});}
  return recorded;}
 const obBody={type:['object','null'],additionalProperties:true,
  properties:{adjustment_cause:{type:['string','null'],maxLength:500},
   cause:{type:['string','null'],maxLength:500}}};
 async function obValidate(req,cur={}){
  const b=req.body||{};
  const branchId=b.branch_id!==undefined
   ?resolveBranch(req,b.branch_id,{required:true}):cur.branch_id;
  if(cur.branch_id&&Number(branchId)!==Number(cur.branch_id))
   resolveBranch(req,cur.branch_id);
  // Editing never converts legacy anchor <-> counter opening.
  const counter=cur.id?isCounterOpening(cur)
   :!!(b.counter||b.salesman_user_id)||!isBoss(req);
  const type=counter?'cash'
   :(b.balance_type!==undefined?b.balance_type:cur.balance_type);
  if(!OB_TYPES.includes(type))throw bad('Select a balance type');
  const date=b.entry_date!==undefined?optDate(b.entry_date)
   :String(cur.entry_date||'').slice(0,10);
  if(!date)throw bad('Opening date is required');
  const salesmanId=counter?await resolveSalesman(req,
   b.salesman_user_id,branchId,cur.salesman_user_id):null;
  const shiftName=counter?(clean(b.shift_name,60)||cur.shift_name||'Full-Day'):null;
  const amountC=b.amount!==undefined?cents(b.amount):cents(cur.amount);
  if(counter?amountC<0:amountC<=0)
   throw bad(counter?'Cash in hand cannot be negative'
    :'Amount must be greater than zero');
  const direction=counter?'receivable':(b.direction!==undefined?b.direction
   :(cur.direction||(type==='supplier_due'?'payable':'receivable')));
  if(!['receivable','payable'].includes(direction))
   throw bad('Type must be Receivable or Payable');
  let accountId=b.account_id!==undefined?id(b.account_id):(cur.account_id||null);
  let customerId=b.customer_id!==undefined?id(b.customer_id):(cur.customer_id||null);
  let supplierId=b.supplier_id!==undefined?id(b.supplier_id):(cur.supplier_id||null);
  if(type==='cash'||type==='bank_mfs'){
   customerId=null;supplierId=null;
   accountId=await resolveAccountId(null,accountId,branchId);}
  else if(type==='customer_due'){accountId=null;supplierId=null;
   if(customerId){const c=await one(
     `SELECT branch_id FROM customers WHERE id=?`,[customerId]);
    if(!c)throw bad('Customer not found');
    if(c.branch_id&&Number(c.branch_id)!==Number(branchId))
     throw bad('Selected customer belongs to another branch');}}
  else if(type==='supplier_due'){accountId=null;customerId=null;
   if(supplierId){const sp=await one(
     `SELECT branch_id FROM suppliers WHERE id=?`,[supplierId]);
    if(!sp)throw bad('Supplier not found');
    if(sp.branch_id&&Number(sp.branch_id)!==Number(branchId))
     throw bad('Selected supplier belongs to another branch');}}
  else{accountId=null;customerId=null;supplierId=null;}
  // Counter opening is accountability only (applied=0): the cash is
  // already in the drawer/account, applying it would double-count the
  // dashboard and account balance. Manager/Admin still see the amount
  // the salesman started with.
  return{branch_id:branchId,account_id:accountId,customer_id:customerId,
   supplier_id:supplierId,balance_type:type,entry_date:date,
   amount:taka(amountC),direction,salesman_user_id:salesmanId,
   shift_name:shiftName,
   received_from:counter?(clean(b.received_from,160)
    ||cur.received_from||null):null,
   note:b.note!==undefined?clean(b.note,500):(cur.note??null),
   applied:counter?0:1};}
 app.get('/opening-balances',{preHandler:requirePerm('openingbalance','view')},
  async req=>{resolveBranch(req,req.query.branch_id);
   const scope=branchScope(req,'o.branch_id');
   const own=ownOpeningScope(req);
   const rows=await q(`${obSelect} WHERE ${scope.sql} AND ${own.sql}
    ORDER BY o.entry_date DESC,o.id DESC LIMIT 500`,
    [...scope.params,...own.params]);
   return{data:rows,opening_balances:rows};});
 // Joined salesman counter list: one row per counter opening with its
 // closing (same salesman + branch + date + shift) attached, so the
 // Opening list can show opening -> expected/physical/difference and
 // handover without joining on the client. Boss (manager/admin) sees
 // every salesman in branch scope; a salesman only ever sees his own
 // rows, enforced here server-side regardless of query params.
 app.get('/opening-balances/counter-list',
  {preHandler:requirePerm('openingbalance','view')},async req=>{
   resolveBranch(req,req.query.branch_id);
   const scope=branchScope(req,'o.branch_id');
   const where=[scope.sql,counterOpeningSql('o')];
   const args=[...scope.params];
   if(!isBoss(req)){where.push('o.salesman_user_id=?');args.push(req.user.id);}
   else if(id(req.query.salesman_user_id||req.query.salesman_id)){
    where.push('o.salesman_user_id=?');
    args.push(id(req.query.salesman_user_id||req.query.salesman_id));}
   const date=optDate(req.query.entry_date||req.query.date);
   if(date){where.push('o.entry_date=?');args.push(date);}
   const dateFrom=optDate(req.query.date_from);
   if(dateFrom){where.push('o.entry_date>=?');args.push(dateFrom);}
   const dateTo=optDate(req.query.date_to);
   if(dateTo){where.push('o.entry_date<=?');args.push(dateTo);}
   if(clean(req.query.shift_name,60)){
    where.push('o.shift_name=?');args.push(clean(req.query.shift_name,60));}
   const rows=await q(`SELECT o.id opening_id,o.id,
     o.entry_date,o.entry_date date,o.branch_id,b.name branch_name,
     o.shift_name,o.salesman_user_id,o.salesman_user_id salesman_id,
     COALESCE(su.full_name,su.username) salesman_name,
     su.username salesman_username,
     o.amount opening_amount,o.amount,o.received_from,o.note,
     COALESCE(x.account_id,o.account_id) account_id,
     a.name account_name,
     x.id closing_id,x.closing_amount expected_closing,
     x.closing_amount,x.physical_cash,x.difference,
     x.sales_amount,x.collection_amount,x.expense_amount,
     x.total_in,x.total_out,x.other_in,x.other_out,
     x.status closing_status,x.status,
     x.handover_status,x.submitted_to,x.difference_reason,
     COALESCE(u.full_name,u.username) created_by_name,
     o.created_by,o.created_at
    FROM opening_balances o
    JOIN branches b ON b.id=o.branch_id
    LEFT JOIN users su ON su.id=o.salesman_user_id
    LEFT JOIN users u ON u.id=o.created_by
    LEFT JOIN closing_balances x ON x.id=(
     SELECT x2.id FROM closing_balances x2
     WHERE x2.salesman_user_id=o.salesman_user_id
      AND x2.branch_id=o.branch_id
      AND x2.period_date=o.entry_date
      AND x2.shift_name<=>o.shift_name
      AND x2.period_type='shift'
     ORDER BY x2.id DESC LIMIT 1)
    LEFT JOIN accounts a ON a.id=COALESCE(x.account_id,o.account_id)
    WHERE ${where.join(' AND ')}
    ORDER BY o.entry_date DESC,o.id DESC LIMIT 500`,args);
   const num=v=>v===null||v===undefined?null:Number(v);
   for(const r of rows){
    r.entry_date=String(r.entry_date).slice(0,10);r.date=r.entry_date;
    for(const k of['opening_amount','amount','expected_closing',
     'closing_amount','physical_cash','difference','sales_amount',
     'collection_amount','expense_amount','total_in','total_out',
     'other_in','other_out'])r[k]=num(r[k]);
    // No closing yet = counter still open for that date/shift.
    if(!r.closing_id){r.status='open';r.closing_status=null;
     r.handover_status=null;}}
   return{data:rows,counter_list:rows,counter_balances:rows};});
 // Admin Opening Edit Report: every Admin amount correction with
 // old/new amount, user, Admin, date/time and written cause.
 app.get('/opening-balances/adjustments',
  {preHandler:requirePerm('openingbalance','view')},async req=>{
   if(!['admin','superadmin'].includes(req.user.role))throw forbidden(
    'Opening Balance edit report is Admin only');
   resolveBranch(req,req.query.branch_id);
   const scope=branchScope(req,'a.branch_id');
   const rows=await q(`SELECT a.*,b.name branch_name,
     COALESCE(su.full_name,su.username,a.salesman_name) salesman_name,
     su.username salesman_username,
     COALESCE(au.full_name,au.username,a.admin_name) admin_name,
     au.username admin_username
    FROM opening_balance_adjustments a
    LEFT JOIN branches b ON b.id=a.branch_id
    LEFT JOIN users su ON su.id=a.salesman_user_id
    LEFT JOIN users au ON au.id=a.created_by
    WHERE ${scope.sql}
    ORDER BY a.created_at DESC,a.id DESC LIMIT 500`,scope.params);
   return{data:rows,opening_adjustments:rows};});

 // Opening Balance day sheet (salesman): isolated helper sheet.
 // Opening reuses the counter opening row (applied=0, no account /
 // dashboard effect); expense notes live in their own table and post
 // NOTHING to the cash ledger, so main hisab never changes. Sales and
 // due collection are read from the existing ledger for that
 // salesman/date/branch. Final Cash = Opening + Sales + Due
 // Collection - Expense Notes.
 async function daySheetParams(req,src){
  const branchId=resolveBranch(req,src.branch_id,{required:true});
  const date=optDate(src.date)||today();
  const shiftName=clean(src.shift_name,60)||'Full-Day';
  let salesmanId=await resolveSalesman(req,src.salesman_user_id,branchId);
  if(!salesmanId)salesmanId=req.user.id;
  return{branchId,date,shiftName,salesmanId};}
 async function daySheetData(req,src){
  const{branchId,date,shiftName,salesmanId}=await daySheetParams(req,src);
  const open=await one(`SELECT o.*,COALESCE(su.full_name,su.username) salesman_name,
    b.name branch_name FROM opening_balances o
    JOIN branches b ON b.id=o.branch_id
    LEFT JOIN users su ON su.id=o.salesman_user_id
    WHERE o.salesman_user_id=? AND o.branch_id=? AND o.entry_date=?
    AND o.shift_name<=>? AND ${counterOpeningSql('o')}
    ORDER BY o.id DESC LIMIT 1`,[salesmanId,branchId,date,shiftName]);
  const led=await q(`SELECT type,COALESCE(SUM(amount),0) amt
   FROM cash_ledger WHERE branch_id=? AND created_by=? AND entry_date=?
   AND type IN ('sale','exchange_payment','collection','due_collection')
   GROUP BY type`,[branchId,salesmanId,date]);
  let salesC=0,collC=0;
  for(const r of led){const a=cents(r.amt);
   if(['sale','exchange_payment'].includes(r.type))salesC+=a;
   else collC+=a;}
  const manual=await one(`SELECT amount FROM manual_total_sales
   WHERE branch_id=? AND salesman_user_id=? AND entry_date=?
   AND shift_name<=>? ORDER BY id DESC LIMIT 1`,
   [branchId,salesmanId,date,shiftName]).catch(()=>null);
  const adv=await one(`SELECT COALESCE(SUM(LEAST(ab.advance,l.amount)),0) amt
   FROM cash_ledger l JOIN advance_bookings ab ON ab.invoice_id=l.ref_id
   WHERE l.branch_id=? AND l.created_by=? AND l.entry_date=?
   AND l.type='sale' AND l.ref_type='invoice'
   AND (COALESCE(ab.booking_date,DATE(ab.created_at))<l.entry_date
    OR ab.created_by IS NULL OR ab.created_by<>?)`,
   [branchId,salesmanId,date,salesmanId]);
  salesC-=Math.min(cents(adv&&adv.amt),Math.max(0,salesC));
  // Manual Total Sales module is isolated: when the user entered a
  // manual total it replaces auto sales on this sheet only; it posts
  // nothing to ledger/dashboard/account hisab.
  const manualSalesC=manual?cents(manual.amount):null;
  if(manualSalesC!=null)salesC=manualSalesC;
  const expenses=await q(`SELECT * FROM opening_day_expenses
   WHERE branch_id=? AND salesman_user_id=? AND expense_date=?
   AND shift_name<=>? ORDER BY id`,[branchId,salesmanId,date,shiftName]);
  const expC=expenses.reduce((a,r)=>a+cents(r.amount),0);
  const openingC=open?cents(open.amount):0;
  const user=open?null:await one(
   `SELECT COALESCE(full_name,username) salesman_name FROM users WHERE id=?`,
   [salesmanId]);
  const branch=open?null:await one(
   `SELECT name branch_name FROM branches WHERE id=?`,[branchId]);
  return{date,branch_id:branchId,branch_name:(open||branch||{}).branch_name||'',
   salesman_user_id:salesmanId,
   salesman_name:(open||user||{}).salesman_name||'',
   shift_name:shiftName,
   opening_id:open?open.id:null,opening:taka(openingC),
   received_from:open?open.received_from||'':'',
   opening_note:open?open.note||'':'',
   sales:taka(salesC),manual_sales:manualSalesC==null?null:taka(manualSalesC),
   due_collection:taka(collC),
   expense_total:taka(expC),
   final_cash:taka(openingC+salesC+collC-expC),
   expenses:expenses.map(r=>({id:r.id,paid_to:r.paid_to,
    amount:taka(cents(r.amount)),note:r.note||'',
    created_at:r.created_at}))};}
 // Day Open Cash Entry: ticked user must save today's opening cash
 // (0 allowed) for his branch/shift before working. Status + save
 // are explicit-tick only (canDayOpenCash), server date only, and
 // the entry is the same counter opening row (applied=0), so the
 // Opening Balance day sheet shows it and hisab never double-counts.
 const requireDayOpen=async(req,reply)=>{
  if(!canDayOpenCash(req.user))return reply.code(403).send(
   {error:{code:'FORBIDDEN',message:'Permission required — ask Admin'}});};
 async function dayOpenRow(req,branchId,shiftName){
  return one(`SELECT o.id,o.amount FROM opening_balances o
   WHERE o.salesman_user_id=? AND o.branch_id=? AND o.entry_date=?
   AND o.shift_name<=>? AND ${counterOpeningSql('o')}
   ORDER BY o.id DESC LIMIT 1`,
   [req.user.id,branchId,today(),shiftName]);}
 app.get('/day-open-cash/status',{preHandler:requireDayOpen},async req=>{
  const branchId=resolveBranch(req,req.query.branch_id,{required:true});
  const shiftName=clean(req.query.shift_name,60)||'Full-Day';
  const row=await dayOpenRow(req,branchId,shiftName);
  return{required:true,entered:!!row,date:today(),branch_id:branchId,
   shift_name:shiftName,opening_id:row?row.id:null,
   amount:row?taka(cents(row.amount)):null};});
 app.post('/day-open-cash',{preHandler:requireDayOpen},async(req,reply)=>{
  const b=req.body||{};
  const branchId=resolveBranch(req,b.branch_id,{required:true});
  const shiftName=clean(b.shift_name,60)||'Full-Day';
  const amountC=cents(b.amount);
  if(b.amount===''||b.amount==null||amountC<0)
   throw bad('Enter your opening cash (0 is allowed)');
  const dup=await dayOpenRow(req,branchId,shiftName);
  if(dup)return{ok:true,entered:true,already:true,id:dup.id,
   date:today(),branch_id:branchId,shift_name:shiftName,
   amount:taka(cents(dup.amount))};
  await assertNotLocked(null,branchId,today(),null,req.user.id,shiftName);
  const accountId=await resolveAccountId(null,id(b.account_id),branchId)
   .catch(()=>null);
  const r=await q(`INSERT INTO opening_balances(branch_id,account_id,
    balance_type,entry_date,amount,direction,note,applied,
    salesman_user_id,shift_name,received_from,created_by)
   VALUES(?,?,'cash',?,?,'receivable',?,0,?,?,?,?)`,
   [branchId,accountId,today(),taka(amountC),clean(b.note,500)||null,
    req.user.id,shiftName,clean(b.received_from,160)||null,req.user.id]);
  await audit(req,'Day Open Cash Entry',
   `${today()} ${shiftName} opening ${taka(amountC)}`,branchId);
  reply.code(201);
  return{ok:true,entered:true,id:r.insertId,date:today(),
   branch_id:branchId,shift_name:shiftName,amount:taka(amountC)};});
 app.get('/opening-day-sheet',
  {preHandler:requireAnyPerm([['openingdaysheet','view'],['openingbalance','view']])},
  async req=>daySheetData(req,req.query||{}));
 app.post('/opening-day-sheet/opening',
  {preHandler:requireAnyPerm([['openingdaysheet','create'],['openingbalance','create']])},async(req,reply)=>{
   const b=req.body||{};
   const{branchId,date,shiftName,salesmanId}=await daySheetParams(req,b);
   const amountC=cents(b.amount);
   if(b.amount===''||b.amount==null||amountC<0)
    throw bad('Opening cash in hand is required');
   await assertNotLocked(null,branchId,date,null,salesmanId,shiftName);
   const dup=await one(`SELECT id FROM opening_balances o
    WHERE o.salesman_user_id=? AND o.branch_id=? AND o.entry_date=?
    AND o.shift_name<=>? AND ${counterOpeningSql('o')}`,
    [salesmanId,branchId,date,shiftName]);
   if(dup)throw conflict(
    'Opening balance already submitted — it is locked. Only Admin can correct it from the Admin panel.');
   const accountId=await resolveAccountId(null,id(b.account_id),branchId)
    .catch(()=>null);
   const r=await q(`INSERT INTO opening_balances(branch_id,account_id,
     balance_type,entry_date,amount,direction,note,applied,
     salesman_user_id,shift_name,received_from,created_by)
    VALUES(?,?,'cash',?,?,'receivable',?,0,?,?,?,?)`,
    [branchId,accountId,date,taka(amountC),clean(b.note,500)||null,
     salesmanId,shiftName,clean(b.received_from,160)||null,req.user.id]);
   await audit(req,'Opening Balance Day Sheet Opening',
    `${date} opening ${taka(amountC)}`,branchId);
   reply.code(201);
   return{ok:true,id:r.insertId,...await daySheetData(req,
    {branch_id:branchId,date,shift_name:shiftName,
     salesman_user_id:salesmanId})};});
 app.post('/opening-day-sheet/expenses',
  {preHandler:requirePerm('openingdaysheet','create')},async(req,reply)=>{
   const b=req.body||{};
   const{branchId,date,shiftName,salesmanId}=await daySheetParams(req,b);
   const paidTo=clean(b.paid_to,160);
   if(!paidTo)throw bad('Paid to (who received the expense) is required');
   const amountC=cents(b.amount);
   if(!(amountC>0))throw bad('Expense amount must be more than 0');
   const r=await q(`INSERT INTO opening_day_expenses(branch_id,
     salesman_user_id,expense_date,shift_name,paid_to,amount,note,created_by)
    VALUES(?,?,?,?,?,?,?,?)`,
    [branchId,salesmanId,date,shiftName,paidTo,taka(amountC),
     clean(b.note,500)||null,req.user.id]);
   await audit(req,'Opening Balance Day Sheet Expense',
    `${date} ${paidTo} ${taka(amountC)}`,branchId);
   reply.code(201);
   return{ok:true,id:r.insertId,...await daySheetData(req,
    {branch_id:branchId,date,shift_name:shiftName,
     salesman_user_id:salesmanId})};});
 app.delete('/opening-day-sheet/expenses/:id',
  {preHandler:requireAnyPerm([['openingdaysheet','delete'],['openingbalance','delete']])},async req=>{
   const eid=reqId(req.params.id,'Expense note');
   const row=await one(`SELECT * FROM opening_day_expenses WHERE id=?`,[eid]);
   if(!row)throw notFound('Expense note not found');
   resolveBranch(req,row.branch_id);
   if(!isBoss(req)&&Number(row.salesman_user_id)!==Number(req.user.id))
    throw new HttpError(403,'FORBIDDEN',
     'You can only delete your own expense notes');
   await q(`DELETE FROM opening_day_expenses WHERE id=?`,[eid]);
   await audit(req,'Opening Balance Day Sheet Expense Delete',
    String(eid),row.branch_id);
   return{ok:true,id:eid,...await daySheetData(req,
    {branch_id:row.branch_id,
     date:String(row.expense_date).slice(0,10),
     shift_name:row.shift_name,salesman_user_id:row.salesman_user_id})};});

 // Manual Total Sales: totally separate isolated module. User enters
 // his total sales by hand; it never posts to cash_ledger, dashboard,
 // account or any report hisab. Opening day sheet reads it only.
 app.get('/manual-total-sales',
  {preHandler:requirePerm('manualtotalsales','view')},async req=>{
   resolveBranch(req,req.query.branch_id);
   const scope=branchScope(req,'m.branch_id');
   const date=optDate(req.query.date);
   const rows=await q(`SELECT m.*,b.name branch_name,
     COALESCE(su.full_name,su.username) salesman_name
    FROM manual_total_sales m
    JOIN branches b ON b.id=m.branch_id
    LEFT JOIN users su ON su.id=m.salesman_user_id
    WHERE ${scope.sql}${date?' AND m.entry_date=?':''}
    ${isBoss(req)?'':' AND m.salesman_user_id=?'}
    ORDER BY m.entry_date DESC,m.id DESC LIMIT 500`,
    [...scope.params,...(date?[date]:[]),
     ...(isBoss(req)?[]:[req.user.id])]);
   return{data:rows.map(r=>({...r,amount:taka(cents(r.amount)),
     entry_date:String(r.entry_date).slice(0,10)}))};});
 app.post('/manual-total-sales',
  {preHandler:requireAnyPerm([['manualtotalsales','create'],
   ['manualtotalsales','edit']])},async(req,reply)=>{
   const b=req.body||{};
   const{branchId,date,shiftName,salesmanId}=await daySheetParams(req,b);
   const amountC=cents(b.amount);
   if(b.amount===''||b.amount==null||amountC<0)
    throw bad('Total Sales amount is required (0 is allowed)');
   const r=await q(`INSERT INTO manual_total_sales(branch_id,
     salesman_user_id,entry_date,shift_name,amount,note,created_by)
    VALUES(?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE amount=VALUES(amount),note=VALUES(note),
     created_by=VALUES(created_by)`,
    [branchId,salesmanId,date,shiftName,taka(amountC),
     clean(b.note,500)||null,req.user.id]);
   await audit(req,'Manual Total Sales',
    `${date} ${shiftName} ${taka(amountC)}`,branchId);
   reply.code(201);
   return{ok:true,id:r.insertId,amount:taka(amountC),date,
    branch_id:branchId,shift_name:shiftName,
    salesman_user_id:salesmanId};});
 app.delete('/manual-total-sales/:id',
  {preHandler:requirePerm('manualtotalsales','delete')},async req=>{
   const mid=reqId(req.params.id,'Manual Total Sales');
   const row=await one(`SELECT * FROM manual_total_sales WHERE id=?`,[mid]);
   if(!row)throw notFound('Manual Total Sales entry not found');
   resolveBranch(req,row.branch_id);
   if(!isBoss(req)&&Number(row.salesman_user_id)!==Number(req.user.id))
    throw new HttpError(403,'FORBIDDEN',
     'You can only delete your own Manual Total Sales entries');
   await q(`DELETE FROM manual_total_sales WHERE id=?`,[mid]);
   await audit(req,'Manual Total Sales Delete',String(mid),row.branch_id);
   return{ok:true,id:mid};});
 app.post('/opening-balances',{preHandler:requirePerm('openingbalance','create'),
  schema:{body:obBody}},
  async(req,reply)=>{const v=await obValidate(req);let dueAdj=[];
   if(v.salesman_user_id){
    const dup=await one(`SELECT id FROM opening_balances o
     WHERE o.salesman_user_id=? AND o.branch_id=? AND o.entry_date=?
     AND o.shift_name<=>? AND ${counterOpeningSql('o')}`,
     [v.salesman_user_id,v.branch_id,v.entry_date,v.shift_name]);
    if(dup)throw conflict(
     'Counter opening already submitted for this date / shift — ask Admin to correct it');}
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'opening_balance',v.branch_id);
    if(idem.replay)return idem.replay;
    await assertNotLocked(conn,v.branch_id,v.entry_date,v.account_id,
     v.salesman_user_id,v.shift_name);
    if(v.salesman_user_id)await q(`UPDATE opening_balances
     SET salesman_user_id=NULL,shift_name=NULL
     WHERE salesman_user_id=? AND branch_id=? AND entry_date=?
      AND shift_name<=>?
      AND (applied=1 OR source_closing_id IS NOT NULL
       OR balance_type<>'cash')`,
     [v.salesman_user_id,v.branch_id,v.entry_date,v.shift_name],conn);
    dueAdj=await obDueAdjustments(conn,req,[{v,sign:1}]);
    const r=await q(`INSERT INTO opening_balances(branch_id,account_id,
      customer_id,supplier_id,balance_type,entry_date,amount,direction,
      note,applied,salesman_user_id,shift_name,received_from,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
     [v.branch_id,v.account_id,v.customer_id,v.supplier_id,v.balance_type,
      v.entry_date,v.amount,v.direction,v.note,v.applied,
      v.salesman_user_id,v.shift_name,v.received_from,req.user.id],conn);
    await obApply(conn,v,1);
    const result={ok:true,id:r.insertId,...v};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,v.salesman_user_id?'Counter Opening Submit'
    :'Opening Balance Create',
    `${v.balance_type} ${v.amount} ${v.direction}`+
    (dueAdj.length?` — Previous Due adjustment: ${dueAdj.map(a=>
     `${a.party_name} ${a.old_due.toFixed(2)} -> ${a.new_due.toFixed(2)} — Cause: ${a.cause}`).join('; ')}`:''),v.branch_id);
   reply.code(201);return out;});
 app.put('/opening-balances/:id',{preHandler:requirePerm('openingbalance','edit'),
  schema:{body:obBody}},
  async req=>{const oid=reqId(req.params.id,'Opening balance');
   const cur=await one(`SELECT * FROM opening_balances WHERE id=?`,[oid]);
   if(!cur)throw notFound('Opening balance not found');
   resolveBranch(req,cur.branch_id);assertOwnRow(req,cur);
   if(cur.source_closing_id)throw bad(
    'Carried opening from a locked closing cannot be edited');
   const v=await obValidate(req,cur);
   // Counter opening locks at submit: POS user (and Manager) can
   // neither increase nor decrease it afterwards. Only Admin, from
   // the Admin panel, may correct any user's opening — amount change
   // needs a written cause and lands in the edit report/audit list.
   const counterEdit=isCounterOpening(cur);
   let obAdjCause=null;
   if(counterEdit){
    if(!['admin','superadmin'].includes(req.user.role))throw forbidden(
     'Opening balance is locked after submit — it cannot be '+
     'increased or decreased. Ask Admin to correct it');
    if(Number(v.branch_id)!==Number(cur.branch_id)
      ||Number(v.salesman_user_id)!==Number(cur.salesman_user_id)
      ||v.entry_date!==String(cur.entry_date).slice(0,10)
      ||(v.shift_name||'Full-Day')!==(cur.shift_name||'Full-Day'))
     throw bad('User, branch, date and shift of a submitted '+
      'opening cannot be changed — only the amount can be corrected');
    if(cents(v.amount)!==cents(cur.amount)){
     obAdjCause=clean(req.body&&
      (req.body.adjustment_cause||req.body.cause),500);
     if(!obAdjCause)throw bad(
      'Adjustment Cause is required — write why this opening '+
      'balance is being changed');}}
   // Legacy account-opening anchor (applied to account/party): a
   // Manager may view it, but changing the anchored amount/type/
   // party/date is Admin only, with written cause + edit report —
   // same protection as a submitted counter opening. Note-only
   // edits stay allowed for permitted users.
   const anchorEdit=!counterEdit&&Number(cur.applied)
    &&(cents(v.amount)!==cents(cur.amount)
     ||v.balance_type!==cur.balance_type||v.direction!==cur.direction
     ||Number(v.branch_id)!==Number(cur.branch_id)
     ||Number(v.account_id||0)!==Number(cur.account_id||0)
     ||Number(v.customer_id||0)!==Number(cur.customer_id||0)
     ||Number(v.supplier_id||0)!==Number(cur.supplier_id||0)
     ||v.entry_date!==String(cur.entry_date).slice(0,10));
   if(anchorEdit){
    if(!['admin','superadmin'].includes(req.user.role))throw forbidden(
     'Opening anchor can only be changed by Admin — ask Admin to correct it with cause');
    obAdjCause=clean(req.body&&
     (req.body.adjustment_cause||req.body.cause),500);
    if(!obAdjCause)throw bad(
     'Adjustment Cause is required — write why this opening '+
     'anchor is being changed');}
   if(v.salesman_user_id){
    const dup=await one(`SELECT id FROM opening_balances o
     WHERE o.salesman_user_id=? AND o.branch_id=? AND o.entry_date=?
     AND o.shift_name<=>? AND o.id<>? AND ${counterOpeningSql('o')}`,
     [v.salesman_user_id,v.branch_id,v.entry_date,v.shift_name,oid]);
    if(dup)throw conflict(
     'Counter opening already submitted for this date / shift — ask Admin to correct it');}
   let dueAdj=[];let obAdjustment=null;
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'opening_balance_delete',cur.branch_id);
    if(idem.replay)return idem.replay;
    const locked=await one(`SELECT * FROM opening_balances
     WHERE id=? FOR UPDATE`,[oid],conn);
    if(!locked)throw notFound('Opening balance not found');
    if(Number(locked.branch_id)!==Number(cur.branch_id)
      ||locked.balance_type!==cur.balance_type
      ||cents(locked.amount)!==cents(cur.amount)
      ||locked.direction!==cur.direction
      ||Number(locked.applied)!==Number(cur.applied)
      ||Number(locked.customer_id||0)!==Number(cur.customer_id||0)
      ||Number(locked.supplier_id||0)!==Number(cur.supplier_id||0))
     throw conflict('Opening balance changed — refresh and try again');
    await assertNotLocked(conn,cur.branch_id,
     String(cur.entry_date).slice(0,10),cur.account_id,
     cur.salesman_user_id,cur.shift_name);
    await assertNotLocked(conn,v.branch_id,v.entry_date,v.account_id,
     v.salesman_user_id,v.shift_name);
    // Net Previous Due movement of reverse-old + apply-new, gated
    // and audited before either half moves opening_due.
    dueAdj=await obDueAdjustments(conn,req,
     [{v:cur,sign:-1},{v,sign:1}]);
    await obApply(conn,cur,-1);
    await q(`UPDATE opening_balances SET branch_id=?,account_id=?,
      customer_id=?,supplier_id=?,balance_type=?,entry_date=?,amount=?,
      direction=?,note=?,applied=?,salesman_user_id=?,shift_name=?,
      received_from=? WHERE id=?`,
     [v.branch_id,v.account_id,v.customer_id,v.supplier_id,v.balance_type,
      v.entry_date,v.amount,v.direction,v.note,v.applied,
      v.salesman_user_id,v.shift_name,v.received_from,oid],conn);
    await obApply(conn,v,1);
    if((counterEdit||anchorEdit)&&obAdjCause){
     const su=await one(`SELECT COALESCE(full_name,username) name
      FROM users WHERE id=?`,[cur.salesman_user_id],conn);
     const au=await one(`SELECT COALESCE(full_name,username) name
      FROM users WHERE id=?`,[req.user.id],conn);
     const ar=await q(`INSERT INTO opening_balance_adjustments
      (opening_balance_id,branch_id,salesman_user_id,salesman_name,
       entry_date,shift_name,old_amount,new_amount,cause,created_by,
       admin_name) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [oid,cur.branch_id,cur.salesman_user_id,su?su.name:null,
       String(cur.entry_date).slice(0,10),cur.shift_name,
       taka(cents(cur.amount)),taka(cents(v.amount)),obAdjCause,
       req.user.id,au?au.name:null],conn);
     obAdjustment={id:ar.insertId,opening_balance_id:oid,
      salesman_user_id:cur.salesman_user_id,
      salesman_name:su?su.name:null,
      old_amount:taka(cents(cur.amount)),
      new_amount:taka(cents(v.amount)),cause:obAdjCause,
      admin_name:au?au.name:null};}});
   await audit(req,counterEdit?'Counter Opening Admin Edit'
    :anchorEdit?'Opening Anchor Admin Edit':'Opening Balance Edit',
    String(oid)+(obAdjustment?` — ${obAdjustment.salesman_name||''} `+
     `${obAdjustment.old_amount.toFixed(2)} -> `+
     `${obAdjustment.new_amount.toFixed(2)} — Cause: ${obAdjustment.cause}`:'')
    +(dueAdj.length?` — Previous Due adjustment: ${dueAdj.map(a=>
     `${a.party_name} ${a.old_due.toFixed(2)} -> ${a.new_due.toFixed(2)} — Cause: ${a.cause}`).join('; ')}`:''),v.branch_id);
   return{ok:true,id:oid,...v,
    ...(obAdjustment?{adjustment:obAdjustment}:{})};});
 app.delete('/opening-balances/:id',
  {preHandler:requirePerm('openingbalance','delete'),
   schema:{body:obBody}},async req=>{
   const oid=reqId(req.params.id,'Opening balance');const cause=deleteCause(req);
   const cur=await one(`SELECT * FROM opening_balances WHERE id=?`,[oid]);
   if(!cur)throw notFound('Opening balance not found');
   resolveBranch(req,cur.branch_id);assertOwnRow(req,cur);
   if(isCounterOpening(cur)&&!['admin','superadmin'].includes(req.user.role))
    throw forbidden('Submitted opening balance can only be '+
     'corrected or deleted by Admin');
   if(!isCounterOpening(cur)&&Number(cur.applied)
     &&!['admin','superadmin'].includes(req.user.role))
    throw forbidden('Opening anchor can only be deleted by Admin');
   if(cur.source_closing_id)throw bad(
    'Carried opening from a locked closing cannot be deleted');
   let dueAdj=[];
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'opening_balance_delete',cur.branch_id);
    if(idem.replay)return idem.replay;
    const locked=await one(`SELECT * FROM opening_balances
     WHERE id=? FOR UPDATE`,[oid],conn);
    if(!locked)throw notFound('Opening balance not found');
    if(Number(locked.branch_id)!==Number(cur.branch_id)
      ||locked.balance_type!==cur.balance_type
      ||cents(locked.amount)!==cents(cur.amount)
      ||locked.direction!==cur.direction
      ||Number(locked.applied)!==Number(cur.applied)
      ||Number(locked.customer_id||0)!==Number(cur.customer_id||0)
      ||Number(locked.supplier_id||0)!==Number(cur.supplier_id||0))
     throw conflict('Opening balance changed — refresh and try again');
    await assertNotLocked(conn,cur.branch_id,
     String(cur.entry_date).slice(0,10),cur.account_id,
     cur.salesman_user_id,cur.shift_name);
    // Reversing a due entry moves Previous Due: Admin +
    // adjustment_cause (delete sends both causes) + audit row.
    dueAdj=await obDueAdjustments(conn,req,[{v:cur,sign:-1}],cause);
    await obApply(conn,cur,-1);
    await q(`DELETE FROM opening_balances WHERE id=?`,[oid],conn);
    await logDeleted(conn,req,{branchId:cur.branch_id,type:'opening_balance',
     recordId:oid,recordNo:'OB-'+oid,party:cur.balance_type,amount:cur.amount,
     cause,detail:`Opening balance ${cur.balance_type} ${cur.amount} (${cur.direction}) on ${String(cur.entry_date).slice(0,10)}${cur.note?' — '+cur.note:''}`});
    const result={ok:true,id:oid};await idemComplete(conn,idem,result,oid);return result;});
   if(!out.idempotent_replay)await audit(req,'Opening Balance Delete',
    String(oid)+(dueAdj.length?` — Previous Due adjustment: ${dueAdj.map(a=>
     `${a.party_name} ${a.old_due.toFixed(2)} -> ${a.new_due.toFixed(2)} — Cause: ${a.cause}`).join('; ')}`:''),cur.branch_id);
   return out;});

 function closePeriod(b,cur={}){
  const type=b.period_type!==undefined?b.period_type:(cur.period_type||'day');
  if(!['day','shift','month'].includes(type))throw bad('Select a period');
  const date=b.period_date!==undefined?optDate(b.period_date)
   :String(cur.period_date||'').slice(0,10);
  if(!date)throw bad('Closing date is required');
  const start=type==='month'?date.slice(0,8)+'01':date;
  const shift=type==='shift'
   ?(clean(b.shift_name,60)||cur.shift_name||'Full-Day'):null;
  return{period_type:type,period_date:date,period_start:start,shift_name:shift};}
 // Opening + In - Out = Closing from the single cash ledger.
 // An Opening Balance entry anchors its account at its entry_date:
 // ledger before that date does not reduce the opening (opening 5000
 // on Dec 10 stays 5000 even if earlier net was -1172). Carried
 // opening from a locked closing anchors the same way.
 async function closeCompute(conn,branchId,accountId,start,end){
  const accWhere=accountId?'AND a.id=?':'';
  const accArgs=accountId?[accountId]:[];
  const accounts=await q(`SELECT a.id,a.opening_balance-
     COALESCE((SELECT SUM(CASE WHEN o.direction='payable'
       THEN -o.amount ELSE o.amount END)
      FROM opening_balances o WHERE o.account_id=a.id AND o.applied=1
       AND o.balance_type IN ('cash','bank_mfs')),0) base
    FROM accounts a WHERE a.status='active'
    AND (a.branch_id IS NULL OR a.branch_id=?) ${accWhere}`,
   [branchId,...accArgs],conn);
  const ids=accounts.map(a=>a.id);
  const anchors=ids.length?await q(
   `SELECT account_id,entry_date,
     CASE WHEN direction='payable' THEN -amount ELSE amount END delta
    FROM opening_balances WHERE account_id IN (${ids.map(()=>'?').join(',')})
     AND balance_type IN ('cash','bank_mfs')
     AND (applied=1 OR source_closing_id IS NOT NULL)
    ORDER BY entry_date,id`,ids,conn):[];
  const ledWhere=`(branch_id IS NULL OR branch_id=?)`+
   (accountId?' AND account_id=?':'');
  const ledArgs=[branchId,...accArgs];
  const daily=await q(`SELECT account_id,entry_date,
     COALESCE(SUM(amount),0) net,
     COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) total_in,
     COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) total_out
    FROM cash_ledger WHERE ${ledWhere} AND type NOT IN ('advance_booking','advance_refund') AND entry_date<=?
    GROUP BY account_id,entry_date`,[...ledArgs,end],conn);
  const day=String;
  let closingC=0,inC=0,outC=0;
  for(const a of accounts){
   const mine=anchors.filter(o=>Number(o.account_id)===Number(a.id))
    .map(o=>({date:day(o.entry_date).slice(0,10),delta:cents(o.delta)}));
   const led=daily.filter(r=>Number(r.account_id)===Number(a.id));
   // Balance at end: latest anchor <= end replaces base+prior ledger;
   // later opening entries and ledger from the anchor date add on.
   const past=mine.filter(o=>o.date<=end);
   let balC;
   if(past.length){
    const anchor=past[past.length-1];
    balC=anchor.delta
     +past.filter(o=>o.date>anchor.date)
       .reduce((s,o)=>s+o.delta,0)
     +led.filter(r=>{const d=day(r.entry_date).slice(0,10);
       return d>=anchor.date&&d<=end;})
       .reduce((s,r)=>s+cents(r.net),0);
   }else{
    balC=cents(a.base)+led.reduce((s,r)=>s+cents(r.net),0);}
   closingC+=balC;
   for(const r of led){const d=day(r.entry_date).slice(0,10);
    if(d>=start&&d<=end){inC+=cents(r.total_in);outC+=cents(r.total_out);}}}
  // Opening derived so Opening + In - Out = Closing always holds.
  const openingC=closingC-inC+outC;
  return{opening_amount:taka(openingC),total_in:taka(inC),
   total_out:taka(outC),closing_amount:taka(closingC)};}
 // Salesman day closing: Opening (cash submitted at counter start)
 // + his own Sales / Collection - his own Expense +/- other ledger
 // entries he created that day = Expected Closing. Ledger rows are
 // already in the account/dashboard, so closing posts nothing new
 // (no double count); short/excess stays a recorded difference.
 async function counterCompute(conn,branchId,accountId,salesmanId,date,shiftName){
  const open=await one(`SELECT amount,created_at FROM opening_balances o
   WHERE o.salesman_user_id=? AND o.branch_id=? AND o.entry_date=?
   AND o.shift_name<=>? AND ${counterOpeningSql('o')}
   ORDER BY o.id DESC LIMIT 1`,
   [salesmanId,branchId,date,shiftName],conn);
  if(!open)throw bad(
   'Submit counter opening first — no opening cash found for this date / shift');
  /* Two shifts same salesman/day must not both count the whole day:
     partition the day's ledger by counter-opening time. Shift 1 gets
     entries before shift 2's opening was submitted, shift 2 gets
     entries from its opening onward — each taka counted once. */
  const dayOpens=await q(`SELECT shift_name,created_at
   FROM opening_balances o WHERE o.salesman_user_id=? AND o.branch_id=?
   AND o.entry_date=? AND ${counterOpeningSql('o')}
   ORDER BY o.created_at,o.id`,[salesmanId,branchId,date],conn);
  const shiftIdx=dayOpens.findIndex(o=>
   (o.shift_name||null)===(shiftName||null));
  const winStart=shiftIdx>0?dayOpens[shiftIdx].created_at:null;
  const winEnd=shiftIdx>=0&&shiftIdx<dayOpens.length-1
   ?dayOpens[shiftIdx+1].created_at:null;
  const winSql=`${winStart?'AND created_at>=?':''} ${winEnd?'AND created_at<?':''}`;
  const winArgs=[...(winStart?[winStart]:[]),...(winEnd?[winEnd]:[])];
  const rows=await q(`SELECT type,COALESCE(SUM(amount),0) amt
   FROM cash_ledger WHERE branch_id=? AND created_by=?
   AND entry_date=? ${accountId?'AND account_id=?':''} ${winSql}
   AND type<>'closing_difference' GROUP BY type`,
   [...(accountId?[branchId,salesmanId,date,accountId]
    :[branchId,salesmanId,date]),...winArgs],conn);
  let salesC=0,collC=0,expC=0,otherInC=0,otherOutC=0;
  for(const r of rows){const a=cents(r.amt);
   if(['advance_booking','advance_refund'].includes(r.type))continue; // isolated pre-order cash
   if(['sale','exchange_payment'].includes(r.type))salesC+=a;
   else if(['collection','due_collection'].includes(r.type))collC+=a;
   else if(r.type==='expense')expC+=-a;
   else if(a>0)otherInC+=a;else otherOutC+=-a;}
  // Advance convert keeps the FULL payment in the sale ledger for the
  // account, but advance cash booked on an earlier day or taken by
  // another user is not cash this salesman received today — exclude
  // that portion from his sales/expected closing (same-day advance
  // taken by this salesman counts). Capped at his sales, never < 0.
  const advRow=await one(`SELECT
   COALESCE(SUM(LEAST(ab.advance,l.amount)),0) amt
   FROM cash_ledger l
   JOIN advance_bookings ab ON ab.invoice_id=l.ref_id
   WHERE l.branch_id=? AND l.created_by=? AND l.entry_date=?
    AND l.type='sale' AND l.ref_type='invoice'
    ${accountId?'AND l.account_id=?':''}
    AND (COALESCE(ab.booking_date,DATE(ab.created_at))<l.entry_date
     OR ab.created_by IS NULL OR ab.created_by<>?)
    ${winStart?'AND l.created_at>=?':''} ${winEnd?'AND l.created_at<?':''}`,
   [...(accountId?[branchId,salesmanId,date,accountId,salesmanId]
    :[branchId,salesmanId,date,salesmanId]),...winArgs],conn);
  const priorAdvanceExcludedC=Math.min(cents(advRow&&advRow.amt),
   Math.max(0,salesC));
  salesC-=priorAdvanceExcludedC;
  const openingC=cents(open.amount);
  const inC=salesC+collC+otherInC,outC=expC+otherOutC;
  return{opening_amount:taka(openingC),total_in:taka(inC),
   total_out:taka(outC),closing_amount:taka(openingC+inC-outC),
   sales_amount:taka(salesC),collection_amount:taka(collC),
   expense_amount:taka(expC),other_in:taka(otherInC),
   other_out:taka(otherOutC),
   prior_advance_excluded:taka(priorAdvanceExcludedC)};}
 async function closeValidate(req,cur={}){
  const b=req.body||{};
  const branchId=b.branch_id!==undefined
   ?resolveBranch(req,b.branch_id,{required:true}):cur.branch_id;
  if(cur.branch_id)resolveBranch(req,cur.branch_id);
  let accountId=b.account_id!==undefined?id(b.account_id):(cur.account_id||null);
  if(accountId)accountId=await resolveAccountId(null,accountId,branchId);
  const counter=!!(b.counter||b.salesman_user_id||cur.salesman_user_id)
   ||!isBoss(req);
  const salesmanId=counter?await resolveSalesman(req,
   b.salesman_user_id,branchId,cur.salesman_user_id):null;
  const p=counter?closePeriod({...b,period_type:'shift'},cur)
   :closePeriod(b,cur);
  const calc=counter?await counterCompute(null,branchId,accountId,
    salesmanId,p.period_date,p.shift_name)
   :{...await closeCompute(null,branchId,accountId,p.period_start,p.period_date),
     sales_amount:0,collection_amount:0,expense_amount:0,
     other_in:0,other_out:0};
  const physical=b.physical_cash!==undefined&&b.physical_cash!==null
   &&b.physical_cash!==''?taka(cents(b.physical_cash))
   :(cur.physical_cash??null);
  if(physical!==null&&cents(physical)<0)
   throw bad('Physical cash cannot be negative');
  const diffC=physical===null?0:cents(physical)-cents(calc.closing_amount);
  const reason=b.difference_reason!==undefined
   ?clean(b.difference_reason,500):(cur.difference_reason??null);
  if(diffC&&!reason)throw bad(
   'Difference reason is required when physical cash is short or excess');
  return{branch_id:branchId,account_id:accountId,salesman_user_id:salesmanId,
   submitted_to:counter?(clean(b.submitted_to,160)
    ||cur.submitted_to||null):null,
   ...p,...calc,
   physical_cash:physical,difference:taka(diffC),difference_reason:reason};}
 app.get('/closing-balances/preview',
  {preHandler:requirePerm('closingbalance','view')},async req=>{
   const branchId=resolveBranch(req,req.query.branch_id,{required:true});
   let accountId=id(req.query.account_id);
   if(accountId)accountId=await resolveAccountId(null,accountId,branchId);
   const counter=!!(req.query.counter||req.query.salesman_user_id)
    ||!isBoss(req);
   const salesmanId=counter?await resolveSalesman(req,
    req.query.salesman_user_id,branchId):null;
   const p=counter?closePeriod({...req.query,period_type:'shift'})
    :closePeriod(req.query);
   const calc=counter?await counterCompute(null,branchId,accountId,
     salesmanId,p.period_date,p.shift_name)
    :await closeCompute(null,branchId,accountId,
     p.period_start,p.period_date);
   return{branch_id:branchId,account_id:accountId,
    salesman_user_id:salesmanId,...p,...calc};});
 app.get('/closing-balances',{preHandler:requirePerm('closingbalance','view')},
  async req=>{resolveBranch(req,req.query.branch_id);
   const scope=branchScope(req,'x.branch_id');
   const own=ownScope(req,'x.salesman_user_id','x.created_by');
   const rows=await q(`${closeSelect} WHERE ${scope.sql} AND ${own.sql}
    ORDER BY x.period_date DESC,x.id DESC LIMIT 500`,
    [...scope.params,...own.params]);
   return{data:rows,closing_balances:rows};});
 app.post('/closing-balances',{preHandler:requirePerm('closingbalance','create')},
  async(req,reply)=>{const v=await closeValidate(req);
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'closing_balance',v.branch_id);
    if(idem.replay)return idem.replay;
    const dup=await one(`SELECT id,status FROM closing_balances
     WHERE branch_id=? AND account_id<=>? AND period_type=?
     AND period_date=? AND shift_name<=>? AND salesman_user_id<=>? FOR UPDATE`,
     [v.branch_id,v.account_id,v.period_type,v.period_date,v.shift_name,
      v.salesman_user_id],conn);
    if(dup)throw conflict(dup.status==='locked'
     ?'This period is already locked':'Closing already exists for this period — edit it instead');
    const r=await q(`INSERT INTO closing_balances(branch_id,account_id,
      salesman_user_id,period_type,period_date,period_start,shift_name,
      opening_amount,total_in,total_out,sales_amount,collection_amount,
      expense_amount,other_in,other_out,submitted_to,closing_amount,
      physical_cash,difference,difference_reason,status,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?)`,
     [v.branch_id,v.account_id,v.salesman_user_id,v.period_type,
      v.period_date,v.period_start,v.shift_name,v.opening_amount,v.total_in,
      v.total_out,v.sales_amount,v.collection_amount,v.expense_amount,
      v.other_in,v.other_out,v.submitted_to,v.closing_amount,v.physical_cash,
      v.difference,v.difference_reason,req.user.id],conn);
    const result={ok:true,id:r.insertId,status:'draft',...v};
    await idemComplete(conn,idem,result,r.insertId);return result;});
   if(!out.idempotent_replay)await audit(req,'Closing Balance Create',
    `${v.period_date} closing ${v.closing_amount}`,v.branch_id);
   reply.code(201);return out;});
 app.put('/closing-balances/:id',{preHandler:requirePerm('closingbalance','edit')},
  async req=>{const cid=reqId(req.params.id,'Closing balance');
   const cur=await one(`SELECT * FROM closing_balances WHERE id=?`,[cid]);
   if(!cur)throw notFound('Closing balance not found');
   resolveBranch(req,cur.branch_id);assertOwnRow(req,cur);
   if(cur.status==='locked')throw conflict(
    'Closing is locked — previous period cannot be edited');
   const v=await closeValidate(req,cur);
   if(Number(v.branch_id)!==Number(cur.branch_id))
    throw bad('Closing branch cannot be changed — delete and create in the correct branch');
   const dup=await one(`SELECT id FROM closing_balances
    WHERE branch_id=? AND account_id<=>? AND period_type=?
    AND period_date=? AND shift_name<=>? AND salesman_user_id<=>?
    AND id<>?`,
    [v.branch_id,v.account_id,v.period_type,v.period_date,v.shift_name,
     v.salesman_user_id,cid]);
   if(dup)throw conflict(
    'Closing already exists for this period — edit it instead');
   await q(`UPDATE closing_balances SET branch_id=?,account_id=?,
     salesman_user_id=?,period_type=?,period_date=?,period_start=?,
     shift_name=?,opening_amount=?,total_in=?,total_out=?,sales_amount=?,
     collection_amount=?,expense_amount=?,other_in=?,other_out=?,
     submitted_to=?,closing_amount=?,physical_cash=?,difference=?,
     difference_reason=? WHERE id=?`,
    [v.branch_id,v.account_id,v.salesman_user_id,v.period_type,
     v.period_date,v.period_start,v.shift_name,v.opening_amount,v.total_in,
     v.total_out,v.sales_amount,v.collection_amount,v.expense_amount,
     v.other_in,v.other_out,v.submitted_to,v.closing_amount,v.physical_cash,
     v.difference,v.difference_reason,cid]);
   await audit(req,'Closing Balance Edit',String(cid),v.branch_id);
   return{ok:true,id:cid,status:cur.status,...v};});
 app.delete('/closing-balances/:id',
  {preHandler:requirePerm('closingbalance','delete')},async req=>{
   const cid=reqId(req.params.id,'Closing balance');const cause=deleteCause(req);
   const cur=await one(`SELECT * FROM closing_balances WHERE id=?`,[cid]);
   if(!cur)throw notFound('Closing balance not found');
   resolveBranch(req,cur.branch_id);assertOwnRow(req,cur);
   if(cur.status==='locked')throw conflict(
    'Closing is locked — unlock it first (Admin)');
   // A deleted closing must leave nothing on the dashboard: clear any
   // difference ledger / carried opening tied to it, then the record.
   const out=await tx(async conn=>{
    const idem=await idemBegin(conn,req,'closing_balance_delete',cur.branch_id);
    if(idem.replay)return idem.replay;
    await q(`DELETE FROM cash_ledger WHERE ref_type='closing_balance'
     AND ref_id=?`,[cid],conn);
    await q(`DELETE FROM opening_balances WHERE source_closing_id=?`,
     [cid],conn);
    await q(`DELETE FROM closing_balances WHERE id=?`,[cid],conn);
    await logDeleted(conn,req,{branchId:cur.branch_id,type:'closing_balance',
     recordId:cid,recordNo:'CB-'+cid,party:cur.period_type,
     amount:cur.closing_amount,cause,
     detail:`Closing balance ${cur.period_type} ${String(cur.period_date).slice(0,10)} — opening ${cur.opening_amount}, in ${cur.total_in}, out ${cur.total_out}, closing ${cur.closing_amount}, physical ${cur.physical_cash??''}, difference ${cur.difference??''}`});
    const result={ok:true,id:cid};await idemComplete(conn,idem,result,cid);return result;});
   if(!out.idempotent_replay)await audit(req,'Closing Balance Delete',String(cid),cur.branch_id);
   return out;});
 app.post('/closing-balances/:id/lock',
  {preHandler:requirePerm('closingbalance','edit')},async req=>{
   const cid=reqId(req.params.id,'Closing balance');
   const out=await tx(async conn=>{
    const cur=await one(`SELECT * FROM closing_balances WHERE id=? FOR UPDATE`,
     [cid],conn);
    if(!cur)throw notFound('Closing balance not found');
    resolveBranch(req,cur.branch_id);assertOwnRow(req,cur);
    if(cur.status==='locked')throw conflict('Closing is already locked');
    // Recompute at lock time so late entries are inside the closing.
    const calc=cur.salesman_user_id
     ?await counterCompute(conn,cur.branch_id,cur.account_id,
       cur.salesman_user_id,String(cur.period_date).slice(0,10),
       cur.shift_name||'Full-Day')
     :{...await closeCompute(conn,cur.branch_id,cur.account_id,
       String(cur.period_start).slice(0,10),
       String(cur.period_date).slice(0,10)),
       sales_amount:0,collection_amount:0,expense_amount:0,
       other_in:0,other_out:0};
    const physical=req.body&&req.body.physical_cash!==undefined
     &&req.body.physical_cash!==''?taka(cents(req.body.physical_cash))
     :cur.physical_cash;
    if(physical===null||physical===undefined)throw bad(
     'Physical cash is required before locking');
    if(cents(physical)<0)throw bad('Physical cash cannot be negative');
    const diffC=cents(physical)-cents(calc.closing_amount);
    const reason=clean(req.body&&req.body.difference_reason,500)
     ||cur.difference_reason;
    if(diffC&&!reason)throw bad(
     'Difference reason is required when physical cash is short or excess');
    const accountId=cur.account_id
     ||await resolveAccountId(conn,null,cur.branch_id);
    // Legacy closing: short/excess adjusts the ledger so account/
    // dashboard/next opening carry the counted physical cash.
    // Salesman counter closing posts NOTHING — his sales/collection/
    // expense are already in the ledger, and the difference is his
    // accountability record for manager/admin (no double count).
    if(diffC&&!cur.salesman_user_id)await ledger(conn,{accountId,branchId:cur.branch_id,
     type:'closing_difference',amount:taka(diffC),
     refType:'closing_balance',refId:cid,
     date:String(cur.period_date).slice(0,10),userId:req.user.id});
    await q(`UPDATE closing_balances SET opening_amount=?,total_in=?,
      total_out=?,sales_amount=?,collection_amount=?,expense_amount=?,
      other_in=?,other_out=?,closing_amount=?,physical_cash=?,difference=?,
      difference_reason=?,status='locked',locked_by=?,locked_at=NOW(),
      submitted_to=COALESCE(?,submitted_to),
      handover_status=IF(? IS NULL,handover_status,'submitted'),
      submitted_at=IF(? IS NULL,submitted_at,NOW())
      WHERE id=?`,
     [calc.opening_amount,calc.total_in,calc.total_out,calc.sales_amount,
      calc.collection_amount,calc.expense_amount,calc.other_in,
      calc.other_out,calc.closing_amount,
      physical,taka(diffC),reason,req.user.id,
      cur.salesman_user_id?(clean(req.body&&req.body.submitted_to,160)
       ||cur.submitted_to||'Owner / Manager'):null,
      cur.salesman_user_id?1:null,cur.salesman_user_id?1:null,
      cid],conn);
    // Next-day opening carry (record only — balance already carries via
    // account opening + ledger, applying it again would double-count).
    const next=new Date(String(cur.period_date).slice(0,10)+'T00:00:00Z');
    next.setUTCDate(next.getUTCDate()+1);
    const nextDate=next.toISOString().slice(0,10);
    if(!cur.salesman_user_id)await q(
     `INSERT INTO opening_balances(branch_id,account_id,balance_type,
      entry_date,amount,direction,note,applied,source_closing_id,created_by)
     VALUES(?,?,'cash',?,?,'receivable',?,0,?,?)
     ON DUPLICATE KEY UPDATE entry_date=VALUES(entry_date),
      amount=VALUES(amount),note=VALUES(note)`,
     [cur.branch_id,accountId,nextDate,physical,
      `Carried from closing ${String(cur.period_date).slice(0,10)}`,
      cid,req.user.id],conn);
    return{id:cid,branch_id:cur.branch_id,status:'locked',
     salesman_user_id:cur.salesman_user_id||null,
     handover_status:cur.salesman_user_id?'submitted':cur.handover_status,
     submitted_to:cur.salesman_user_id
      ?(clean(req.body&&req.body.submitted_to,160)||cur.submitted_to
        ||'Owner / Manager'):cur.submitted_to,...calc,
     physical_cash:Number(physical),difference:taka(diffC),
     next_opening_date:cur.salesman_user_id?null:nextDate,
     next_opening_amount:cur.salesman_user_id?null:Number(physical)};});
   await audit(req,out.salesman_user_id?'Counter Day Close Lock'
    :'Closing Balance Lock',
    `#${cid} difference ${out.difference}`,out.branch_id);
   return{ok:true,...out};});
 app.post('/closing-balances/:id/accept',
  {preHandler:requirePerm('closingbalance','edit')},async req=>{
   if(!isBoss(req))throw new HttpError(403,'FORBIDDEN',
    'Only owner / manager / admin can accept a day closing handover');
   const cid=reqId(req.params.id,'Closing balance');
   const cur=await one(`SELECT * FROM closing_balances WHERE id=?`,[cid]);
   if(!cur)throw notFound('Closing balance not found');
   resolveBranch(req,cur.branch_id);
   if(!cur.salesman_user_id)throw bad('Not a salesman day closing');
   if(Number(cur.salesman_user_id)===Number(req.user.id)
     ||Number(cur.created_by||0)===Number(req.user.id))
    throw new HttpError(403,'FORBIDDEN',
     'You cannot accept your own day closing — manager / admin must accept it');
   if(cur.status!=='locked'||cur.handover_status!=='submitted')
    throw conflict('Day closing is not submitted yet');
   await q(`UPDATE closing_balances SET handover_status='accepted',
     accepted_by=?,accepted_at=NOW() WHERE id=?`,[req.user.id,cid]);
   await audit(req,'Counter Day Close Accept',
    `#${cid} physical ${cur.physical_cash}`,cur.branch_id);
   return{ok:true,id:cid,handover_status:'accepted'};});
 app.post('/closing-balances/:id/unlock',
  {preHandler:requireRole('admin')},async req=>{
   const cid=reqId(req.params.id,'Closing balance');
   const out=await tx(async conn=>{
    const cur=await one(`SELECT * FROM closing_balances WHERE id=? FOR UPDATE`,
     [cid],conn);
    if(!cur)throw notFound('Closing balance not found');
    if(cur.status!=='locked')throw bad('Closing is not locked');
    await q(`DELETE FROM cash_ledger WHERE ref_type='closing_balance'
     AND ref_id=?`,[cid],conn);
    await q(`DELETE FROM opening_balances WHERE source_closing_id=?`,
     [cid],conn);
    await q(`UPDATE closing_balances SET status='draft',locked_by=NULL,
     locked_at=NULL,handover_status='pending',submitted_at=NULL,
     accepted_by=NULL,accepted_at=NULL WHERE id=?`,[cid],conn);
    return{id:cid,branch_id:cur.branch_id,status:'draft'};});
   await audit(req,'Closing Balance Unlock',String(cid),out.branch_id);
   return{ok:true,...out};});

};
