'use strict';
/* New modules (2026-12-20): warehouses, stock transfers, racks,
   cashier shifts, HRM (employees/attendance/salary), advance bookings.
   Same rules as the rest of the API: requireAuth + granular requirePerm,
   branch-lock (resolveBranch/branchScope), one transaction per money/stock
   movement, integer-paisa math (money.js), single cash ledger, audit(). */
const crypto=require('crypto');
const {q,one,tx}=require('../db');
const {requireAuth,requirePerm,requireAnyPerm,resolveBranch,branchScope}=require('../middleware');
const {clean,reqStr,reqId,id,notFound,bad,conflict,HttpError,audit,ledger,
 customerDue,resolveAccountId,ledgerAccountId}=require('../helpers');
const {cents,taka}=require('../money');
const {can}=require('../permissions');
const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
const today=()=>new Date().toISOString().slice(0,10);
const optDate=v=>v&&DATE_RE.test(v)?v:null;
const statusOf=(v,allowed,def)=>allowed.includes(v)?v:def;
// Branch access for a branch that is not the request's primary branch
// (transfer from/to): admin any, others assigned branches only.
function assertBranchAccess(req,branchId){
 if(req.user.role!=='admin'&&!req.user.branch_ids.includes(Number(branchId)))
  throw new HttpError(403,'FORBIDDEN','You can only access your assigned branch');}
const isAssigned=(req,branchId)=>req.user.role==='admin'
 ||req.user.branch_ids.includes(Number(branchId));
const canCrossBranch=req=>req.user.role==='admin'
 ||can(req.user,'stocktransfer','crossbranch');
// Scope for rows touching two branches (stock transfers).
function dualScope(req,fromCol,toCol){
 if(req.branchId)return{sql:`(${fromCol}=? OR ${toCol}=?)`,
  params:[req.branchId,req.branchId]};
 if(req.user.role==='admin')return{sql:'1=1',params:[]};
 if(!req.user.branch_ids.length)return{sql:'1=0',params:[]};
 const ph=req.user.branch_ids.map(()=>'?').join(',');
 return{sql:`(${fromCol} IN (${ph}) OR ${toCol} IN (${ph}))`,
  params:[...req.user.branch_ids,...req.user.branch_ids]};}
const attach=(rows,items,key)=>{const by={};
 for(const it of items)(by[it[key]]||=[]).push(it);
 for(const r of rows)r.items=by[r.id]||[];return rows;};
