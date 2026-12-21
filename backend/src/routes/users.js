'use strict';
const {q,one,tx}=require('../db');const {hashPassword,passwordError}=require('../auth');
const {revokeAllSessions}=require('../session');
const {requireAuth,adminOnly,requirePerm}=require('../middleware');
const {forbidden}=require('../helpers');
const {preset,sanitizePerms,PAGES,excessPerms}=require('../permissions');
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
const userSelect=`SELECT u.id,u.username,u.full_name,u.email,u.mobile,u.role,u.role_id,r.name role_name,r.slug role_slug,u.branch_id,
 u.status,u.last_login_at,u.created_at,u.can_create_users,u.created_by,b.name branch_name,
 (SELECT JSON_ARRAYAGG(ub.branch_id) FROM user_branches ub WHERE ub.user_id=u.id) branch_ids
 FROM users u LEFT JOIN branches b ON b.id=u.branch_id LEFT JOIN roles r ON r.id=u.role_id`;
const shape=u=>({...u,branch_ids:(()=>{try{return JSON.parse(u.branch_ids||'[]');}catch{return[];}})()});
const isAdmin=req=>req.user.role==='admin';
const canCreate=req=>isAdmin(req)||!!req.user.can_create_users;
// Server-side delegated limit: non-admin creator grants only what they have.
function enforceGrant(req,role,branchIds,permissions,canCreateFlag){
 if(isAdmin(req))return;
 if(role==='admin')throw forbidden('Only Admin can create an Admin user');
 for(const bid of branchIds)
  if(!req.user.branch_ids.includes(bid))
   throw forbidden('You can only assign branches you have access to');
 const excess=excessPerms(permissions,req.user.permissions);
 if(excess.length)throw forbidden('You cannot grant permissions you do not have: '+excess.slice(0,5).join(', '));
 if(canCreateFlag&&!req.user.can_create_users)
  throw forbidden('You cannot grant user-creation permission');}
