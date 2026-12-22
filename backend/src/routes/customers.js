'use strict';
const {q,one}=require('../db');
const {requireAuth,requirePerm,resolveBranch,branchScope}=require('../middleware');
const {reqStr,clean,reqId,id,notFound,bad,forbidden,audit,conflict,like,paging,pageOut,customerDue,supplierDue}=require('../helpers');
const dueSelect=`c.opening_due+COALESCE((SELECT SUM(i.due) FROM invoices i
 WHERE i.customer_id=c.id AND i.status='completed'),0) previous_due`;
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/customers',{preHandler:requirePerm('customerlist','view')},async req=>{
  const p=paging(req.query);const where=[`c.status='active'`];const args=[];
  if(req.query.search){where.push('(c.name LIKE ? OR c.mobile LIKE ? OR c.group_name LIKE ?)');
   const l=like(req.query.search);args.push(l,l,l);}
  if(req.query.group){where.push('c.group_name=?');args.push(req.query.group);}
  const total=(await one(`SELECT COUNT(*) c FROM customers c WHERE ${where.join(' AND ')}`,args)).c;
  const customers=await q(`SELECT c.*,${dueSelect} FROM customers c
   WHERE ${where.join(' AND ')} ORDER BY c.name LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return{customers,...pageOut(customers,total,p),data:undefined};});
 app.get('/customers/:id',{preHandler:requirePerm('customerlist','view')},async req=>{
  const customer=await one(`SELECT c.*,${dueSelect} FROM customers c WHERE c.id=?`,
   [reqId(req.params.id,'Customer')]);
  if(!customer)throw notFound('Customer not found');
  return{customer};});
 // Full individual report: profile, summary, ledger, invoices, collections
 app.get('/customers/:id/report',{preHandler:requirePerm('customerdue','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const cid=reqId(req.params.id,'Customer');
  const customer=await one(`SELECT c.*,${dueSelect} FROM customers c WHERE c.id=?`,[cid]);
  if(!customer)throw notFound('Customer not found');
  const scope=branchScope(req,'branch_id');
  const invoices=await q(`SELECT * FROM invoices WHERE customer_id=? AND status!='deleted'
   AND ${scope.sql} ORDER BY sale_date,id`,[cid,...scope.params]);
  const collections=await q(`SELECT * FROM collections WHERE customer_id=? AND ${scope.sql}
   ORDER BY collection_date,id`,[cid,...scope.params]);
  return{customer,current_due:await customerDue(cid),invoices,collections};});
 const cbody={type:'object',additionalProperties:true,properties:{
  name:{type:'string',minLength:1,maxLength:120},mobile:{type:['string','null'],maxLength:30},
  email:{type:['string','null'],maxLength:160},address:{type:['string','null'],maxLength:255},
  group_name:{type:'string',maxLength:80},opening_due:{type:'number',minimum:0},
  branch_id:{type:['integer','null']}}};
 // Global master design stays (branch_id NULL = all branches), but a
 // supplied branch_id must be one of the user's assigned branches —
 // nobody assigns a customer/supplier to another branch.
 const assignedBranch=(req,branchId)=>{
  if(branchId==null||branchId==='')return null;
  return resolveBranch(req,branchId,{required:true});};
 app.post('/customers',{preHandler:requirePerm('newcustomer','create'),schema:{body:cbody}},
  async(req,reply)=>{const b=req.body;
   const branchId=assignedBranch(req,b.branch_id);
   if(b.mobile){const dup=await one(`SELECT id FROM customers WHERE mobile=? AND status='active'`,[clean(b.mobile,30)]);
    if(dup)throw conflict('Customer with this mobile already exists');}
   // Same name + same phone (both empty counts) is the same customer —
   // a re-submit / sync retry must never create a duplicate row.
   const dupName=await one(`SELECT id FROM customers WHERE status='active'
     AND LOWER(TRIM(name))=LOWER(TRIM(?)) AND COALESCE(mobile,'')=COALESCE(?,'')`,
    [clean(b.name,120),clean(b.mobile,30)]);
   if(dupName)throw conflict('Customer already exists with this name and phone');
   const r=await q(`INSERT INTO customers(name,mobile,email,address,group_name,opening_due,branch_id)
     VALUES(?,?,?,?,?,?,?)`,[reqStr(b.name,'Customer name',120),clean(b.mobile,30),clean(b.email,160),
     clean(b.address),clean(b.group_name,80)||'General',b.opening_due||0,branchId]);
   await audit(req,'Customer Create',b.name);reply.code(201);
   return{customer:{id:r.insertId,name:clean(b.name,120),mobile:clean(b.mobile,30),
    address:clean(b.address),points:0,previous_due:b.opening_due||0}};});
 app.put('/customers/:id',{preHandler:requirePerm('newcustomer','edit'),schema:{body:cbody}},async req=>{
  const cid=reqId(req.params.id,'Customer');const b=req.body;
  const cur=await one(`SELECT * FROM customers WHERE id=?`,[cid]);
  if(!cur)throw notFound('Customer not found');
  const dupName=await one(`SELECT id FROM customers WHERE status='active' AND id!=?
    AND LOWER(TRIM(name))=LOWER(TRIM(?)) AND COALESCE(mobile,'')=COALESCE(?,'')`,
   [cid,clean(b.name,120)||cur.name,b.mobile!==undefined?clean(b.mobile,30):cur.mobile]);
  if(dupName)throw conflict('Customer already exists with this name and phone');
  // branch_id absent = keep current assignment (frontend edit sends
  // none); supplied branch must be assigned; making a branch customer
  // global (explicit null) is Admin only.
  let branchId=cur.branch_id;
  if(b.branch_id!==undefined){
   if(b.branch_id===null){
    if(cur.branch_id&&req.user.role!=='admin')
     throw forbidden('Only Admin can make this customer global');
    branchId=null;}
   else branchId=assignedBranch(req,b.branch_id);}
  await q(`UPDATE customers SET name=?,mobile=?,email=?,address=?,group_name=?,opening_due=?,branch_id=?
   WHERE id=?`,[clean(b.name,120)||cur.name,clean(b.mobile,30),clean(b.email,160),clean(b.address),
   clean(b.group_name,80)||cur.group_name,b.opening_due??cur.opening_due,branchId,cid]);
  await audit(req,'Customer Update',cur.name);return{ok:true};});
 app.delete('/customers/:id',{preHandler:requirePerm('newcustomer','delete')},async req=>{
  const cid=reqId(req.params.id,'Customer');
  const cur=await one(`SELECT id,status FROM customers WHERE id=?`,[cid]);
  if(!cur)throw notFound('Customer not found');
  const due=await customerDue(cid);
  if(due>0)throw bad(`Customer has due ৳${due.toFixed(2)} — collect the due first, then delete`);
  await q(`UPDATE customers SET status='inactive' WHERE id=?`,[cid]);
  await audit(req,'Customer Delete',String(cid));return{ok:true};});
 app.get('/customer-groups',{preHandler:requirePerm('newgroup','view')},
  async()=>({data:await q(`SELECT * FROM customer_groups ORDER BY name`)}));
 app.post('/customer-groups',{preHandler:requirePerm('newgroup','create')},async(req,reply)=>{
  try{const r=await q(`INSERT INTO customer_groups(name) VALUES(?)`,[reqStr(req.body.name,'Category name',80)]);
   reply.code(201);return{id:r.insertId};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Category already exists');throw e;}});
 app.delete('/customer-groups/:id',{preHandler:requirePerm('newgroup','delete')},async req=>{
  const g=await one(`SELECT name FROM customer_groups WHERE id=?`,[reqId(req.params.id,'Category')]);
  if(g&&g.name!=='Other'){await q(`INSERT IGNORE INTO customer_groups(name) VALUES('Other')`);
   await q(`UPDATE customers SET group_name='Other' WHERE group_name=?`,[g.name]);}
  await q(`DELETE FROM customer_groups WHERE id=?`,[req.params.id]);return{ok:true};});
 app.get('/reports/customer-due',{preHandler:requirePerm('customerdue','view')},async req=>{
  const rows=await q(`SELECT c.id,c.name,c.mobile,c.address,c.group_name,${dueSelect}
   FROM customers c WHERE c.status='active' ORDER BY previous_due DESC`);
  const data=rows.filter(r=>Number(r.previous_due)>0);
  return{data,total_due:data.reduce((s,r)=>s+Number(r.previous_due),0)};});
 // Suppliers
 const sDue=`s.opening_due+COALESCE((SELECT SUM(p.due) FROM purchases p
  WHERE p.supplier_id=s.id AND p.status='completed'),0) total_due`;
 app.get('/suppliers',{preHandler:requirePerm('supplier','view')},async req=>{
  const p=paging(req.query);const where=[`s.status='active'`];const args=[];
  if(req.query.search){where.push('(s.company_name LIKE ? OR s.mobile LIKE ? OR s.proprietor_name LIKE ?)');
   const l=like(req.query.search);args.push(l,l,l);}
  const total=(await one(`SELECT COUNT(*) c FROM suppliers s WHERE ${where.join(' AND ')}`,args)).c;
  const rows=await q(`SELECT s.*,${sDue} FROM suppliers s WHERE ${where.join(' AND ')}
   ORDER BY s.company_name LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return{...pageOut(rows,total,p),suppliers:rows};});
 app.get('/suppliers/:id/report',{preHandler:requirePerm('supplierstatement','view')},async req=>{
  const sid=reqId(req.params.id,'Supplier');
  const supplier=await one(`SELECT s.*,${sDue} FROM suppliers s WHERE s.id=?`,[sid]);
  if(!supplier)throw notFound('Supplier not found');
  const purchases=await q(`SELECT * FROM purchases WHERE supplier_id=? AND status!='deleted'
   ORDER BY purchase_date,id`,[sid]);
  const payments=await q(`SELECT * FROM supplier_payments WHERE supplier_id=?
   ORDER BY payment_date,id`,[sid]);
  return{supplier,current_due:await supplierDue(sid),purchases,payments};});
 const sbody={type:'object',additionalProperties:true,properties:{
  company_name:{type:'string',minLength:1,maxLength:160},
  proprietor_name:{type:['string','null'],maxLength:120},
  mobile:{type:['string','null'],maxLength:30},email:{type:['string','null'],maxLength:160},
  address:{type:['string','null'],maxLength:255},group_name:{type:'string',maxLength:80},
  opening_due:{type:'number',minimum:0},branch_id:{type:['integer','null']}}};
 app.post('/suppliers',{preHandler:requirePerm('supplier','create'),schema:{body:sbody}},
  async(req,reply)=>{const b=req.body;
   // Suppliers are a global master (no branch_id column); a supplied
   // branch_id is still validated against assigned branches.
   assignedBranch(req,b.branch_id);
   const dupName=await one(`SELECT id FROM suppliers WHERE status='active'
     AND LOWER(TRIM(company_name))=LOWER(TRIM(?)) AND COALESCE(mobile,'')=COALESCE(?,'')`,
    [clean(b.company_name,160),clean(b.mobile,30)]);
   if(dupName)throw conflict('Supplier already exists with this name and phone');
   const r=await q(`INSERT INTO suppliers(company_name,proprietor_name,mobile,email,address,group_name,opening_due)
     VALUES(?,?,?,?,?,?,?)`,[reqStr(b.company_name,'Company name',160),clean(b.proprietor_name,120),
     clean(b.mobile,30),clean(b.email,160),clean(b.address),clean(b.group_name,80)||'General',b.opening_due||0]);
   await audit(req,'Supplier Create',b.company_name);reply.code(201);return{id:r.insertId};});
 app.put('/suppliers/:id',{preHandler:requirePerm('supplier','edit'),schema:{body:sbody}},async req=>{
  const sid=reqId(req.params.id,'Supplier');const b=req.body;
  const cur=await one(`SELECT * FROM suppliers WHERE id=?`,[sid]);
  if(!cur)throw notFound('Supplier not found');
  const dupName=await one(`SELECT id FROM suppliers WHERE status='active' AND id!=?
    AND LOWER(TRIM(company_name))=LOWER(TRIM(?)) AND COALESCE(mobile,'')=COALESCE(?,'')`,
   [sid,clean(b.company_name,160)||cur.company_name,
    b.mobile!==undefined?clean(b.mobile,30):cur.mobile]);
  if(dupName)throw conflict('Supplier already exists with this name and phone');
  assignedBranch(req,b.branch_id);
  await q(`UPDATE suppliers SET company_name=?,proprietor_name=?,mobile=?,email=?,address=?,
   group_name=?,opening_due=? WHERE id=?`,
   [clean(b.company_name,160)||cur.company_name,clean(b.proprietor_name,120),clean(b.mobile,30),
    clean(b.email,160),clean(b.address),clean(b.group_name,80)||cur.group_name,
    b.opening_due??cur.opening_due,sid]);
  await audit(req,'Supplier Update',cur.company_name);return{ok:true};});
 app.delete('/suppliers/:id',{preHandler:requirePerm('supplier','delete')},async req=>{
  const sid=reqId(req.params.id,'Supplier');
  const cur=await one(`SELECT id FROM suppliers WHERE id=?`,[sid]);
  if(!cur)throw notFound('Supplier not found');
  const due=await supplierDue(sid);
  if(due>0)throw bad(`Supplier has due ৳${due.toFixed(2)} — pay the due first, then delete`);
  await q(`UPDATE suppliers SET status='inactive' WHERE id=?`,[sid]);return{ok:true};});
};
