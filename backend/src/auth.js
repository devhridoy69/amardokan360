'use strict';
const jwt=require('jsonwebtoken');const bcrypt=require('bcryptjs');const crypto=require('crypto');
const cfg=require('./config');
function signToken(user){return jwt.sign(
 {sub:user.id,username:user.username,role:user.role,tv:user.token_version||0},
 cfg.jwtSecret,{expiresIn:cfg.jwtExpires,issuer:'amardokan360',audience:'amardokan360-pos',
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
