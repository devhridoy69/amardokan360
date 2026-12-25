'use strict';
const {q,one}=require('../db');
const {checkPassword}=require('../auth');
const {requireAuth,requirePerm,adminOnly}=require('../middleware');
const {reqStr,clean,reqId,notFound,bad,audit,conflict,forbidden}=require('../helpers');
const body={type:'object',required:['name'],additionalProperties:false,properties:{
 name:{type:'string',minLength:1,maxLength:120},code:{type:['string','null'],maxLength:30},
 address:{type:['string','null'],maxLength:255},mobile:{type:['string','null'],maxLength:30},
 status:{type:'string',enum:['active','inactive']}}};
// PUT is partial: every field is optional, omitted fields keep their
// current value. Name, when supplied, must still be non-empty.
const putBody={type:'object',additionalProperties:false,properties:body.properties};
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/branches',async req=>{
  if(['admin','superadmin'].includes(req.user.role))
   return{branches:await q(`SELECT * FROM branches ORDER BY id`)};
  if(!req.user.branch_ids.length)return{branches:[]};
  return{branches:await q(`SELECT * FROM branches WHERE id IN (${req.user.branch_ids.map(()=>'?').join(',')}) ORDER BY id`,
   req.user.branch_ids)};});
 app.post('/branches',{preHandler:[requirePerm('branches','create')],schema:{body}},
  async(req,reply)=>{const b=req.body;
   try{const r=await q(`INSERT INTO branches(code,name,address,mobile,status) VALUES(?,?,?,?,?)`,
     [clean(b.code,30),reqStr(b.name,'Branch name',120),clean(b.address),clean(b.mobile,30),b.status||'active']);
    await audit(req,'Branch Create',b.name,r.insertId);reply.code(201);
    return{id:r.insertId,branch:await one(`SELECT * FROM branches WHERE id=?`,[r.insertId])};}
   catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Branch code already exists');throw e;}});
 app.put('/branches/:id',{preHandler:[requirePerm('branches','edit')],schema:{body:putBody}},
  async req=>{const bid=reqId(req.params.id,'Branch');const b=req.body;
   if(!['admin','superadmin'].includes(req.user.role)&&!req.user.branch_ids.includes(bid))
    throw forbidden('You can only edit your assigned branch');
   const cur=await one(`SELECT * FROM branches WHERE id=?`,[bid]);
   if(!cur)throw notFound('Branch not found');
   // Partial update: omitted fields preserve the current value (a
   // name-only edit must not wipe code/address/mobile or reactivate an
   // inactive branch); explicit null/empty clears code/address/mobile.
   const has=k=>Object.prototype.hasOwnProperty.call(b,k);
   const merged={
    code:has('code')?clean(b.code,30):cur.code,
    name:has('name')?reqStr(b.name,'Branch name',120):cur.name,
    address:has('address')?clean(b.address):cur.address,
    mobile:has('mobile')?clean(b.mobile,30):cur.mobile,
    status:has('status')?b.status:cur.status};
   try{await q(`UPDATE branches SET code=?,name=?,address=?,mobile=?,status=? WHERE id=?`,
     [merged.code,merged.name,merged.address,merged.mobile,merged.status,bid]);}
   catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Branch code already exists');throw e;}
   await audit(req,'Branch Update',merged.name,bid);
   return{ok:true,branch:await one(`SELECT * FROM branches WHERE id=?`,[bid])};});
 // Branch delete is destructive: the current user must re-enter their
 // login password (verified server-side with bcrypt) before anything is
 // deleted. Rate-limited like change-password so the password cannot be
 // brute-forced through this endpoint. Wrong/missing password = clear
 // English error, branch untouched. In-use/last-branch guards stay.
 app.delete('/branches/:id',{preHandler:[requirePerm('branches','delete')],
   config:{rateLimit:{max:10,timeWindow:'15 minutes'}},
   schema:{body:{type:'object',additionalProperties:false,properties:{
    password:{type:'string',maxLength:128}}}}},
  async req=>{const bid=reqId(req.params.id,'Branch');
   if(!['admin','superadmin'].includes(req.user.role)&&!req.user.branch_ids.includes(bid))
    throw forbidden('You can only delete your assigned branch');
   const cur=await one(`SELECT id FROM branches WHERE id=?`,[bid]);
   if(!cur)throw notFound('Branch not found');
   const pw=req.body&&req.body.password;
   if(!pw)throw bad('Password is required to delete a branch');
   const u=await one(`SELECT password_hash FROM users WHERE id=?`,[req.user.id]);
   if(!u||!await checkPassword(pw,u.password_hash))
    throw bad('Incorrect password — branch was not deleted');
   const c=await one(`SELECT COUNT(*) c FROM branches`);
   if(c.c<=1)throw bad('Cannot delete the last branch');
   // A branch with existing users can never be deleted: every assigned
   // user (primary branch OR branch access list) must be deleted or
   // moved to another branch first. Admin is excluded — Admin has all
   // branches implicitly and holds no user_branches rows.
   const uc=await one(`SELECT COUNT(DISTINCT u.id) c FROM users u
     WHERE u.role NOT IN ('admin','superadmin') AND (u.branch_id=?
       OR EXISTS(SELECT 1 FROM user_branches ub
         WHERE ub.user_id=u.id AND ub.branch_id=?))`,[bid,bid]);
   if(uc.c>0)throw bad(`This branch has ${uc.c} user(s) — delete or move all users to another branch first, then delete the branch`);
   const used=await one(`SELECT (SELECT COUNT(*) FROM invoices WHERE branch_id=?)+
     (SELECT COUNT(*) FROM purchases WHERE branch_id=?)+
     (SELECT COUNT(*) FROM warehouses WHERE branch_id=?)+
     (SELECT COUNT(*) FROM employees WHERE branch_id=?)+
     (SELECT COUNT(*) FROM racks WHERE branch_id=?)+
     (SELECT COUNT(*) FROM custom_barcode_products WHERE branch_id=?)+
     (SELECT COUNT(*) FROM advance_bookings WHERE branch_id=?)+
     (SELECT COUNT(*) FROM cashier_shifts WHERE branch_id=?)+
     (SELECT COUNT(*) FROM stock_transfers WHERE from_branch_id=? OR to_branch_id=?) u`,
    [bid,bid,bid,bid,bid,bid,bid,bid,bid,bid]);
   if(used.u>0)throw bad('Branch has data — set it Inactive instead');
   await q(`DELETE FROM user_branches WHERE branch_id=?`,[bid]);
   await q(`DELETE FROM branch_stock WHERE branch_id=?`,[bid]);
   await q(`DELETE FROM branches WHERE id=?`,[bid]);
   await audit(req,'Branch Delete',String(bid),null);return{ok:true};});
};