// Merge duplicate product lines, validate qty, sort by product (lock order).
function mergeItems(items){
 if(!Array.isArray(items)||!items.length)throw bad('Items required');
 const merged=new Map();
 for(const it of items||[]){const pid=reqId(it.product_id,'Product');
  const qty=Number(it.qty);
  if(!(qty>0)||qty>100000)throw bad('Invalid quantity');
  const key=it.rate===undefined?String(pid):`${pid}@${cents(it.rate)}`;
  const cur=merged.get(key)||{product_id:pid,qty:0,rate:it.rate};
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

module.exports=async app=>{
 app.addHook('preHandler',requireAuth);

 // ---------- Warehouses ----------
 app.get('/warehouses',{preHandler:requirePerm('warehouses','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'w.branch_id');
  const rows=await q(`SELECT w.*,b.name branch_name FROM warehouses w
   JOIN branches b ON b.id=w.branch_id WHERE ${scope.sql}
   ORDER BY w.id DESC LIMIT 200`,scope.params);
  return{data:rows,warehouses:rows};});
 app.post('/warehouses',{preHandler:requirePerm('warehouses','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const name=reqStr(req.body.name,'Warehouse name',120);
   const r=await q(`INSERT INTO warehouses(branch_id,name,address,status,created_by)
    VALUES(?,?,?,?,?)`,[branchId,name,clean(req.body.address),
    statusOf(req.body.status,['active','inactive'],'active'),req.user.id]);
   await audit(req,'Warehouse Create',name,branchId);
   reply.code(201);return{id:r.insertId,branch_id:branchId,name,
    address:clean(req.body.address),status:'active'};});
 app.put('/warehouses/:id',{preHandler:requirePerm('warehouses','edit')},async req=>{
  const wid=reqId(req.params.id,'Warehouse');
  const w=await one(`SELECT * FROM warehouses WHERE id=?`,[wid]);
  if(!w)throw notFound('Warehouse not found');resolveBranch(req,w.branch_id);
  const branchId=req.body.branch_id!==undefined
   ?resolveBranch(req,req.body.branch_id,{required:true}):w.branch_id;
  await q(`UPDATE warehouses SET branch_id=?,name=?,address=?,status=? WHERE id=?`,
   [branchId,req.body.name!==undefined?reqStr(req.body.name,'Warehouse name',120):w.name,
    req.body.address!==undefined?clean(req.body.address):w.address,
    statusOf(req.body.status,['active','inactive'],w.status),wid]);
  await audit(req,'Warehouse Update',String(wid),branchId);return{ok:true,id:wid};});
 app.delete('/warehouses/:id',{preHandler:requirePerm('warehouses','delete')},
  async req=>{ // soft delete: transfers/racks may reference it
   const wid=reqId(req.params.id,'Warehouse');
   const w=await one(`SELECT * FROM warehouses WHERE id=?`,[wid]);
   if(!w)throw notFound('Warehouse not found');resolveBranch(req,w.branch_id);
   await q(`UPDATE warehouses SET status='inactive' WHERE id=?`,[wid]);
   await audit(req,'Warehouse Delete',w.name,w.branch_id);
   return{ok:true,id:wid,status:'inactive'};});

 app.patch('/warehouses/:id/status',
  {preHandler:requireAnyPerm([['warehouses','edit'],['warehouses','delete']])},
  async req=>statusToggle(req,'warehouses','Warehouse'));

 // ---------- Stock transfers ----------
 app.get('/stock-transfers',{preHandler:requirePerm('stocktransfer','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);
   const scope=dualScope(req,'t.from_branch_id','t.to_branch_id');
   const where=[scope.sql];const args=[...scope.params];
   if(['pending','approved','completed','rejected','cancelled']
     .includes(req.query.status)){where.push('t.status=?');args.push(req.query.status);}
   const rows=await q(`SELECT t.*,fb.name from_branch_name,tb.name to_branch_name,
     w.name warehouse_name,u.full_name created_by_name,u.username created_by_username,
     au.full_name approved_by_name,au.username approved_by_username FROM stock_transfers t
     JOIN branches fb ON fb.id=t.from_branch_id
     JOIN branches tb ON tb.id=t.to_branch_id
     LEFT JOIN warehouses w ON w.id=t.warehouse_id
     LEFT JOIN users u ON u.id=t.created_by
     LEFT JOIN users au ON au.id=t.approved_by
     WHERE ${where.join(' AND ')} ORDER BY t.id DESC LIMIT 200`,args);
   if(rows.length){const items=await q(`SELECT * FROM stock_transfer_items
     WHERE transfer_id IN (${rows.map(()=>'?').join(',')}) ORDER BY id`,
     rows.map(r=>r.id));attach(rows,items,'transfer_id');}
   return{data:rows,stock_transfers:rows,transfers:rows};});
 app.post('/stock-transfers',{preHandler:requirePerm('stocktransfer','create')},
  async(req,reply)=>{
   const fromId=reqId(req.body.from_branch_id,'From branch');
   const toId=reqId(req.body.to_branch_id,'To branch');
   if(fromId===toId)throw bad('From and To branch cannot be same');
   assertBranchAccess(req,fromId);
   if(!isAssigned(req,toId)&&!canCrossBranch(req))
    throw new HttpError(403,'FORBIDDEN',
     'Cross-Branch Transfer permission is required to transfer to another branch');
   req.branchId=fromId;
   const lines=mergeItems(req.body.items);
   const out=await tx(async conn=>{
    for(const bid of[fromId,toId]){
     const b=await one(`SELECT id FROM branches WHERE id=? AND status='active'`,
      [bid],conn);if(!b)throw bad('Branch not found');}
    let warehouseId=id(req.body.warehouse_id);
    if(warehouseId){const w=await one(
      `SELECT * FROM warehouses WHERE id=? AND status='active'`,[warehouseId],conn);
     if(!w)throw bad('Warehouse not found');
     if(![fromId,toId].includes(Number(w.branch_id)))
      throw bad('Warehouse does not belong to From or To branch');}
    const named=[];
    for(const l of lines){const p=await productRow(conn,l.product_id);
     named.push({...l,product_name:p.name});}
    const r=await q(`INSERT INTO stock_transfers(transfer_no,from_branch_id,
      to_branch_id,warehouse_id,status,note,created_by) VALUES(?,?,?,?,?,?,?)`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,fromId,toId,warehouseId,
      'pending',clean(req.body.note,500),req.user.id],conn);
    const transferNo=`TRF-${1000+r.insertId}`;
    await q(`UPDATE stock_transfers SET transfer_no=? WHERE id=?`,
     [transferNo,r.insertId],conn);
    for(const l of named)await q(`INSERT INTO stock_transfer_items
      (transfer_id,product_id,product_name,qty) VALUES(?,?,?,?)`,
     [r.insertId,l.product_id,l.product_name,l.qty],conn);
    return{id:r.insertId,transfer_no:transferNo,from_branch_id:fromId,
     to_branch_id:toId,warehouse_id:warehouseId,status:'pending',items:named};});
   await audit(req,'Stock Transfer Create',out.transfer_no,fromId);
   reply.code(201);return{ok:true,...out};});
 async function transferAction(req,action){
  const tid=reqId(req.params.id,'Stock transfer');
  const out=await tx(async conn=>{
   const t=await one(`SELECT * FROM stock_transfers WHERE id=? FOR UPDATE`,
    [tid],conn);
   if(!t)throw notFound('Stock transfer not found');
   // Approve/reject: destination branch (with edit) or Admin.
   // Cancel: creator, From branch (with edit), or Admin.
   const allowed=action==='cancel'
    ?isAssigned(req,t.from_branch_id)||Number(t.created_by)===Number(req.user.id)
    :isAssigned(req,t.to_branch_id);
   if(!allowed)throw new HttpError(403,'FORBIDDEN',action==='cancel'
    ?'Only the creator, From branch or Admin can cancel this transfer'
    :'Only the destination branch or Admin can approve or reject this transfer');
   // Self-approve block: creator cannot approve own transfer (a
   // multi-branch user assigned to both sides included). Admin is
   // exempt so a single-admin shop never gets stuck. Reject/cancel
   // by the creator stays allowed.
   if(action==='approve'&&req.user.role!=='admin'
     &&Number(t.created_by)===Number(req.user.id))
    throw new HttpError(403,'FORBIDDEN',
     'You cannot approve your own stock transfer — another user or Admin must approve it');
   req.branchId=t.from_branch_id;
   if(t.status!=='pending')
    throw bad(`Only pending transfer can be ${action==='approve'?'approved':action+'ed'}`);
   if(action!=='approve'){
    await q(`UPDATE stock_transfers SET status=? WHERE id=?`,
     [action==='reject'?'rejected':'cancelled',tid],conn);
    return{id:tid,transfer_no:t.transfer_no,
     status:action==='reject'?'rejected':'cancelled'};}
   const items=await q(`SELECT * FROM stock_transfer_items WHERE transfer_id=?
     ORDER BY product_id`,[tid],conn);
   if(!items.length)throw bad('Transfer has no items');
   // Ensure destination rows exist, then lock every touched stock row in
   // global (branch,product) order so opposite transfers cannot deadlock.
   for(const it of items)await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
     VALUES(?,?,0,0) ON DUPLICATE KEY UPDATE qty=qty`,[t.to_branch_id,it.product_id],conn);
   const pairs=[];
   for(const it of items){pairs.push([t.from_branch_id,it.product_id]);
    pairs.push([t.to_branch_id,it.product_id]);}
   pairs.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
   const locked=await q(`SELECT branch_id,product_id,qty FROM branch_stock
     WHERE ${pairs.map(()=>' (branch_id=? AND product_id=?)').join(' OR ')}
     ORDER BY branch_id,product_id FOR UPDATE`,pairs.flat(),conn);
   const qtyOf={};for(const r of locked)qtyOf[`${r.branch_id}:${r.product_id}`]=Number(r.qty);
   for(const it of items){
    const avail=qtyOf[`${t.from_branch_id}:${it.product_id}`]||0;
    if(avail<Number(it.qty)-0.0001)
     throw new HttpError(400,avail<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
      `Not enough stock for ${it.product_name} — available ${avail}, requested ${Number(it.qty)}`,
      {product_id:it.product_id,product_name:it.product_name,
       available:avail,requested:Number(it.qty)});}
   for(const it of items){
    await q(`UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,
     [it.qty,t.from_branch_id,it.product_id],conn);
    await q(`UPDATE branch_stock SET qty=qty+? WHERE branch_id=? AND product_id=?`,
     [it.qty,t.to_branch_id,it.product_id],conn);}
   await q(`UPDATE stock_transfers SET status='completed',approved_by=?,
     completed_at=NOW() WHERE id=?`,[req.user.id,tid],conn);
   return{id:tid,transfer_no:t.transfer_no,status:'completed',
    from_branch_id:t.from_branch_id,to_branch_id:t.to_branch_id,items};});
  await audit(req,`Stock Transfer ${action}`,out.transfer_no,out.from_branch_id);
  return{ok:true,...out};}
 for(const action of['approve','reject','cancel'])
  app.post(`/stock-transfers/:id/${action}`,
   {preHandler:requirePerm('stocktransfer','edit')},
   async req=>transferAction(req,action));

 // ---------- Racks + product rack assignment ----------
 app.get('/racks',{preHandler:requirePerm('rackmanagement','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'r.branch_id');
  const rows=await q(`SELECT r.*,b.name branch_name,w.name warehouse_name
   FROM racks r JOIN branches b ON b.id=r.branch_id
   LEFT JOIN warehouses w ON w.id=r.warehouse_id
   WHERE ${scope.sql} ORDER BY r.id DESC LIMIT 200`,scope.params);
  return{data:rows,racks:rows};});
 async function rackWarehouse(conn,warehouseId,branchId){
  if(!warehouseId)return null;
  const w=await one(`SELECT * FROM warehouses WHERE id=? AND status='active'`,
   [warehouseId],conn);
  if(!w)throw bad('Warehouse not found');
  if(Number(w.branch_id)!==Number(branchId))
   throw bad('Warehouse does not belong to this branch');
  return warehouseId;}
 app.post('/racks',{preHandler:requirePerm('rackmanagement','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const name=reqStr(req.body.name,'Rack name',120);
   const warehouseId=await rackWarehouse(null,id(req.body.warehouse_id),branchId);
   const r=await q(`INSERT INTO racks(branch_id,warehouse_id,name,code,description,status)
    VALUES(?,?,?,?,?,?)`,[branchId,warehouseId,name,clean(req.body.code,60),
    clean(req.body.description),statusOf(req.body.status,['active','inactive'],'active')]);
   await audit(req,'Rack Create',name,branchId);
   reply.code(201);return{id:r.insertId,branch_id:branchId,warehouse_id:warehouseId,
    name,code:clean(req.body.code,60)};});
 app.put('/racks/:id',{preHandler:requirePerm('rackmanagement','edit')},async req=>{
  const rid=reqId(req.params.id,'Rack');
  const rack=await one(`SELECT * FROM racks WHERE id=?`,[rid]);
  if(!rack)throw notFound('Rack not found');resolveBranch(req,rack.branch_id);
  const branchId=req.body.branch_id!==undefined
   ?resolveBranch(req,req.body.branch_id,{required:true}):rack.branch_id;
  const warehouseId=req.body.warehouse_id!==undefined
   ?await rackWarehouse(null,id(req.body.warehouse_id),branchId):rack.warehouse_id;
  await q(`UPDATE racks SET branch_id=?,warehouse_id=?,name=?,code=?,description=?,status=?
   WHERE id=?`,[branchId,warehouseId,
   req.body.name!==undefined?reqStr(req.body.name,'Rack name',120):rack.name,
   req.body.code!==undefined?clean(req.body.code,60):rack.code,
   req.body.description!==undefined?clean(req.body.description):rack.description,
   statusOf(req.body.status,['active','inactive'],rack.status),rid]);
  await audit(req,'Rack Update',String(rid),branchId);return{ok:true,id:rid};});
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
 app.get('/product-racks',{preHandler:requirePerm('rackmanagement','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'pr.branch_id');
   const rows=await q(`SELECT pr.*,p.name product_name,p.barcode,
     r.name rack_name,r.code rack_code,b.name branch_name FROM product_racks pr
     JOIN products p ON p.id=pr.product_id JOIN racks r ON r.id=pr.rack_id
     JOIN branches b ON b.id=pr.branch_id
     WHERE ${scope.sql} ORDER BY pr.branch_id,p.name LIMIT 200`,scope.params);
   return{data:rows,product_racks:rows};});
 app.post('/product-racks',
  {preHandler:requireAnyPerm([['rackmanagement','create'],['rackmanagement','edit']])},
  async(req,reply)=>{
   const productId=reqId(req.body.product_id,'Product');
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const rackId=reqId(req.body.rack_id,'Rack');
   await productRow(null,productId);
   const rack=await one(`SELECT * FROM racks WHERE id=? AND status='active'`,[rackId]);
   if(!rack)throw bad('Rack not found');
   if(Number(rack.branch_id)!==Number(branchId))
    throw bad('Rack does not belong to this branch');
   await q(`INSERT INTO product_racks(product_id,branch_id,rack_id,bin) VALUES(?,?,?,?)
    ON DUPLICATE KEY UPDATE rack_id=VALUES(rack_id),bin=VALUES(bin)`,
    [productId,branchId,rackId,clean(req.body.bin,60)]);
   await audit(req,'Product Rack Assign',`${productId} -> rack ${rackId}`,branchId);
   reply.code(201);return{ok:true,product_id:productId,branch_id:branchId,
    rack_id:rackId,bin:clean(req.body.bin,60)};});
 app.delete('/product-racks',
  {preHandler:requireAnyPerm([['rackmanagement','edit'],['rackmanagement','delete']])},
  async req=>{
   const src={...(req.query||{}),...(req.body||{})};
   const productId=reqId(src.product_id,'Product');
   const branchId=resolveBranch(req,src.branch_id,{required:true});
   const r=await q(`DELETE FROM product_racks WHERE product_id=? AND branch_id=?`,
    [productId,branchId]);
   if(!r.affectedRows)throw notFound('Product rack assignment not found');
   await audit(req,'Product Rack Remove',String(productId),branchId);
   return{ok:true};});

 app.delete('/salary-payments/:id',{preHandler:requirePerm('salary','delete')},
  async req=>{
   const spid=reqId(req.params.id,'Salary payment');
   await tx(async conn=>{
    const sp=await one(`SELECT sp.*,e.name employee_name FROM salary_payments sp
      JOIN employees e ON e.id=sp.employee_id WHERE sp.id=? FOR UPDATE`,[spid],conn);
    if(!sp)throw notFound('Salary payment not found');
    resolveBranch(req,sp.branch_id);
    // Remove the matching Salary expense row (dashboard/report sync),
    // reverse the ledger (account sync), then the payment itself.
    await q(`UPDATE expenses SET status='deleted' WHERE branch_id=? AND account_id=?
      AND category='Salary' AND amount=? AND expense_date=? AND status='active'
      AND title=? LIMIT 1`,
     [sp.branch_id,sp.account_id,sp.amount,sp.payment_date,
      `Salary - ${sp.employee_name} (${sp.month_label})`],conn);
    await ledger(conn,{accountId:await ledgerAccountId(conn,sp.account_id,sp.branch_id),
     branchId:sp.branch_id,type:'salary_delete',amount:Number(sp.amount),
     refType:'salary_payment',refId:spid,userId:req.user.id});
    await q(`DELETE FROM salary_payments WHERE id=?`,[spid],conn);});
   await audit(req,'Salary Payment Delete',String(spid));return{ok:true};});

 // ---------- Cashier shifts (Shift Cash Reconciliation) ----------
 // Expected drawer cash = opening + cash-ledger net on the shift's cash
 // account by this cashier during the shift. Card/MFS sales land on their
 // own account, so they never enter physical drawer cash. Cash movements
 // write ledger rows too, so dashboard / Opening & Closing Balance sync.
 const VARIANCE_THRESHOLD_C=10000; // ৳100
 const DENOMS=[1000,500,200,100,50,20,10,5,2,1];
 const idemKey=v=>{const k=clean(v,128);return k&&/^[A-Za-z0-9._:-]+$/.test(k)?k:null;};
 const shiftSums=`COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.id>s.ledger_start_id
    AND (s.ledger_end_id IS NULL OR l.id<=s.ledger_end_id)),0) ledger_total,
   COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.type IN ('sale','exchange_payment','collection')
    AND l.id>s.ledger_start_id AND (s.ledger_end_id IS NULL OR l.id<=s.ledger_end_id)),0) cash_in_total,
   COALESCE((SELECT SUM(-l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.type IN ('sale_return','exchange_refund','refund_cash')
    AND l.id>s.ledger_start_id AND (s.ledger_end_id IS NULL OR l.id<=s.ledger_end_id)),0) refund_total,
   COALESCE((SELECT SUM(amount) FROM cash_movements m WHERE m.shift_id=s.id
    AND m.type='CASH_IN'),0) movement_in,
   COALESCE((SELECT SUM(amount) FROM cash_movements m WHERE m.shift_id=s.id
    AND m.type='CASH_OUT'),0) movement_out,
   COALESCE((SELECT SUM(amount) FROM cash_movements m WHERE m.shift_id=s.id
    AND m.type='SAFE_DROP'),0) safe_drop_total,
   COALESCE((SELECT SUM(amount) FROM cash_movements m WHERE m.shift_id=s.id
    AND m.type='ADJUSTMENT'),0) adjustment_total,
   COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.type IN ('sale','exchange_payment','exchange_refund','sale_return')
    AND l.id>s.ledger_start_id AND (s.ledger_end_id IS NULL OR l.id<=s.ledger_end_id)),0) sales_total,
   COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.type='collection'
    AND l.id>s.ledger_start_id AND (s.ledger_end_id IS NULL OR l.id<=s.ledger_end_id)),0) collection_total,
   COALESCE((SELECT SUM(-l.amount) FROM cash_ledger l
    WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
    AND l.created_by=s.user_id AND l.type IN ('expense','salary')
    AND l.id>s.ledger_start_id AND (s.ledger_end_id IS NULL OR l.id<=s.ledger_end_id)),0) expense_total`;
 const blindHide=(req,r)=>{ // cashier cannot see expected before blind close
  if(r.status==='open'&&req.user.role==='staff'
   &&Number(r.user_id)===Number(req.user.id)){r.live_expected_cash=null;r.blind=true;}
  return r;};
 app.get('/cashier-shifts',{preHandler:requirePerm('cashiershift','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'s.branch_id');
   const where=[scope.sql];const args=[...scope.params];
   if(['open','closed'].includes(req.query.status)){
    where.push('s.status=?');args.push(req.query.status);}
   if(id(req.query.user_id)){where.push('s.user_id=?');args.push(id(req.query.user_id));}
   if(clean(req.query.terminal_id,64)){where.push('s.terminal_id=?');
    args.push(clean(req.query.terminal_id,64));}
   if(['none','pending','approved','rejected'].includes(req.query.variance_status)){
    where.push('s.variance_status=?');args.push(req.query.variance_status);}
   if(optDate(req.query.date_from)){where.push('DATE(s.opened_at)>=?');
    args.push(req.query.date_from);}
   if(optDate(req.query.date_to)){where.push('DATE(s.opened_at)<=?');
    args.push(req.query.date_to);}
   const rows=await q(`SELECT s.*,b.name branch_name,u.full_name user_name,
     a.name account_name,${shiftSums} FROM cashier_shifts s
     JOIN branches b ON b.id=s.branch_id JOIN users u ON u.id=s.user_id
     LEFT JOIN accounts a ON a.id=s.account_id
     WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 200`,args);
   for(const r of rows){r.live_expected_cash=
    taka(cents(r.opening_cash)+cents(r.ledger_total));blindHide(req,r);}
   return{data:rows,cashier_shifts:rows,shifts:rows};});
 app.post('/cashier-shifts',{preHandler:requirePerm('cashiershift','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const terminalId=clean(req.body.terminal_id,64);
   const key=idemKey(req.body.idempotency_key);
   let openingC=cents(req.body.opening_cash??0);
   if(openingC<0)throw bad('Opening cash cannot be negative');
   const out=await tx(async conn=>{
    if(key){const dup=await one(
     `SELECT * FROM cashier_shifts WHERE idempotency_key=?`,[key],conn);
     if(dup)return{id:dup.id,branch_id:dup.branch_id,user_id:dup.user_id,
      account_id:dup.account_id,opening_cash:Number(dup.opening_cash),
      terminal_id:dup.terminal_id,status:dup.status,duplicate:true};}
    // Lock own user row + branch row: one OPEN shift per cashier+branch
    // and per branch+terminal, even from two terminals at once.
    await one(`SELECT id FROM users WHERE id=? FOR UPDATE`,[req.user.id],conn);
    await one(`SELECT id FROM branches WHERE id=? FOR UPDATE`,[branchId],conn);
    const open=await one(`SELECT id FROM cashier_shifts
     WHERE user_id=? AND branch_id=? AND status='open' FOR UPDATE`,
     [req.user.id,branchId],conn);
    if(open)throw conflict('A shift is already open for you in this branch');
    if(terminalId){const tOpen=await one(`SELECT id FROM cashier_shifts
      WHERE branch_id=? AND terminal_id=? AND status='open' FOR UPDATE`,
      [branchId,terminalId],conn);
     if(tOpen)throw conflict('A shift is already open on this terminal');}
    let carryFrom=null;
    if(req.body.carry_forward){
     const prev=await one(`SELECT id,counted_cash FROM cashier_shifts
      WHERE branch_id=? AND status='closed'
      ${terminalId?'AND terminal_id=?':''}
      ORDER BY closed_at DESC,id DESC LIMIT 1`,
      terminalId?[branchId,terminalId]:[branchId],conn);
     if(prev){openingC=cents(prev.counted_cash);carryFrom=prev.id;}}
    const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
    const lastLedger=await one(
     `SELECT COALESCE(MAX(id),0) id FROM cash_ledger`,[],conn);
    const r=await q(`INSERT INTO cashier_shifts(branch_id,user_id,account_id,
      opening_cash,status,note,terminal_id,carry_forward_from,idempotency_key,
      ledger_start_id) VALUES(?,?,?,?,?,?,?,?,?,?)`,
     [branchId,req.user.id,accountId,taka(openingC),'open',
      clean(req.body.note,500),terminalId,carryFrom,key,lastLedger.id],conn);
    return{id:r.insertId,branch_id:branchId,user_id:req.user.id,
     account_id:accountId,opening_cash:taka(openingC),terminal_id:terminalId,
     carry_forward_from:carryFrom,status:'open'};});
   await audit(req,'Cashier Shift Open',String(out.id),branchId);
   reply.code(out.duplicate?200:201);return{ok:true,...out};});
 app.post('/cashier-shifts/:id/movements',
  {preHandler:requirePerm('cashiershift','edit')},async(req,reply)=>{
   const sid=reqId(req.params.id,'Cashier shift');
   const type=String(req.body.type||'').toUpperCase();
   if(!['CASH_IN','CASH_OUT','SAFE_DROP','REFUND_CASH'].includes(type))
    throw bad('Movement type must be CASH_IN, CASH_OUT, SAFE_DROP or REFUND_CASH');
   const amountC=cents(req.body.amount);
   if(amountC<=0)throw bad('Movement amount must be greater than zero');
   const reason=clean(req.body.reason,500);
   if(!reason)throw bad('Movement reason is required');
   const key=idemKey(req.body.idempotency_key);
   const out=await tx(async conn=>{
    if(key){const dup=await one(
     `SELECT * FROM cash_movements WHERE idempotency_key=?`,[key],conn);
     if(dup)return{id:dup.id,shift_id:dup.shift_id,type:dup.type,
      amount:Number(dup.amount),duplicate:true};}
    const s=await one(`SELECT * FROM cashier_shifts WHERE id=? FOR UPDATE`,
     [sid],conn);
    if(!s)throw notFound('Cashier shift not found');
    resolveBranch(req,s.branch_id);
    if(s.status!=='open')throw bad('Shift is already closed');
    if(req.user.role==='staff'&&Number(s.user_id)!==Number(req.user.id))
     throw new HttpError(403,'FORBIDDEN','You can only use your own shift');
    const r=await q(`INSERT INTO cash_movements(shift_id,branch_id,type,
      amount,reason,idempotency_key,created_by) VALUES(?,?,?,?,?,?,?)`,
     [sid,s.branch_id,type,taka(amountC),reason,key,req.user.id],conn);
    const signed=type==='CASH_IN'?amountC:-amountC;
    await ledger(conn,{accountId:s.account_id,branchId:s.branch_id,
     type:type.toLowerCase(),amount:taka(signed),refType:'cash_movement',
     refId:r.insertId,userId:s.user_id});
    return{id:r.insertId,shift_id:sid,type,amount:taka(amountC)};});
   await audit(req,'Cash Movement '+type,
    `#${sid} ${out.amount} ${reason}`,null);
   reply.code(out.duplicate?200:201);return{ok:true,...out};});
 app.post('/cashier-shifts/:id/close',
  {preHandler:requirePerm('cashiershift','edit')},async req=>{
   const sid=reqId(req.params.id,'Cashier shift');
   // Denomination count (blind close): counted = sum(denomination x qty).
   let denoms=null,countedC=null;
   if(Array.isArray(req.body.denominations)&&req.body.denominations.length){
    denoms=req.body.denominations.map(d=>{
     const denC=cents(d.denomination),qty=Math.floor(Number(d.qty)||0);
     if(denC<=0||qty<0||qty>100000)throw bad('Invalid denomination count');
     return{denC,qty,amountC:denC*qty};}).filter(d=>d.qty>0);
    countedC=denoms.reduce((a,d)=>a+d.amountC,0);}
   else{
    if(req.body.counted_cash===undefined)throw bad('Counted cash is required');
    countedC=cents(req.body.counted_cash);}
   if(countedC<0)throw bad('Counted cash cannot be negative');
   const out=await tx(async conn=>{
    const s=await one(`SELECT * FROM cashier_shifts WHERE id=? FOR UPDATE`,
     [sid],conn);
    if(!s)throw notFound('Cashier shift not found');
    resolveBranch(req,s.branch_id);
    if(req.user.role==='staff'&&Number(s.user_id)!==Number(req.user.id))
     throw new HttpError(403,'FORBIDDEN','You can only close your own shift');
    if(s.status!=='open')throw bad('Shift is already closed');
    const lastLedger=await one(
     `SELECT COALESCE(MAX(id),0) id FROM cash_ledger`,[],conn);
    const sum=await one(`SELECT COALESCE(SUM(amount),0) total FROM cash_ledger
     WHERE account_id=? AND branch_id=? AND created_by=? AND id>? AND id<=?`,
     [s.account_id,s.branch_id,s.user_id,s.ledger_start_id,lastLedger.id],conn);
    const expectedC=cents(s.opening_cash)+cents(sum.total);
    const diffC=countedC-expectedC;
    const variance=Math.abs(diffC)>VARIANCE_THRESHOLD_C?'pending':'none';
    await q(`UPDATE cashier_shifts SET expected_cash=?,counted_cash=?,
      difference=?,variance_status=?,status='closed',closed_at=NOW(),
      ledger_end_id=?,note=COALESCE(?,note) WHERE id=?`,
     [taka(expectedC),taka(countedC),taka(diffC),variance,lastLedger.id,
      clean(req.body.note,500),sid],conn);
    if(denoms)for(const d of denoms)
     await q(`INSERT INTO cash_shift_denominations(shift_id,denomination,
       qty,amount) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE
       qty=VALUES(qty),amount=VALUES(amount)`,
      [sid,taka(d.denC),d.qty,taka(d.amountC)],conn);
    return{id:sid,branch_id:s.branch_id,status:'closed',
     opening_cash:Number(s.opening_cash),ledger_total:taka(cents(sum.total)),
     expected_cash:taka(expectedC),counted_cash:taka(countedC),
     difference:taka(diffC),variance_status:variance,
     needs_approval:variance==='pending'};});
   await audit(req,'Cashier Shift Close',
    `#${sid} difference ${out.difference}`,out.branch_id);
   return{ok:true,...out};});
 app.post('/cashier-shifts/:id/approve',
  {preHandler:requirePerm('cashiershift','edit')},async req=>{
   if(req.user.role==='staff')
    throw new HttpError(403,'FORBIDDEN','Manager approval is required');
   const sid=reqId(req.params.id,'Cashier shift');
   const decision=req.body.decision==='rejected'?'rejected':'approved';
   const s=await one(`SELECT * FROM cashier_shifts WHERE id=?`,[sid]);
   if(!s)throw notFound('Cashier shift not found');
   resolveBranch(req,s.branch_id);
   if(s.variance_status!=='pending')
    throw bad('This shift has no pending variance');
   await q(`UPDATE cashier_shifts SET variance_status=?,approved_by=?,
     approved_at=NOW() WHERE id=?`,[decision,req.user.id,sid]);
   await audit(req,'Cashier Shift Variance '+decision,String(sid),s.branch_id);
   return{ok:true,id:sid,variance_status:decision};});
 app.post('/cashier-shifts/:id/adjustment',
  {preHandler:requirePerm('cashiershift','edit')},async(req,reply)=>{
   // Audit adjustment on a CLOSED shift: closed totals never mutate; the
   // adjustment is a movement + ledger row, Z-report shows adjusted diff.
   if(req.user.role==='staff')
    throw new HttpError(403,'FORBIDDEN','Manager adjustment is required');
   const sid=reqId(req.params.id,'Cashier shift');
   const amountC=cents(req.body.amount);
   if(!amountC)throw bad('Adjustment amount is required');
   const reason=clean(req.body.reason,500);
   if(!reason)throw bad('Adjustment reason is required');
   const key=idemKey(req.body.idempotency_key);
   const out=await tx(async conn=>{
    if(key){const dup=await one(
     `SELECT * FROM cash_movements WHERE idempotency_key=?`,[key],conn);
     if(dup)return{id:dup.id,shift_id:sid,amount:Number(dup.amount),
      duplicate:true};}
    const s=await one(`SELECT * FROM cashier_shifts WHERE id=? FOR UPDATE`,
     [sid],conn);
    if(!s)throw notFound('Cashier shift not found');
    resolveBranch(req,s.branch_id);
    if(s.status!=='closed')throw bad('Adjustment is only for a closed shift');
    const r=await q(`INSERT INTO cash_movements(shift_id,branch_id,type,
      amount,reason,idempotency_key,created_by) VALUES(?,?,'ADJUSTMENT',?,?,?,?)`,
     [sid,s.branch_id,taka(amountC),reason,key,req.user.id],conn);
    await ledger(conn,{accountId:s.account_id,branchId:s.branch_id,
     type:'shift_adjustment',amount:taka(amountC),refType:'cash_movement',
     refId:r.insertId,userId:s.user_id});
    return{id:r.insertId,shift_id:sid,amount:taka(amountC)};});
   await audit(req,'Cashier Shift Adjustment',`#${sid} ${out.amount} ${reason}`,null);
   reply.code(out.duplicate?200:201);return{ok:true,...out};});
 app.get('/cashier-shifts/:id/z-report',
  {preHandler:requirePerm('cashiershift','view')},async req=>{
   const sid=reqId(req.params.id,'Cashier shift');
   const rows=await q(`SELECT s.*,b.name branch_name,u.full_name user_name,
     a.name account_name,${shiftSums} FROM cashier_shifts s
     JOIN branches b ON b.id=s.branch_id JOIN users u ON u.id=s.user_id
     LEFT JOIN accounts a ON a.id=s.account_id WHERE s.id=?`,[sid]);
   const s=rows[0];if(!s)throw notFound('Cashier shift not found');
   resolveBranch(req,s.branch_id);
   s.live_expected_cash=taka(cents(s.opening_cash)+cents(s.ledger_total));
   blindHide(req,s);
   const movements=await q(`SELECT m.*,u.full_name created_by_name
     FROM cash_movements m LEFT JOIN users u ON u.id=m.created_by
     WHERE m.shift_id=? ORDER BY m.id`,[sid]);
   const denominations=await q(`SELECT * FROM cash_shift_denominations
     WHERE shift_id=? ORDER BY denomination DESC`,[sid]);
   const adjustedDiff=s.difference==null?null:
    taka(cents(s.difference)+cents(s.adjustment_total));
   return{ok:true,shift:s,movements,denominations,
    summary:{opening_cash:Number(s.opening_cash),
     cash_sales:taka(cents(s.cash_in_total)),
     refunds:taka(cents(s.refund_total)),
     movement_in:Number(s.movement_in),movement_out:Number(s.movement_out),
     safe_drops:Number(s.safe_drop_total),
     expected_cash:s.status==='closed'?Number(s.expected_cash):s.live_expected_cash,
     counted_cash:s.counted_cash==null?null:Number(s.counted_cash),
     difference:s.difference==null?null:Number(s.difference),
     adjustment_total:Number(s.adjustment_total),
     adjusted_difference:adjustedDiff,
     variance_status:s.variance_status}};});

 // ---------- HRM: employees / attendance / salary ----------
 app.get('/employees',{preHandler:requirePerm('employees','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'e.branch_id');
  const rows=await q(`SELECT e.*,b.name branch_name FROM employees e
   JOIN branches b ON b.id=e.branch_id WHERE ${scope.sql}
   ORDER BY e.id DESC LIMIT 200`,scope.params);
  return{data:rows,employees:rows};});
 const empFields=(b,cur={})=>({
  name:b.name!==undefined?reqStr(b.name,'Employee name',120):cur.name,
  phone:b.phone!==undefined?clean(b.phone,30):(cur.phone??null),
  email:b.email!==undefined?clean(b.email,160):(cur.email??null),
  designation:b.designation!==undefined?clean(b.designation,80):(cur.designation??null),
  department:b.department!==undefined?clean(b.department,80):(cur.department??null),
  salary:b.salary!==undefined?taka(Math.max(0,cents(b.salary))):(cur.salary??0),
  join_date:b.join_date!==undefined?optDate(b.join_date):(cur.join_date??null),
  status:statusOf(b.status,['active','inactive'],cur.status||'active')});
 app.post('/employees',{preHandler:requirePerm('employees','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const f=empFields(req.body);
   const r=await q(`INSERT INTO employees(branch_id,name,phone,email,designation,
     department,salary,join_date,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [branchId,f.name,f.phone,f.email,f.designation,f.department,f.salary,
     f.join_date,f.status,req.user.id]);
   await audit(req,'Employee Create',f.name,branchId);
   reply.code(201);return{id:r.insertId,branch_id:branchId,...f};});
 app.put('/employees/:id',{preHandler:requirePerm('employees','edit')},async req=>{
  const eid=reqId(req.params.id,'Employee');
  const e=await one(`SELECT * FROM employees WHERE id=?`,[eid]);
  if(!e)throw notFound('Employee not found');resolveBranch(req,e.branch_id);
  const branchId=req.body.branch_id!==undefined
   ?resolveBranch(req,req.body.branch_id,{required:true}):e.branch_id;
  const f=empFields(req.body,e);
  await q(`UPDATE employees SET branch_id=?,name=?,phone=?,email=?,designation=?,
   department=?,salary=?,join_date=?,status=? WHERE id=?`,
   [branchId,f.name,f.phone,f.email,f.designation,f.department,f.salary,
    f.join_date,f.status,eid]);
  await audit(req,'Employee Update',f.name,branchId);return{ok:true,id:eid,...f};});
 app.delete('/employees/:id',{preHandler:requirePerm('employees','delete')},
  async req=>{const eid=reqId(req.params.id,'Employee');
   const e=await one(`SELECT * FROM employees WHERE id=?`,[eid]);
   if(!e)throw notFound('Employee not found');resolveBranch(req,e.branch_id);
   await q(`UPDATE employees SET status='inactive' WHERE id=?`,[eid]);
   await audit(req,'Employee Delete',e.name,e.branch_id);
   return{ok:true,id:eid,status:'inactive'};});
 app.patch('/employees/:id/status',
  {preHandler:requireAnyPerm([['employees','edit'],['employees','delete']])},
  async req=>statusToggle(req,'employees','Employee'));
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
   WHERE ${where.join(' AND ')} ORDER BY a.att_date DESC,a.id DESC LIMIT 200`,args);
  return{data:rows,attendance:rows};});
 app.post('/attendance',
  {preHandler:requireAnyPerm([['attendance','create'],['attendance','edit']])},
  async(req,reply)=>{
   const records=Array.isArray(req.body.records)?req.body.records
    :Array.isArray(req.body.attendance)?req.body.attendance:[req.body];
   if(!records.length)throw bad('Attendance records required');
   const saved=await tx(async conn=>{
    const out=[];
    for(const rec of records){
     const employeeId=reqId(rec.employee_id,'Employee');
     const attDate=optDate(rec.att_date||rec.date)||today();
     const status=statusOf(rec.status,['present','absent','leave'],null);
     if(!status)throw bad('Attendance status must be present, absent or leave');
     const emp=await one(`SELECT * FROM employees WHERE id=?`,[employeeId],conn);
     if(!emp)throw bad('Employee not found');
     assertBranchAccess(req,emp.branch_id);
     await q(`INSERT INTO employee_attendance(employee_id,branch_id,att_date,status,note)
      VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE branch_id=VALUES(branch_id),
      status=VALUES(status),note=VALUES(note)`,
      [employeeId,emp.branch_id,attDate,status,clean(rec.note)],conn);
     out.push({employee_id:employeeId,branch_id:emp.branch_id,
      att_date:attDate,status});}
    return out;});
   await audit(req,'Attendance Save',`${saved.length} record(s)`,
    saved[0]?.branch_id);
   reply.code(201);return{ok:true,data:saved,attendance:saved};});
 app.get('/salary-payments',{preHandler:requirePerm('salary','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'sp.branch_id');
  const rows=await q(`SELECT sp.*,e.name employee_name,b.name branch_name,
    a.name account_name,u.full_name created_by_name FROM salary_payments sp
    JOIN employees e ON e.id=sp.employee_id JOIN branches b ON b.id=sp.branch_id
    LEFT JOIN accounts a ON a.id=sp.account_id
    LEFT JOIN users u ON u.id=sp.created_by
    WHERE ${scope.sql} ORDER BY sp.id DESC LIMIT 200`,scope.params);
  return{data:rows,salary_payments:rows};});
 app.post('/salary-payments',{preHandler:requirePerm('salary','create')},
  async(req,reply)=>{
   const employeeId=reqId(req.body.employee_id,'Employee');
   const amountC=cents(req.body.amount);
   if(amountC<=0)throw bad('Salary amount required');
   const monthLabel=reqStr(req.body.month_label||req.body.month,'Month',40);
   const payDate=optDate(req.body.payment_date||req.body.date)||today();
   const out=await tx(async conn=>{
    const emp=await one(`SELECT * FROM employees WHERE id=? FOR UPDATE`,
     [employeeId],conn);
    if(!emp)throw bad('Employee not found');
    assertBranchAccess(req,emp.branch_id);
    if(req.body.branch_id!==undefined&&id(req.body.branch_id)!==Number(emp.branch_id))
     throw bad('Employee does not belong to this branch');
    const branchId=emp.branch_id;
    const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
    const r=await q(`INSERT INTO salary_payments(employee_id,branch_id,account_id,
      month_label,amount,payment_date,note,created_by) VALUES(?,?,?,?,?,?,?,?)`,
     [employeeId,branchId,accountId,monthLabel,taka(amountC),payDate,
      clean(req.body.note,500),req.user.id],conn);
    // Expense row (dashboard/report sync) + ONE ledger row (account sync).
    await q(`INSERT INTO expenses(branch_id,account_id,title,category,subcategory,
      amount,expense_date,created_by) VALUES(?,?,?,?,?,?,?,?)`,
     [branchId,accountId,`Salary - ${emp.name} (${monthLabel})`,'Salary',null,
      taka(amountC),payDate,req.user.id],conn);
    await ledger(conn,{accountId,branchId,type:'salary',amount:-taka(amountC),
     refType:'salary_payment',refId:r.insertId,date:payDate,userId:req.user.id});
    return{id:r.insertId,employee_id:employeeId,employee_name:emp.name,
     branch_id:branchId,account_id:accountId,month_label:monthLabel,
     amount:taka(amountC),payment_date:payDate};});
   await audit(req,'Salary Payment',
    `${out.employee_name} ${monthLabel} ${out.amount}`,out.branch_id);
   reply.code(201);return{ok:true,...out};});

 // ---------- Advance bookings ----------
 app.get('/advance-bookings',{preHandler:requirePerm('advancebooking','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'ab.branch_id');
   const where=[scope.sql];const args=[...scope.params];
   if(['booked','converted','cancelled'].includes(req.query.status)){
    where.push('ab.status=?');args.push(req.query.status);}
   const rows=await q(`SELECT ab.*,b.name branch_name,u.full_name created_by_name,
     i.invoice_no FROM advance_bookings ab JOIN branches b ON b.id=ab.branch_id
     LEFT JOIN users u ON u.id=ab.created_by
     LEFT JOIN invoices i ON i.id=ab.invoice_id
     WHERE ${where.join(' AND ')} ORDER BY ab.id DESC LIMIT 200`,args);
   if(rows.length){const items=await q(`SELECT * FROM advance_booking_items
     WHERE booking_id IN (${rows.map(()=>'?').join(',')}) ORDER BY id`,
     rows.map(r=>r.id));attach(rows,items,'booking_id');}
   return{data:rows,advance_bookings:rows,bookings:rows};});
 app.post('/advance-bookings',{preHandler:requirePerm('advancebooking','create')},
  async(req,reply)=>{
   const branchId=resolveBranch(req,req.body.branch_id,{required:true});
   const lines=mergeItems(req.body.items);
   const advanceC=cents(req.body.advance??0);
   if(advanceC<0)throw bad('Advance cannot be negative');
   const out=await tx(async conn=>{
    let customer=null;
    if(req.body.customer_id){customer=await one(
      `SELECT * FROM customers WHERE id=? AND status='active'`,
      [req.body.customer_id],conn);
     if(!customer)throw bad('Selected customer not found');}
    const customerName=customer?.name||reqStr(req.body.customer_name,'Customer name',120);
    let totalC=0;const named=[];
    for(const l of lines){
     const row=await one(`SELECT p.*,bs.discount branch_discount FROM products p
       LEFT JOIN branch_stock bs ON bs.product_id=p.id AND bs.branch_id=?
       WHERE p.id=? AND p.status='active'`,[branchId,l.product_id],conn);
     if(!row)throw bad('A product is not available in this branch');
     const rateC=l.rate!==undefined?cents(l.rate)
      :cents(row.sell_price)-cents(row.branch_discount||0);
     if(rateC<cents(row.buy_price))
      throw bad(`Rate for ${row.name} cannot take price below Purchase Price`);
     const lineC=Math.round(rateC*l.qty);totalC+=lineC;
     named.push({product_id:l.product_id,product_name:row.name,
      rate:taka(rateC),qty:l.qty,line_total:taka(lineC)});}
    if(totalC<=0)throw bad('Booking total required');
    if(advanceC>totalC)throw bad('Advance cannot exceed booking total');
    const accountId=await resolveAccountId(conn,req.body.account_id,branchId);
    const r=await q(`INSERT INTO advance_bookings(booking_no,branch_id,customer_id,
      customer_name,phone,total,advance,due,delivery_date,status,account_id,note,
      reserve_stock,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
     [`TMP-${crypto.randomBytes(10).toString('hex')}`,branchId,customer?.id||null,
      customerName,customer?.mobile||clean(req.body.phone,30),taka(totalC),
      taka(advanceC),taka(totalC-advanceC),optDate(req.body.delivery_date),
      'booked',accountId,clean(req.body.note,500),
      req.body.reserve_stock?1:0,req.user.id],conn);
    const bookingNo=`BKG-${1000+r.insertId}`;
    await q(`UPDATE advance_bookings SET booking_no=? WHERE id=?`,
     [bookingNo,r.insertId],conn);
    for(const l of named)await q(`INSERT INTO advance_booking_items
      (booking_id,product_id,product_name,rate,qty,line_total) VALUES(?,?,?,?,?,?)`,
     [r.insertId,l.product_id,l.product_name,l.rate,l.qty,l.line_total],conn);
    await ledger(conn,{accountId,branchId,type:'advance_booking',
     amount:taka(advanceC),refType:'advance_booking',refId:r.insertId,
     userId:req.user.id});
    return{id:r.insertId,booking_no:bookingNo,branch_id:branchId,
     customer_id:customer?.id||null,customer_name:customerName,
     total:taka(totalC),advance:taka(advanceC),due:taka(totalC-advanceC),
     status:'booked',account_id:accountId,items:named};});
   await audit(req,'Advance Booking',out.booking_no,branchId);
   reply.code(201);return{ok:true,...out};});
 app.post('/advance-bookings/:id/convert',
  {preHandler:requirePerm('advancebooking','edit')},async req=>{
   const bid=reqId(req.params.id,'Advance booking');
   const extraInC=cents(req.body.payment??req.body.extra_payment??
    req.body.extra??0);
   if(extraInC<0)throw bad('Payment cannot be negative');
   const out=await tx(async conn=>{
    const bk=await one(`SELECT * FROM advance_bookings WHERE id=? FOR UPDATE`,
     [bid],conn);
    if(!bk)throw notFound('Advance booking not found');
    resolveBranch(req,bk.branch_id);
    if(bk.status!=='booked')throw bad('Only booked booking can be converted');
    const items=await q(`SELECT * FROM advance_booking_items WHERE booking_id=?
     ORDER BY product_id`,[bid],conn);
    if(!items.length)throw bad('Booking has no items');
    const totalC=cents(bk.total),advanceC=cents(bk.advance);
    const paymentC=Math.min(totalC,advanceC+extraInC);
    const extraC=paymentC-advanceC; // only this hits the ledger now
    const dueC=totalC-paymentC;
    if(dueC>0&&!bk.customer_id)
     throw bad('Walking customer cannot keep due — take full payment');
    let costC=0;const lines=[];
    for(const it of items){
     const row=await one(`SELECT p.buy_price,p.sell_price,bs.qty FROM products p
       LEFT JOIN branch_stock bs ON bs.product_id=p.id AND bs.branch_id=?
       WHERE p.id=? FOR UPDATE`,[bk.branch_id,it.product_id],conn);
     const avail=Number(row?.qty||0);
     if(avail<Number(it.qty)-0.0001)
      throw new HttpError(400,avail<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
       `Not enough stock for ${it.product_name} — available ${avail}, requested ${Number(it.qty)}`,
       {product_id:it.product_id,product_name:it.product_name,
        available:avail,requested:Number(it.qty)});
     costC+=Math.round(cents(row.buy_price)*Number(it.qty));
     lines.push({...it,buy_price:Number(row.buy_price)});}
    for(const l of lines)await q(
     `UPDATE branch_stock SET qty=qty-? WHERE branch_id=? AND product_id=?`,
     [l.qty,bk.branch_id,l.product_id],conn);
    const accountId=id(req.body.account_id)
     ?await resolveAccountId(conn,req.body.account_id,bk.branch_id)
     :await ledgerAccountId(conn,bk.account_id,bk.branch_id);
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
      accountId,taka(totalC),0,0,0,taka(totalC),taka(costC),taka(paymentC),
      taka(dueC),taka(extraC),0,0,0,previousDue,'cash','Advance Booking',
      `Advance booking ${bk.booking_no}`,null,saleDate,'completed'],conn);
    const invoiceNo=`INV-${1000+r.insertId}`;
    await q(`UPDATE invoices SET invoice_no=? WHERE id=?`,[invoiceNo,r.insertId],conn);
    for(const l of lines)await q(`INSERT INTO invoice_items(invoice_id,product_id,
      product_name,description,rate,discount,price,buy_price,qty,line_total)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
     [r.insertId,l.product_id,l.product_name,null,l.rate,0,l.rate,l.buy_price,
      l.qty,l.line_total],conn);
    await ledger(conn,{accountId,branchId:bk.branch_id,type:'sale',
     amount:taka(extraC),refType:'invoice',refId:r.insertId,date:saleDate,
     userId:req.user.id});
    await q(`UPDATE advance_bookings SET status='converted',invoice_id=?,due=?
     WHERE id=?`,[r.insertId,taka(dueC),bid],conn);
    return{id:bid,booking_no:bk.booking_no,status:'converted',
     invoice_id:r.insertId,invoice_no:invoiceNo,branch_id:bk.branch_id,
     total:taka(totalC),advance:taka(advanceC),extra_paid:taka(extraC),
     payment:taka(paymentC),due:taka(dueC)};});
   await audit(req,'Advance Booking Convert',
    `${out.booking_no} -> ${out.invoice_no}`,out.branch_id);
   return{ok:true,...out};});
 app.post('/advance-bookings/:id/cancel',
  {preHandler:requirePerm('advancebooking','edit')},async req=>{
   const bid=reqId(req.params.id,'Advance booking');
   const out=await tx(async conn=>{
    const bk=await one(`SELECT * FROM advance_bookings WHERE id=? FOR UPDATE`,
     [bid],conn);
    if(!bk)throw notFound('Advance booking not found');
    resolveBranch(req,bk.branch_id);
    if(bk.status!=='booked')throw bad('Only booked booking can be cancelled');
    const accountId=id(req.body.account_id)
     ?await resolveAccountId(conn,req.body.account_id,bk.branch_id)
     :await ledgerAccountId(conn,bk.account_id,bk.branch_id);
    await ledger(conn,{accountId,branchId:bk.branch_id,type:'advance_refund',
     amount:-Number(bk.advance),refType:'advance_booking',refId:bid,
     userId:req.user.id});
    await q(`UPDATE advance_bookings SET status='cancelled',due=0 WHERE id=?`,
     [bid],conn);
    return{id:bid,booking_no:bk.booking_no,status:'cancelled',
     refund:Number(bk.advance),branch_id:bk.branch_id};});
   await audit(req,'Advance Booking Cancel',out.booking_no,out.branch_id);
   return{ok:true,...out};});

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
};
