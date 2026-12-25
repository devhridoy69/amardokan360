'use strict';
const {one,q}=require('../db');const {signToken,checkPassword,hashPassword,passwordError}=require('../auth');
const {issueSession,clearSession,rotateSession,revokeSession,revokeAllSessions}=require('../session');
const {requireAuth}=require('../middleware');const {preset,sanitizePerms}=require('../permissions');
const {bad,audit,clean}=require('../helpers');const cfg=require('../config');
async function publicUser(u){
 const branches=['admin','superadmin'].includes(u.role)
  ?await q(`SELECT id,name FROM branches WHERE status='active' ORDER BY id`)
  :await q(`SELECT b.id,b.name FROM user_branches ub JOIN branches b ON b.id=ub.branch_id
     WHERE ub.user_id=? AND b.status='active' ORDER BY b.id`,[u.id]);
 let permissions=['admin','superadmin'].includes(u.role)?preset('all'):null,roleName=null;
 if(u.role_id){const rr=await one(`SELECT name,is_system,permissions FROM roles WHERE id=?`,[u.role_id]).catch(()=>null);
  if(rr){roleName=rr.name;
   if(!['admin','superadmin'].includes(u.role)&&!rr.is_system&&rr.permissions)
    permissions=sanitizePerms(typeof rr.permissions==='string'?JSON.parse(rr.permissions):rr.permissions,u.role);}}
 if(permissions===null){const raw={};
  for(const r of await q(`SELECT page,actions FROM user_permissions WHERE user_id=?`,[u.id]))
   raw[r.page]=typeof r.actions==='string'?JSON.parse(r.actions):r.actions;
  permissions=sanitizePerms(raw,u.role);}
 return{id:u.id,username:u.username,full_name:u.full_name,
  email:u.email||null,mobile:u.mobile||null,role:u.role,
  role_id:u.role_id||null,role_name:roleName,
  branch_id:u.branch_id,branches,permissions,can_create_users:['admin','superadmin'].includes(u.role)||!!u.can_create_users};}
module.exports=async app=>{
 app.post('/auth/login',{schema:{body:{type:'object',required:['username','password'],
   additionalProperties:false,properties:{username:{type:'string',minLength:1,maxLength:60},
   password:{type:'string',minLength:1,maxLength:128}}}},
  // 100/5min per IP: many POS terminals share one shop IP, so a tight
  // limit blocks legitimate counter logins. Per-account lockout below
  // (failed_attempts/locked_until) still stops password guessing.
  config:{rateLimit:{max:100,timeWindow:'5 minutes'}}},async(req,reply)=>{
  const username=clean(req.body.username,60);
  const u=await one(`SELECT * FROM users WHERE username=?`,[username]);
  const locked=!!(u?.locked_until&&new Date(u.locked_until)>new Date());
  // Always run bcrypt (dummy hash for unknown users), including while
  // locked, so neither the response nor its timing reveals whether
  // the User ID exists or is locked. A locked account gets the same
  // generic 401 as a wrong password — never a distinct 429. (The
  // IP-based rate limit above still returns 429; that reveals
  // nothing about any account.)
  const passwordOk=await checkPassword(req.body.password,u&&u.password_hash);
  const ok=!!u&&!locked&&u.status==='active'&&passwordOk;
  if(!ok){
   if(u&&!locked){ // atomic increment: parallel guesses cannot lose counts
    // Attempts while locked do not increment, so they cannot extend
    // the lock and keep the real user locked out indefinitely.
    // locked_until first: MySQL evaluates UPDATE assignments left to
    // right, so the IF must see the pre-increment count.
    await q(`UPDATE users SET
      locked_until=IF(failed_attempts+1 >= ?, DATE_ADD(NOW(),INTERVAL ? MINUTE), locked_until),
      failed_attempts=failed_attempts+1
      WHERE id=?`,[cfg.loginMaxFails,cfg.loginLockMinutes,u.id]);}
   req.user=null;await audit(req,'Login Failed',username,null);
   return reply.code(401).send({error:{code:'UNAUTHORIZED',message:'Invalid User ID or password'}});}
  await q(`UPDATE users SET failed_attempts=0,locked_until=NULL,last_login_at=NOW() WHERE id=?`,[u.id]);
  req.user={id:u.id};await audit(req,'Login',u.username,u.branch_id);
  const s=await issueSession(req,reply,u);
  return{token:signToken(u,s.expiresIn),csrf:s.csrf,
   session_expires_in:s.expiresIn,user:await publicUser(u)};});
 // 1000/5min per IP: every POS terminal/tab behind the one shop IP
 // refreshes on its own timer, so a tight limit logs counters out.
 // Refresh still needs a valid httpOnly token + family CSRF pair.
 app.post('/auth/refresh',{config:{rateLimit:{max:1000,timeWindow:'5 minutes'}}},async(req,reply)=>{
  const r=await rotateSession(req,reply);
  if(!r){await clearSession(req,reply);
   return reply.code(401).send({error:{code:'UNAUTHORIZED',message:'Session expired, please login again'}});}
  const u=await one(`SELECT * FROM users WHERE id=?`,[r.user.id]);
  return{token:signToken(u,r.expiresIn),csrf:r.csrf,
   session_expires_in:r.expiresIn,user:await publicUser(u)};});
 app.get('/auth/me',{preHandler:requireAuth},async req=>({user:await publicUser(req.user)}));
 app.post('/auth/logout',{preHandler:requireAuth},async(req,reply)=>{
  await revokeSession(req);await clearSession(req,reply);
  await audit(req,'Logout',req.user.username);return{ok:true};});
 app.post('/auth/change-password',{preHandler:requireAuth,config:{rateLimit:{max:10,timeWindow:'15 minutes'}},schema:{body:{type:'object',
   required:['current_password','new_password'],additionalProperties:false,properties:{
   current_password:{type:'string',maxLength:128},
   new_password:{type:'string',minLength:1,maxLength:128}}}}},async(req,reply)=>{
  const u=await one(`SELECT password_hash FROM users WHERE id=?`,[req.user.id]);
  if(!await checkPassword(req.body.current_password,u.password_hash))
   throw bad('Current password is wrong');
  if(req.body.current_password===req.body.new_password)
   throw bad('New password must be different from current password');
  const pwErr=passwordError(req.body.new_password,req.user.username);
  if(pwErr)throw bad(pwErr);
  await q(`UPDATE users SET password_hash=?,token_version=token_version+1,
    failed_attempts=0,locked_until=NULL WHERE id=?`,
   [await hashPassword(req.body.new_password),req.user.id]);
  await revokeAllSessions(req.user.id);await clearSession(req,reply);
  await audit(req,'Password Change',req.user.username);
  return{ok:true,message:'Password changed. Please login again.'};});
};
module.exports.publicUser=publicUser;
