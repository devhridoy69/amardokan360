'use strict';
const {q,one,tx}=require('../db');const {hashPassword}=require('../auth');
const {requireAuth,adminOnly,requirePerm}=require('../middleware');
const {preset,sanitizePerms,PAGES}=require('../permissions');
const {reqStr,clean,reqId,id,notFound,bad,audit,conflict,like,paging,pageOut}=require('../helpers');
async function saveAccess(conn,userId,role,branchIds,permissions,presetName){
 await q(`DELETE FROM user_branches WHERE user_id=?`,[userId],conn);
 await q(`DELETE FROM user_permissions WHERE user_id=?`,[userId],conn);
 if(role!=='admin'){
  for(const bid of branchIds)
   await q(`INSERT IGNORE INTO user_branches(user_id,branch_id) VALUES(?,?)`,[userId,bid],conn);
  const perms=sanitizePerms(permissions||preset(presetName||(role==='manager'?'manager':'staff')),role);
  for(const [page,acts]of Object.entries(perms))
   await q(`INSERT INTO user_permissions(user_id,page,actions) VALUES(?,?,?)`,
    [userId,page,JSON.stringify(acts)],conn);}}
function parseAccess(b,role){
 let branchIds=Array.isArray(b.branch_ids)?b.branch_ids.map(id).filter(Boolean):[];
 if(!branchIds.length&&id(b.branch_id))branchIds=[id(b.branch_id)];
 branchIds=[...new Set(branchIds)];
 if(role!=='admin'&&!branchIds.length)throw bad('Select at least one branch for this user');
 return branchIds;}
const userSelect=`SELECT u.id,u.username,u.full_name,u.email,u.mobile,u.role,u.branch_id,
 u.status,u.last_login_at,u.created_at,b.name branch_name,
 (SELECT JSON_ARRAYAGG(ub.branch_id) FROM user_branches ub WHERE ub.user_id=u.id) branch_ids
 FROM users u LEFT JOIN branches b ON b.id=u.branch_id`;