function manageGuard(req,target){
 if(isAdmin(req))return;
 if(!canCreate(req))throw forbidden('User creation is not allowed for your account');
 if(target.role==='admin')throw forbidden('Only Admin can manage an Admin user');
 if(Number(target.created_by)!==Number(req.user.id))
  throw forbidden('You can only manage users you created');}
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/admin/permissions/catalog',{preHandler:adminOnly},async()=>({modules:PAGES,
  presets:{manager:preset('manager'),staff:preset('staff'),view:preset('view'),all:preset('all')}}));
 const parsePerms=v=>{try{return typeof v==='string'?JSON.parse(v):(v||{})}catch{return{}}};
 const shapeRole=r=>({...r,is_system:!!r.is_system,
  permissions:r.is_system?preset(r.slug==='admin'?'all':r.slug==='custom'?'clear':r.slug)
   :sanitizePerms(parsePerms(r.permissions),r.base_role),
  user_count:Number(r.user_count||0)});
 async function resolveRole(b,req){
  const rid=id(b.role_id);if(!rid)return{role:b.role||'staff',roleId:null,roleRow:null};
  const row=await one(`SELECT * FROM roles WHERE id=?`,[rid]);
  if(!row)throw bad('Selected role was not found');
  if(row.is_system&&row.slug==='custom')return{role:'staff',roleId:row.id,roleRow:row};
  return{role:row.base_role,roleId:row.id,roleRow:row};}
 app.get('/roles',async req=>{
  if(!canCreate(req)&&!isAdmin(req))throw forbidden('Permission required — ask Admin');
  const rows=await q(`SELECT r.*,(SELECT COUNT(*) FROM users u WHERE u.role_id=r.id) user_count
   FROM roles r ORDER BY r.is_system DESC,r.id`);
  return{roles:rows.map(shapeRole)};});
 const roleBody={type:'object',additionalProperties:true,properties:{
  name:{type:'string',minLength:1,maxLength:80},
  base_role:{type:'string',enum:['manager','staff']},
  preset:{type:'string'},permissions:{type:'object'}}};
 app.post('/roles',{preHandler:adminOnly,schema:{body:roleBody}},async(req,reply)=>{
  const b=req.body,name=reqStr(b.name,'Role name',80);
  const base=b.base_role==='manager'?'manager':'staff';
  const perms=sanitizePerms(b.permissions||preset(b.preset||base),base);
  const slug='role-'+name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)+'-'+Date.now().toString(36);
  try{const r=await q(`INSERT INTO roles(slug,name,base_role,is_system,permissions,created_by)
   VALUES(?,?,?,?,?,?)`,[slug,name,base,0,JSON.stringify(perms),req.user.id]);
   await audit(req,'Role Create',name);reply.code(201);
   return{role:shapeRole(await one(`SELECT *,0 user_count FROM roles WHERE id=?`,[r.insertId]))};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('A role with this name already exists');throw e;}});
 app.put('/roles/:id',{preHandler:adminOnly,schema:{body:roleBody}},async req=>{
  const rid=reqId(req.params.id,'Role'),b=req.body;
  const row=await one(`SELECT * FROM roles WHERE id=?`,[rid]);
  if(!row)throw notFound('Role not found');
  const name=b.name!==undefined?reqStr(b.name,'Role name',80):row.name;
  try{
   if(row.is_system){ // rename display name only; internal role unchanged
    await q(`UPDATE roles SET name=? WHERE id=?`,[name,rid]);}
   else{const base=b.base_role==='manager'?'manager':b.base_role==='staff'?'staff':row.base_role;
    const perms=(b.permissions||b.preset)
     ?sanitizePerms(b.permissions||preset(b.preset),base)
     :sanitizePerms(parsePerms(row.permissions),base);
    await q(`UPDATE roles SET name=?,base_role=?,permissions=? WHERE id=?`,
     [name,base,JSON.stringify(perms),rid]);
    // Assigned users follow the role live; keep base role in sync.
    await q(`UPDATE users SET role=? WHERE role_id=? AND role!='admin'`,[base,rid]);}}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('A role with this name already exists');throw e;}
  await audit(req,'Role Update',name);
  return{role:shapeRole(await one(
   `SELECT r.*,(SELECT COUNT(*) FROM users u WHERE u.role_id=r.id) user_count FROM roles r WHERE r.id=?`,[rid]))};});
 app.delete('/roles/:id',{preHandler:adminOnly},async req=>{
  const rid=reqId(req.params.id,'Role');
  const row=await one(`SELECT * FROM roles WHERE id=?`,[rid]);
  if(!row)throw notFound('Role not found');
  if(row.is_system)throw bad('System roles cannot be deleted — you can rename them');
  const c=await one(`SELECT COUNT(*) c FROM users WHERE role_id=?`,[rid]);
  if(c.c>0)throw bad('This role is assigned to '+c.c+' user(s). Reassign them first, then delete the role.');
  await q(`DELETE FROM roles WHERE id=?`,[rid]);
  await audit(req,'Role Delete',row.name);return{ok:true};});
 app.get('/users',async req=>{
  if(!canCreate(req)&&!isAdmin(req))throw forbidden('Permission required — ask Admin');
  const p=paging(req.query);const where=[];const args=[];
  if(!isAdmin(req)){where.push('(u.created_by=? OR u.id=?)');args.push(req.user.id,req.user.id);}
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
 app.get('/users/:id',async req=>{
  const u=await one(`${userSelect} WHERE u.id=?`,[reqId(req.params.id,'User')]);
  if(!u)throw notFound('User not found');
  if(!isAdmin(req)&&Number(u.created_by)!==Number(req.user.id)&&u.id!==req.user.id)throw forbidden('You can only view users you created');
  const permissions={};
  for(const r of await q(`SELECT page,actions FROM user_permissions WHERE user_id=?`,[u.id]))
   permissions[r.page]=typeof r.actions==='string'?JSON.parse(r.actions):r.actions;
  let eff=permissions;
  if(u.role_id){const rr=await one(`SELECT is_system,permissions FROM roles WHERE id=?`,[u.role_id]).catch(()=>null);
   if(rr&&!rr.is_system&&rr.permissions)eff=sanitizePerms(parsePerms(rr.permissions),u.role);}
  return{user:{...shape(u),permissions:u.role==='admin'?preset('all'):eff}};});
 const body={type:'object',additionalProperties:true,properties:{
  username:{type:'string',minLength:3,maxLength:60},password:{type:'string',minLength:10,maxLength:128},can_create_users:{type:'boolean'},
  full_name:{type:'string',minLength:1,maxLength:120},
  email:{type:['string','null'],maxLength:160},mobile:{type:['string','null'],maxLength:30},
  role:{type:'string',enum:['admin','manager','staff']},role_id:{type:['integer','null']},
  branch_id:{type:['integer','null']},branch_ids:{type:'array',items:{type:'integer'}},
  status:{type:'string',enum:['active','inactive']},preset:{type:'string'},
  permissions:{type:'object'}}};
 app.post('/users',{schema:{body}},async(req,reply)=>{
  if(!canCreate(req))throw forbidden('User creation is not allowed for your account — ask Admin');
  const b=req.body;const resolved=await resolveRole(b,req);
  const role=resolved.role;
  if(!b.password)throw bad('Password is required');
  const pwErr=passwordError(b.password,b.username);if(pwErr)throw bad(pwErr);
  const branchIds=parseAccess(b,role);
  const rolePerms=resolved.roleRow&&!resolved.roleRow.is_system
   ?sanitizePerms(parsePerms(resolved.roleRow.permissions),role):null;
  // A custom role grants its FULL permission set live (middleware reads the
  // role, not user_permissions), so a small b.permissions subset must not
  // hide it from the delegated-grant check.
  const grantPerms=rolePerms
   ||sanitizePerms(b.permissions||preset(b.preset||(role==='manager'?'manager':'staff')),role);
  enforceGrant(req,role,branchIds,grantPerms,!!b.can_create_users);
  const hash=await hashPassword(b.password);
  try{const uid=await tx(async conn=>{
   const r=await q(`INSERT INTO users(username,password_hash,full_name,email,mobile,role,role_id,branch_id,status,can_create_users,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[reqStr(b.username,'Username',60).toLowerCase(),hash,
     reqStr(b.full_name,'Full name',120),clean(b.email,160),clean(b.mobile,30),role,resolved.roleId,
     role==='admin'?null:branchIds[0],b.status||'active',
     role==='admin'?0:(b.can_create_users?1:0),req.user.id],conn);
   await saveAccess(conn,r.insertId,role,branchIds,rolePerms||b.permissions,b.preset);
   return r.insertId;});
   await audit(req,'User Create',b.username);reply.code(201);return{id:uid};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Username already exists');throw e;}});
 app.put('/users/:id',{schema:{body}},async req=>{
  const uid=reqId(req.params.id,'User');const b=req.body;
  const target=await one(`SELECT * FROM users WHERE id=?`,[uid]);
  if(!target)throw notFound('User not found');
  manageGuard(req,target);
  const resolved=(b.role_id!==undefined||b.role)
   ?await resolveRole(b,req):{role:target.role,roleId:target.role_id,roleRow:null};
  const role=resolved.role;
  if(uid===req.user.id&&(role!=='admin'||b.status==='inactive'))
   throw bad('You cannot demote or deactivate your own Admin account');
  if(target.role==='admin'&&role!=='admin'){
   const c=await one(`SELECT COUNT(*) c FROM users WHERE role='admin' AND status='active'`);
   if(c.c<=1)throw bad('Cannot demote the last active Admin');}
  const branchIds=(b.branch_ids||b.branch_id!==undefined)?parseAccess(b,role)
   :(await q(`SELECT branch_id FROM user_branches WHERE user_id=?`,[uid])).map(r=>r.branch_id);
  if(role!=='admin'&&!branchIds.length)throw bad('Select at least one branch for this user');
  if(b.password){const pwErr=passwordError(b.password,target.username);if(pwErr)throw bad(pwErr);}
  // Effective permissions after this edit: a custom role (newly assigned OR
  // already on the user and unchanged) grants its full set live, whatever
  // subset b.permissions claims. Check that full set whenever this edit
  // touches role/permissions; a name/password-only edit grants nothing new.
  let roleRow=resolved.roleRow;
  const roleChanging=b.role_id!==undefined||!!b.role;
  if(!roleRow&&!roleChanging&&target.role_id)
   roleRow=await one(`SELECT * FROM roles WHERE id=?`,[target.role_id]).catch(()=>null);
  const rolePerms=roleRow&&!roleRow.is_system
   ?sanitizePerms(parsePerms(roleRow.permissions),role):null;
  const granting=roleChanging||!!b.permissions||!!b.preset;
  const newPerms=rolePerms
    ||((b.permissions||b.preset)?sanitizePerms(b.permissions||preset(b.preset),role):null);
  enforceGrant(req,role,branchIds,granting?(newPerms||{}):{},!!b.can_create_users);
  await tx(async conn=>{
   await q(`UPDATE users SET full_name=?,email=?,mobile=?,role=?,role_id=?,branch_id=?,status=?,
     can_create_users=?,token_version=token_version+1 WHERE id=?`,
    [clean(b.full_name,120)||target.full_name,clean(b.email,160),clean(b.mobile,30),role,resolved.roleId,
     role==='admin'?null:branchIds[0],b.status||target.status,
     role==='admin'?0:(b.can_create_users!==undefined?(b.can_create_users?1:0):target.can_create_users),uid],conn);
   if(b.password){await q(`UPDATE users SET password_hash=? WHERE id=?`,
    [await hashPassword(b.password),uid],conn);await revokeAllSessions(uid);}
   if(granting||b.branch_ids||b.branch_id!==undefined||role!==target.role||resolved.roleId!==target.role_id)
    await saveAccess(conn,uid,role,branchIds,rolePerms||b.permissions,b.preset);});
  await audit(req,'User Update',target.username);return{ok:true};});
 app.post('/users/:id/reset-password',{config:{rateLimit:{max:20,timeWindow:'15 minutes'}},
  schema:{body:{type:'object',required:['password'],additionalProperties:false,
   properties:{password:{type:'string',minLength:10,maxLength:128}}}}},async req=>{
  const uid=reqId(req.params.id,'User');
  const target=await one(`SELECT * FROM users WHERE id=?`,[uid]);
  if(!target)throw notFound('User not found');
  manageGuard(req,target);
  const pwErr=passwordError(req.body.password,target.username);if(pwErr)throw bad(pwErr);
  const r=await q(`UPDATE users SET password_hash=?,token_version=token_version+1,
   failed_attempts=0,locked_until=NULL WHERE id=?`,
   [await hashPassword(req.body.password),uid]);
  if(!r.affectedRows)throw notFound('User not found');
  await revokeAllSessions(uid);
  await audit(req,'User Password Reset',target.username);return{ok:true};});
 app.delete('/users/:id',{preHandler:adminOnly},async req=>{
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
