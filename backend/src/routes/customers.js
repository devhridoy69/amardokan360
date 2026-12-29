'use strict';
const {q,one,tx}=require('../db');
const {requireAuth,requirePerm,resolveBranch,branchScope,entityScope,
 assertEntityBranch,newEntityBranch,entityBranchUpdate}=require('../middleware');
const {reqStr,clean,reqId,id,notFound,bad,forbidden,audit,conflict,like,paging,pageOut,customerDue,supplierDue}=require('../helpers');
const {openingDueChange,openingDueCreate,recordDueAdjustment}=require('../due-adjustment');
const {assertEntityEditable}=require('../branch-scope');
const {can}=require('../permissions');
// Unique auto-generated customer ID shown everywhere (same-name
// customers stay separate people): derived from the immutable row id,
// no extra column/migration needed.
const customerCode=id=>'CUS-'+String(Number(id)||0).padStart(6,'0');
const withCode=c=>c?{...c,customer_code:customerCode(c.id),
 unique_id:customerCode(c.id)}:c;
// Cost mask: invoice cost_total only with cost permission.
const canSeeCost=req=>req.user.role==='superadmin'
 ||can(req.user,'costprice','view');
const maskInvoiceCost=(req,rows)=>{if(canSeeCost(req))return rows;
 for(const r of rows||[])if(r&&'cost_total'in r)r.cost_total=0;return rows;};
// Due shown to a branch user counts only invoices of branches they
// can access — another branch's due on a global customer never leaks.
// Branch-separated due: invoice due counts only accessible branches,
// and a GLOBAL customer's opening due counts only in Admin's
// all-branch view — never in both Branch A and Branch B (count once,
// no cross-branch leak). A branch customer's opening due is theirs.
const openingScoped=(req,alias)=>{
 const adminAll=['admin','superadmin'].includes(req.user.role)&&!req.branchId;
 return adminAll?`${alias}.opening_due`
  :`(CASE WHEN ${alias}.branch_id IS NULL THEN 0 ELSE ${alias}.opening_due END)`;};
const dueSelect=req=>{const sc=branchScope(req,'i.branch_id');
 return{sql:`${openingScoped(req,'c')}+COALESCE((SELECT SUM(i.due) FROM invoices i
  WHERE i.customer_id=c.id AND i.status='completed' AND ${sc.sql}),0) previous_due`,
  params:sc.params};};
