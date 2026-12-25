'use strict';
const jwt=require('jsonwebtoken');const bcrypt=require('bcryptjs');const crypto=require('crypto');
const cfg=require('./config');
// Access-token lifetime: JWT_EXPIRES_IN, but never past the session's
// absolute 12-hour cap (maxSeconds = seconds left in this login).
function jwtSeconds(v){const m=/^(\d+)\s*([smhd])?$/.exec(String(v||'').trim());
 if(!m)return 1800;return Number(m[1])*({s:1,m:60,h:3600,d:86400}[m[2]||'s']);}
function signToken(user,maxSeconds){
 let secs=jwtSeconds(cfg.jwtExpires);
 if(Number.isFinite(maxSeconds))secs=Math.min(secs,Math.floor(maxSeconds));
 secs=Math.max(1,secs);
 return jwt.sign(
 {sub:user.id,username:user.username,role:user.role,tv:user.token_version||0},
 cfg.jwtSecret,{expiresIn:secs,issuer:'amardokan360',audience:'amardokan360-pos',
  jwtid:crypto.randomUUID()});}
function verifyToken(token){return jwt.verify(token,cfg.jwtSecret,
 {issuer:'amardokan360',audience:'amardokan360-pos',algorithms:['HS256']});}
const hashPassword=p=>bcrypt.hash(p,cfg.bcryptRounds);
// Dummy hash compare for unknown users: same timing, no user
// enumeration. Generated at load with the configured cost so it
// matches real password hashes; a malformed/short dummy string
// would make bcrypt.compare return instantly and leak existence
// through response timing.
const DUMMY=bcrypt.hash(crypto.randomBytes(32).toString('hex'),cfg.bcryptRounds)
 .catch(()=>null);
const checkPassword=async(p,h)=>{
 const hash=h||await DUMMY;
 if(!hash)return false;
 return bcrypt.compare(p,hash).catch(()=>false);};
// Any non-empty password is allowed (max 128 characters).
function passwordError(pw){
 pw=String(pw||'');
 if(!pw)return 'Password is required';
 if(pw.length>128)return 'Password is too long (max 128)';
 return null;}
module.exports={signToken,verifyToken,hashPassword,checkPassword,passwordError};
