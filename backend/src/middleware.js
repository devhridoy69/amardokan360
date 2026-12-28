'use strict';
const {verifyToken}=require('./auth');const {one}=require('./db');
const {can,preset,sanitizePerms,canExchangeReturn}=require('./permissions');
const {entityScope,assertEntityBranch,newEntityBranch,entityBranchUpdate}=require('./branch-scope');const {HttpError,forbidden,id}=require('./helpers');
function fail(reply,status,code,message){return reply.code(status).send({error:{code,message}});}
// Auth: verify JWT, then load live user + branch access + granular
// permissions from MariaDB (one indexed query). Deactivation, permission
// or password change (token_version bump) takes effect immediately.
async function requireAuth(request,reply){
 const h=request.headers.authorization||'';
 const token=h.startsWith('Bearer ')?h.slice(7):null;
 if(!token)return fail(reply,401,'UNAUTHORIZED','Login required');
 let payload;try{payload=verifyToken(token);}
 catch{return fail(reply,401,'UNAUTHORIZED','Session expired, please login again');}
 if(!id(payload&&payload.sub))
  return fail(reply,401,'UNAUTHORIZED','Session expired, please login again');
 let user;
 try{user=await one(`SELECT u.id,u.username,u.full_name,u.email,u.mobile,u.role,u.role_id,u.branch_id,u.status,
   u.token_version,u.can_create_users,u.created_by,
   r.name role_name,r.slug role_slug,r.is_system role_is_system,r.permissions role_permissions,
   (SELECT JSON_ARRAYAGG(ub.branch_id) FROM user_branches ub WHERE ub.user_id=u.id) branch_ids,
   (SELECT JSON_OBJECTAGG(up.page,up.actions) FROM user_permissions up WHERE up.user_id=u.id) perms
  FROM users u LEFT JOIN roles r ON r.id=u.role_id WHERE u.id=?`,[payload.sub]);}
 catch(e){request.log.error(e);return fail(reply,503,'DATABASE','Database unavailable');}
 if(!user||user.status!=='active'||Number(payload.tv||0)!==Number(user.token_version||0))
  return fail(reply,401,'UNAUTHORIZED','Session expired, please login again');
 const parse=v=>{try{return typeof v==='string'?JSON.parse(v):v;}catch{return null;}};
 // Only strict positive-integer branch ids survive: a planted string/
 // object/float in user_branches JSON must never widen branch access.
 user.branch_ids=[...new Set((Array.isArray(parse(user.branch_ids))
  ?parse(user.branch_ids):[]).map(id).filter(Boolean))];
 if(user.branch_id&&!user.branch_ids.includes(Number(user.branch_id)))
  user.branch_ids.push(Number(user.branch_id));
 const rolePerms=parse(user.role_permissions);
 // Stored user_permissions are sanitized on load too: a stale/planted
 // adminpanel/serverinfo (or unknown/prototype) page must never become
 // effective for a non-admin just because it sits in the DB.
 const storedPerms=Object.fromEntries(Object.entries(parse(user.perms)||{})
  .map(([page,acts])=>[page,typeof acts==='string'?parse(acts):acts]));
 // Role is a name only — manually ticked user_permissions rule.
 // Super Admin always all. Admin title alone grants nothing: explicit
 // saved ticks rule; a legacy Admin with no saved ticks keeps all
 // until Super Admin saves a tick set for that Admin user.
 user.permissions=user.role==='superadmin'?preset('all')
  :user.role==='admin'&&!Object.keys(storedPerms).length?preset('all')
  :sanitizePerms(storedPerms,user.role);
 delete user.perms;delete user.role_permissions;request.user=user;}
function requirePerm(page,action){return async(request,reply)=>{
 if(!can(request.user,page,action))return fail(reply,403,'FORBIDDEN','Permission required — ask Admin');};}
function requireAnyPerm(pairs){return async(request,reply)=>{
 if(!pairs.some(([page,action])=>can(request.user,page,action)))return fail(reply,403,'FORBIDDEN','Permission required — ask Admin');};}
function requireRole(...roles){return async(request,reply)=>{
 if(!roles.includes(request.user.role))return fail(reply,403,'FORBIDDEN','Permission required — ask Admin');};}
const adminOnly=requireRole('admin','superadmin');
// Branch lock: admin any/all; others only assigned branches. Returns branchId
// or null=all (admin / multi-branch report). Throws 403 on foreign branch.
function resolveBranch(request,requested,{required=false}={}){
 const u=request.user;const req=id(requested);
 if(requested!=null&&requested!==''&&requested!=='all'&&!req)
  throw new HttpError(400,'VALIDATION','Invalid branch_id');
 if(['admin','superadmin'].includes(u.role)){request.branchId=req; 
  if(required&&!req)throw new HttpError(400,'VALIDATION','branch_id is required');
  return req;}
 if(req&&!u.branch_ids.includes(req))throw forbidden('You can only access your assigned branch');
 const branchId=req||(u.branch_ids.length===1?u.branch_ids[0]:null);
 if(required&&!branchId)throw new HttpError(400,'VALIDATION','branch_id is required');
 request.branchId=branchId;return branchId;}
// SQL fragment + params restricting a branch column to allowed branches.
function branchScope(request,column='branch_id'){
 const u=request.user;
 if(request.branchId)return{sql:`${column}=?`,params:[request.branchId]};
 if(['admin','superadmin'].includes(u.role))return{sql:'1=1',params:[]};
 if(!u.branch_ids.length)return{sql:'1=0',params:[]};
 return{sql:`${column} IN (${u.branch_ids.map(()=>'?').join(',')})`,params:[...u.branch_ids]};}
function requireExcRet(kind){return async(request,reply)=>{
 if(!canExchangeReturn(request.user,kind))return fail(reply,403,'FORBIDDEN','Permission required — ask Admin');};}
module.exports={fail,requireAuth,requirePerm,requireAnyPerm,requireExcRet,requireRole,adminOnly,resolveBranch,branchScope,entityScope,assertEntityBranch,newEntityBranch,entityBranchUpdate};
