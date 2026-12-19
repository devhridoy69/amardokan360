'use strict';
const {one,q}=require('../db');const {signToken,checkPassword,hashPassword}=require('../auth');
const {requireAuth}=require('../middleware');const {preset}=require('../permissions');
const {bad,audit,clean}=require('../helpers');const cfg=require('../config');
async function publicUser(u){
 const branches=u.role==='admin'
  ?await q(`SELECT id,name FROM branches WHERE status='active' ORDER BY id`)
  :await q(`SELECT b.id,b.name FROM user_branches ub JOIN branches b ON b.id=ub.branch_id
     WHERE ub.user_id=? AND b.status='active' ORDER BY b.id`,[u.id]);
 let permissions=preset('all');
 if(u.role!=='admin'){permissions={};
  for(const r of await q(`SELECT page,actions FROM user_permissions WHERE user_id=?`,[u.id]))
   permissions[r.page]=typeof r.actions==='string'?JSON.parse(r.actions):r.actions;}
 return{id:u.id,username:u.username,full_name:u.full_name,role:u.role,
  branch_id:u.branch_id,branches,permissions};}
module.exports=async app=>{
 app.post('/auth/login',{schema:{body:{type:'object',required:['username','password'],
   additionalProperties:false,properties:{username:{type:'string',minLength:1,maxLength:60},
   password:{type:'string',minLength:1,maxLength:128}}}},
  config:{rateLimit:{max:20,timeWindow:'5 minutes'}}},async(req,reply)=>{
  const username=clean(req.body.username,60);
  const u=await one(`SELECT * FROM users WHERE username=?`,[username]);
  if(u?.locked_until&&new Date(u.locked_until)>new Date())
   return reply.code(429).send({error:{code:'LOCKED',message:'Too many failed attempts. Try again later.'}});
  const ok=u&&u.status==='active'&&await checkPassword(req.body.password,u.password_hash);
  if(!ok){
   if(u){const fails=(u.failed_attempts||0)+1;
    await q(`UPDATE users SET failed_attempts=?,
      locked_until=IF(? >= ?, DATE_ADD(NOW(),INTERVAL ? MINUTE), locked_until) WHERE id=?`,
     [fails,fails,cfg.loginMaxFails,cfg.loginLockMinutes,u.id]);}
   req.user=null;await audit(req,'Login Failed',username,null);
   return reply.code(401).send({error:{code:'UNAUTHORIZED',message:'Invalid User ID or password'}});}
  await q(`UPDATE users SET failed_attempts=0,locked_until=NULL,last_login_at=NOW() WHERE id=?`,[u.id]);
  req.user={id:u.id};await audit(req,'Login',u.username,u.branch_id);
  return{token:signToken(u),user:await publicUser(u)};});
 app.get('/auth/me',{preHandler:requireAuth},async req=>({user:await publicUser(req.user)}));
 app.post('/auth/logout',{preHandler:requireAuth},async req=>{
  await audit(req,'Logout',req.user.username);return{ok:true};});
 app.post('/auth/change-password',{preHandler:requireAuth,schema:{body:{type:'object',
   required:['current_password','new_password'],additionalProperties:false,properties:{
   current_password:{type:'string',maxLength:128},
   new_password:{type:'string',minLength:8,maxLength:128}}}}},async req=>{
  const u=await one(`SELECT password_hash FROM users WHERE id=?`,[req.user.id]);
  if(!await checkPassword(req.body.current_password,u.password_hash))
   throw bad('Current password is wrong');
  await q(`UPDATE users SET password_hash=?,token_version=token_version+1 WHERE id=?`,
   [await hashPassword(req.body.new_password),req.user.id]);
  await audit(req,'Password Change',req.user.username);
  return{ok:true,message:'Password changed. Please login again.'};});
};
module.exports.publicUser=publicUser;