// Raw opening_due of a global party is likewise hidden from branch
// users (it is not their branch's due).
const scopeOpening=(req,row)=>{if(row&&row.branch_id==null
  &&!(['admin','superadmin'].includes(req.user.role)&&!req.branchId))
  row.opening_due=0;return row;};
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/customers',{preHandler:requirePerm('customerlist','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const p=paging(req.query);const esc=entityScope(req,'c.branch_id');
  const where=[`c.status='active'`,esc.sql];const args=[...esc.params];
  if(req.query.search){where.push('(c.name LIKE ? OR c.mobile LIKE ? OR c.group_name LIKE ? OR c.id=?)');
   const l=like(req.query.search);
   const codeId=/^(?:cus-?)?0*(\d+)$/i.test(String(req.query.search).trim())
    ?Number(String(req.query.search).trim().replace(/^cus-?0*/i,'')):0;
   args.push(l,l,l,codeId);}
  if(req.query.group){where.push('c.group_name=?');args.push(req.query.group);}
  const total=(await one(`SELECT COUNT(*) c FROM customers c WHERE ${where.join(' AND ')}`,args)).c;
  const due=dueSelect(req);
  const customers=await q(`SELECT c.*,${due.sql} FROM customers c
   WHERE ${where.join(' AND ')} ORDER BY c.name LIMIT ? OFFSET ?`,
   [...due.params,...args,p.limit,p.offset]);
  customers.forEach(c=>{scopeOpening(req,c);Object.assign(c,withCode(c));});
  return{customers,...pageOut(customers,total,p),data:undefined};});
 app.get('/customers/:id',{preHandler:requirePerm('customerlist','view')},async req=>{
  const due=dueSelect(req);
  const customer=await one(`SELECT c.*,${due.sql} FROM customers c WHERE c.id=?`,
   [...due.params,reqId(req.params.id,'Customer')]);
  if(!customer)throw notFound('Customer not found');
  assertEntityBranch(req,customer.branch_id,'Customer');
  return{customer:withCode(scopeOpening(req,customer))};});
 // Full individual report: profile, summary, ledger, invoices, collections
 app.get('/customers/:id/report',{preHandler:requirePerm('customerdue','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const cid=reqId(req.params.id,'Customer');
  const due=dueSelect(req);
  const customer=await one(`SELECT c.*,${due.sql} FROM customers c WHERE c.id=?`,
   [...due.params,cid]);
  if(!customer)throw notFound('Customer not found');
  assertEntityBranch(req,customer.branch_id,'Customer');
  const scope=branchScope(req,'branch_id');
  const invoices=await q(`SELECT * FROM invoices WHERE customer_id=? AND status!='deleted'
   AND ${scope.sql} ORDER BY sale_date,id`,[cid,...scope.params]);
  const collections=await q(`SELECT * FROM collections WHERE customer_id=? AND ${scope.sql}
   ORDER BY collection_date,id`,[cid,...scope.params]);
  return{customer:withCode(scopeOpening(req,customer)),
   current_due:Number(customer.previous_due)||0,
   invoices:maskInvoiceCost(req,invoices),collections};});
 const cbody={type:'object',additionalProperties:true,properties:{
  name:{type:'string',minLength:1,maxLength:120},mobile:{type:['string','null'],maxLength:30},
  email:{type:['string','null'],maxLength:160},address:{type:['string','null'],maxLength:255},
  group_name:{type:'string',maxLength:80},opening_due:{type:'number',minimum:0},
  adjustment_cause:{type:['string','null'],maxLength:500},
  branch_id:{type:['integer','null']}}};
 // Duplicate checks only look at records the user can see (own
 // branch + global) — another branch's customer is never revealed
 // by a "already exists" conflict.
 const visibleDup=async(req,table,nameCol,name,mobile,excludeId,conn)=>{
  const esc=entityScope(req,'branch_id');
  return one(`SELECT id FROM ${table} WHERE status='active'
    AND ${esc.sql}${excludeId?' AND id!=?':''}
    AND LOWER(TRIM(${nameCol}))=LOWER(TRIM(?))
    AND COALESCE(mobile,'')=COALESCE(?,'')`,
   [...esc.params,...(excludeId?[excludeId]:[]),name,mobile],conn);};
 app.post('/customers',{preHandler:requirePerm('newcustomer','create'),schema:{body:cbody}},
  async(req,reply)=>{const b=req.body;
   // Branch user's new customer belongs to their branch (never
   // silently global); Admin without a branch creates a global one.
   const branchId=newEntityBranch(req,b.branch_id,'Customer');
   if(b.mobile){const esc=entityScope(req,'branch_id');
    const dup=await one(`SELECT id FROM customers WHERE mobile=?
      AND status='active' AND ${esc.sql}`,[clean(b.mobile,30),...esc.params]);
    if(dup)throw conflict('Customer with this mobile already exists');}
   // Same name + same phone (both empty counts) is the same customer —
   // a re-submit / sync retry must never create a duplicate row.
   const dupName=await visibleDup(req,'customers','name',
    clean(b.name,120),clean(b.mobile,30));
   if(dupName)throw conflict('Customer already exists with this name and phone');
   const dueChange=openingDueCreate(req,b.opening_due||0,'Customer');
   const name=reqStr(b.name,'Customer name',120);
   const r=await tx(async conn=>{
    const ins=await q(`INSERT INTO customers(name,mobile,email,address,group_name,opening_due,branch_id)
     VALUES(?,?,?,?,?,?,?)`,[name,clean(b.mobile,30),clean(b.email,160),
     clean(b.address),clean(b.group_name,80)||'General',
     dueChange?dueChange.newDue:0,branchId],conn);
    await recordDueAdjustment(conn,req,{partyType:'customer',
     partyId:ins.insertId,partyName:name,branchId,change:dueChange});
    return ins;});
   await audit(req,'Customer Create',b.name,branchId);reply.code(201);
   return{customer:{id:r.insertId,customer_code:customerCode(r.insertId),
    unique_id:customerCode(r.insertId),branch_id:branchId,
    name,mobile:clean(b.mobile,30),
    address:clean(b.address),points:0,
    previous_due:dueChange?dueChange.newDue:0}};});
 app.put('/customers/:id',{preHandler:requirePerm('newcustomer','edit'),schema:{body:cbody}},async req=>{
  const cid=reqId(req.params.id,'Customer');const b=req.body;
  const out=await tx(async conn=>{
   const cur=await one(`SELECT * FROM customers WHERE id=? FOR UPDATE`,[cid],conn);
   if(!cur)throw notFound('Customer not found');
   assertEntityEditable(req,cur.branch_id,'Customer');
   const dupName=await visibleDup(req,'customers','name',
    clean(b.name,120)||cur.name,
    b.mobile!==undefined?clean(b.mobile,30):cur.mobile,cid,conn);
   if(dupName)throw conflict('Customer already exists with this name and phone');
   // Branch assignment changes (claim a global customer for one
   // branch, move branch, make global) are Admin only.
   const branchId=entityBranchUpdate(req,cur.branch_id,b.branch_id,'Customer');
   // Previous Due never moves by a plain edit: collection is the way
   // down; a direct change is Admin + Adjustment Cause + audit row.
   const change=openingDueChange(req,cur.opening_due,b.opening_due,'Customer');
   const name=clean(b.name,120)||cur.name;
   await q(`UPDATE customers SET name=?,mobile=?,email=?,address=?,group_name=?,opening_due=?,branch_id=?
    WHERE id=?`,[name,b.mobile!==undefined?clean(b.mobile,30):cur.mobile,
    b.email!==undefined?clean(b.email,160):cur.email,
    b.address!==undefined?clean(b.address):cur.address,
    clean(b.group_name,80)||cur.group_name,
    change?change.newDue:cur.opening_due,branchId,cid],conn);
   await recordDueAdjustment(conn,req,{partyType:'customer',partyId:cid,
    partyName:name,branchId,change});
   return{branchId,name,change};});
  await audit(req,'Customer Update',out.name,out.branchId);
  if(out.change)await audit(req,'Customer Previous Due Adjustment',
   `${out.name} ${out.change.oldDue.toFixed(2)} -> ${out.change.newDue.toFixed(2)} — Cause: ${out.change.cause}`,
   out.branchId);
  return{ok:true,opening_due:out.change?out.change.newDue:undefined};});
 app.delete('/customers/:id',{preHandler:requirePerm('newcustomer','delete')},async req=>{
  const cid=reqId(req.params.id,'Customer');
  const cur=await one(`SELECT id,status,branch_id FROM customers WHERE id=?`,[cid]);
  if(!cur)throw notFound('Customer not found');
  assertEntityEditable(req,cur.branch_id,'Customer');
  const due=await customerDue(cid);
  if(due>0)throw bad(`Customer has due ৳${due.toFixed(2)} — collect the due first, then delete`);
  await q(`UPDATE customers SET status='inactive' WHERE id=?`,[cid]);
  await audit(req,'Customer Delete',String(cid),cur.branch_id);return{ok:true};});
 app.get('/customer-groups',{preHandler:requirePerm('newgroup','view')},
  async()=>({data:await q(`SELECT * FROM customer_groups ORDER BY name`)}));
 app.post('/customer-groups',{preHandler:requirePerm('newgroup','create')},async(req,reply)=>{
  try{const r=await q(`INSERT INTO customer_groups(name) VALUES(?)`,[reqStr(req.body.name,'Category name',80)]);
   reply.code(201);return{id:r.insertId};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Category already exists');throw e;}});
 app.put('/customer-groups/:id',{preHandler:requirePerm('newgroup','edit')},async req=>{
  const g=await one(`SELECT name FROM customer_groups WHERE id=?`,[reqId(req.params.id,'Category')]);
  if(!g)throw notFound('Category not found');
  const name=reqStr(req.body.name,'Category name',80);
  try{await tx(async conn=>{
   await q(`UPDATE customer_groups SET name=? WHERE id=?`,[name,req.params.id],conn);
   await q(`UPDATE customers SET group_name=? WHERE group_name=?`,[name,g.name],conn);});}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Category already exists');throw e;}
  await audit(req,'Customer Category Update',`${g.name} -> ${name}`);
  return{ok:true,name};});
 app.delete('/customer-groups/:id',{preHandler:requirePerm('newgroup','delete')},async req=>{
  if(!['admin','superadmin'].includes(req.user.role))
   throw forbidden('Customer category is a global record — only Admin can delete it');
  const g=await one(`SELECT name FROM customer_groups WHERE id=?`,[reqId(req.params.id,'Category')]);
  if(g&&g.name!=='Other'){await q(`INSERT IGNORE INTO customer_groups(name) VALUES('Other')`);
   const esc=entityScope(req,'branch_id');
   await q(`UPDATE customers SET group_name='Other'
     WHERE group_name=? AND ${esc.sql}`,[g.name,...esc.params]);}
  await q(`DELETE FROM customer_groups WHERE id=?`,[req.params.id]);return{ok:true};});
 app.get('/reports/customer-due',{preHandler:requirePerm('customerdue','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const esc=entityScope(req,'c.branch_id');const due=dueSelect(req);
  const rows=await q(`SELECT c.id,c.name,c.mobile,c.address,c.group_name,${due.sql}
   FROM customers c WHERE c.status='active' AND ${esc.sql}
   ORDER BY previous_due DESC`,[...due.params,...esc.params]);
  rows.forEach(r=>Object.assign(r,withCode(r)));
  const data=rows.filter(r=>Number(r.previous_due)>0);
  return{data,total_due:data.reduce((s,r)=>s+Number(r.previous_due),0)};});
 // Suppliers
 const sDue=req=>{const sc=branchScope(req,'p.branch_id');
  return{sql:`${openingScoped(req,'s')}+COALESCE((SELECT SUM(p.due) FROM purchases p
   WHERE p.supplier_id=s.id AND p.status='completed' AND ${sc.sql}),0) total_due`,
   params:sc.params};};
 app.get('/suppliers',{preHandler:requirePerm('supplier','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const p=paging(req.query);const esc=entityScope(req,'s.branch_id');
  const where=[`s.status='active'`,esc.sql];const args=[...esc.params];
  if(req.query.search){where.push('(s.company_name LIKE ? OR s.mobile LIKE ? OR s.proprietor_name LIKE ?)');
   const l=like(req.query.search);args.push(l,l,l);}
  const total=(await one(`SELECT COUNT(*) c FROM suppliers s WHERE ${where.join(' AND ')}`,args)).c;
  const due=sDue(req);
  const rows=await q(`SELECT s.*,${due.sql} FROM suppliers s WHERE ${where.join(' AND ')}
   ORDER BY s.company_name LIMIT ? OFFSET ?`,[...due.params,...args,p.limit,p.offset]);
  rows.forEach(r=>scopeOpening(req,r));
  return{...pageOut(rows,total,p),suppliers:rows};});
 app.get('/suppliers/:id/report',{preHandler:requirePerm('supplierstatement','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const sid=reqId(req.params.id,'Supplier');const due=sDue(req);
  const supplier=await one(`SELECT s.*,${due.sql} FROM suppliers s WHERE s.id=?`,
   [...due.params,sid]);
  if(!supplier)throw notFound('Supplier not found');
  assertEntityBranch(req,supplier.branch_id,'Supplier');
  const scope=branchScope(req,'branch_id');
  const purchases=await q(`SELECT * FROM purchases WHERE supplier_id=?
   AND status!='deleted' AND ${scope.sql} ORDER BY purchase_date,id`,
   [sid,...scope.params]);
  const payments=await q(`SELECT * FROM supplier_payments WHERE supplier_id=?
   AND ${scope.sql} ORDER BY payment_date,id`,[sid,...scope.params]);
  return{supplier:scopeOpening(req,supplier),current_due:Number(supplier.total_due)||0,purchases,payments};});
 const sbody={type:'object',additionalProperties:true,properties:{
  company_name:{type:'string',minLength:1,maxLength:160},
  proprietor_name:{type:['string','null'],maxLength:120},
  mobile:{type:['string','null'],maxLength:30},email:{type:['string','null'],maxLength:160},
  address:{type:['string','null'],maxLength:255},group_name:{type:'string',maxLength:80},
  opening_due:{type:'number',minimum:0},
  adjustment_cause:{type:['string','null'],maxLength:500},
  branch_id:{type:['integer','null']}}};
 app.post('/suppliers',{preHandler:requirePerm('supplier','create'),schema:{body:sbody}},
  async(req,reply)=>{const b=req.body;
   // Branch user's new supplier belongs to their branch; Admin
   // without a branch creates a global supplier (existing rows are
   // global until Admin assigns them).
   const branchId=newEntityBranch(req,b.branch_id,'Supplier');
   const dupName=await visibleDup(req,'suppliers','company_name',
    clean(b.company_name,160),clean(b.mobile,30));
   if(dupName)throw conflict('Supplier already exists with this name and phone');
   const dueChange=openingDueCreate(req,b.opening_due||0,'Supplier');
   const name=reqStr(b.company_name,'Company name',160);
   const r=await tx(async conn=>{
    const ins=await q(`INSERT INTO suppliers(company_name,proprietor_name,mobile,email,address,group_name,opening_due,branch_id)
     VALUES(?,?,?,?,?,?,?,?)`,[name,clean(b.proprietor_name,120),
     clean(b.mobile,30),clean(b.email,160),clean(b.address),clean(b.group_name,80)||'General',
     dueChange?dueChange.newDue:0,branchId],conn);
    await recordDueAdjustment(conn,req,{partyType:'supplier',
     partyId:ins.insertId,partyName:name,branchId,change:dueChange});
    return ins;});
   await audit(req,'Supplier Create',b.company_name,branchId);reply.code(201);
   return{id:r.insertId,branch_id:branchId};});
 app.put('/suppliers/:id',{preHandler:requirePerm('supplier','edit'),schema:{body:sbody}},async req=>{
  const sid=reqId(req.params.id,'Supplier');const b=req.body;
  const out=await tx(async conn=>{
   const cur=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,[sid],conn);
   if(!cur)throw notFound('Supplier not found');
   assertEntityEditable(req,cur.branch_id,'Supplier');
   const dupName=await visibleDup(req,'suppliers','company_name',
    clean(b.company_name,160)||cur.company_name,
    b.mobile!==undefined?clean(b.mobile,30):cur.mobile,sid,conn);
   if(dupName)throw conflict('Supplier already exists with this name and phone');
   const branchId=entityBranchUpdate(req,cur.branch_id,b.branch_id,'Supplier');
   const change=openingDueChange(req,cur.opening_due,b.opening_due,'Supplier');
   const name=clean(b.company_name,160)||cur.company_name;
   await q(`UPDATE suppliers SET company_name=?,proprietor_name=?,mobile=?,email=?,address=?,
    group_name=?,opening_due=?,branch_id=? WHERE id=?`,
    [name,b.proprietor_name!==undefined?clean(b.proprietor_name,120):cur.proprietor_name,
     b.mobile!==undefined?clean(b.mobile,30):cur.mobile,
     b.email!==undefined?clean(b.email,160):cur.email,
     b.address!==undefined?clean(b.address):cur.address,
     clean(b.group_name,80)||cur.group_name,
     change?change.newDue:cur.opening_due,branchId,sid],conn);
   await recordDueAdjustment(conn,req,{partyType:'supplier',partyId:sid,
    partyName:name,branchId,change});
   return{branchId,name,change};});
  await audit(req,'Supplier Update',out.name,out.branchId);
  if(out.change)await audit(req,'Supplier Previous Due Adjustment',
   `${out.name} ${out.change.oldDue.toFixed(2)} -> ${out.change.newDue.toFixed(2)} — Cause: ${out.change.cause}`,
   out.branchId);
  return{ok:true,opening_due:out.change?out.change.newDue:undefined};});
 app.delete('/suppliers/:id',{preHandler:requirePerm('supplier','delete')},async req=>{
  const sid=reqId(req.params.id,'Supplier');
  const cur=await one(`SELECT id,branch_id FROM suppliers WHERE id=?`,[sid]);
  if(!cur)throw notFound('Supplier not found');
  assertEntityEditable(req,cur.branch_id,'Supplier');
  const due=await supplierDue(sid);
  if(due>0)throw bad(`Supplier has due ৳${due.toFixed(2)} — pay the due first, then delete`);
  await q(`UPDATE suppliers SET status='inactive' WHERE id=?`,[sid]);return{ok:true};});
};