const shape=u=>({...u,branch_ids:(()=>{try{return JSON.parse(u.branch_ids||'[]');}catch{return[];}})()});
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);app.addHook('preHandler',adminOnly);
 app.get('/admin/permissions/catalog',async()=>({modules:PAGES,
  presets:{manager:preset('manager'),staff:preset('staff'),view:preset('view'),all:preset('all')}}));
 app.get('/users',{preHandler:requirePerm('users','view')},async req=>{
  const p=paging(req.query);const where=[];const args=[];
  if(req.query.search){where.push('(u.username LIKE ? OR u.full_name LIKE ? OR u.mobile LIKE ?)');
   const l=like(req.query.search);args.push(l,l,l);}
  if(req.query.role){where.push('u.role=?');args.push(req.query.role);}
  if(req.query.status){where.push('u.status=?');args.push(req.query.status);}
  if(id(req.query.branch_id)){where.push('(u.branch_id=? OR EXISTS(SELECT 1 FROM user_branches ub WHERE ub.user_id=u.id AND ub.branch_id=?))');
   args.push(id(req.query.branch_id),id(req.query.branch_id));}
  const w=where.length?'WHERE '+where.join(' AND '):'';
  const total=(await one(`SELECT COUNT(*) c FROM users u ${w}`,args)).c;
  const rows=await q(`${userSelect} ${w} ORDER BY u.id LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return{users:rows.map(shape),...pageOut(rows,total,p),data:undefined};});
 app.get('/users/:id',{preHandler:requirePerm('users','view')},async req=>{
  const u=await one(`${userSelect} WHERE u.id=?`,[reqId(req.params.id,'User')]);
  if(!u)throw notFound('User not found');
  const permissions={};
  for(const r of await q(`SELECT page,actions FROM user_permissions WHERE user_id=?`,[u.id]))
   permissions[r.page]=typeof r.actions==='string'?JSON.parse(r.actions):r.actions;
  return{user:{...shape(u),permissions:u.role==='admin'?preset('all'):permissions}};});
 const body={type:'object',additionalProperties:true,properties:{
  username:{type:'string',minLength:3,maxLength:60},password:{type:'string',minLength:8,maxLength:128},
  full_name:{type:'string',minLength:1,maxLength:120},
  email:{type:['string','null'],maxLength:160},mobile:{type:['string','null'],maxLength:30},
  role:{type:'string',enum:['admin','manager','staff']},
  branch_id:{type:['integer','null']},branch_ids:{type:'array',items:{type:'integer'}},
  status:{type:'string',enum:['active','inactive']},preset:{type:'string'},
  permissions:{type:'object'}}};
 app.post('/users',{preHandler:requirePerm('users','create'),schema:{body}},async(req,reply)=>{
  const b=req.body;const role=b.role||'staff';
  if(!b.password)throw bad('Password is required (min 8 characters)');
  const branchIds=parseAccess(b,role);
  const hash=await hashPassword(b.password);
  try{const uid=await tx(async conn=>{
   const r=await q(`INSERT INTO users(username,password_hash,full_name,email,mobile,role,branch_id,status)
     VALUES(?,?,?,?,?,?,?,?)`,[reqStr(b.username,'Username',60).toLowerCase(),hash,
     reqStr(b.full_name,'Full name',120),clean(b.email,160),clean(b.mobile,30),role,
     role==='admin'?null:branchIds[0],b.status||'active'],conn);
   await saveAccess(conn,r.insertId,role,branchIds,b.permissions,b.preset);
   return r.insertId;});
   await audit(req,'User Create',b.username);reply.code(201);return{id:uid};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Username already exists');throw e;}});
 app.put('/users/:id',{preHandler:requirePerm('users','edit'),schema:{body}},async req=>{
  const uid=reqId(req.params.id,'User');const b=req.body;
  const target=await one(`SELECT * FROM users WHERE id=?`,[uid]);
  if(!target)throw notFound('User not found');
  const role=b.role||target.role;
  if(uid===req.user.id&&(role!=='admin'||b.status==='inactive'))
   throw bad('You cannot demote or deactivate your own Admin account');
  if(target.role==='admin'&&role!=='admin'){
   const c=await one(`SELECT COUNT(*) c FROM users WHERE role='admin' AND status='active'`);
   if(c.c<=1)throw bad('Cannot demote the last active Admin');}
  const branchIds=(b.branch_ids||b.branch_id!==undefined)?parseAccess(b,role)
   :(await q(`SELECT branch_id FROM user_branches WHERE user_id=?`,[uid])).map(r=>r.branch_id);
  if(role!=='admin'&&!branchIds.length)throw bad('Select at least one branch for this user');
  await tx(async conn=>{
   await q(`UPDATE users SET full_name=?,email=?,mobile=?,role=?,branch_id=?,status=?,
     token_version=token_version+1 WHERE id=?`,
    [clean(b.full_name,120)||target.full_name,clean(b.email,160),clean(b.mobile,30),role,
     role==='admin'?null:branchIds[0],b.status||target.status,uid],conn);
   if(b.password)await q(`UPDATE users SET password_hash=? WHERE id=?`,
    [await hashPassword(b.password),uid],conn);
   if(b.permissions||b.preset||b.branch_ids||b.branch_id!==undefined||role!==target.role)
    await saveAccess(conn,uid,role,branchIds,b.permissions,b.preset);});
  await audit(req,'User Update',target.username);return{ok:true};});
 app.post('/users/:id/reset-password',{preHandler:requirePerm('users','edit'),
  schema:{body:{type:'object',required:['password'],additionalProperties:false,
   properties:{password:{type:'string',minLength:8,maxLength:128}}}}},async req=>{
  const uid=reqId(req.params.id,'User');
  const r=await q(`UPDATE users SET password_hash=?,token_version=token_version+1,
   failed_attempts=0,locked_until=NULL WHERE id=?`,
   [await hashPassword(req.body.password),uid]);
  if(!r.affectedRows)throw notFound('User not found');
  await audit(req,'User Password Reset',String(uid));return{ok:true};});
 app.delete('/users/:id',{preHandler:requirePerm('users','delete')},async req=>{
  const uid=reqId(req.params.id,'User');
  if(uid===req.user.id)throw bad('You cannot delete your own account');
  const target=await one(`SELECT role FROM users WHERE id=?`,[uid]);
  if(!target)throw notFound('User not found');
  if(target.role==='admin'){
   const c=await one(`SELECT COUNT(*) c FROM users WHERE role='admin' AND status='active'`);
   if(c.c<=1)throw bad('Cannot delete the last active Admin');}
  await q(`DELETE FROM users WHERE id=?`,[uid]);
  await audit(req,'User Delete',String(uid));return{ok:true};});
};
