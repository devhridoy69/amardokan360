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
// Dummy hash compare for unknown users: same timing, no user enumeration.
const DUMMY='$2a$12$C6UzMDM.H6dfI/f/IKcEeO7ZBpJkJkJkJkJkJkJkJkJkJkJkJkJk';
const checkPassword=(p,h)=>bcrypt.compare(p,h||DUMMY).catch(()=>false);
// Strong password policy (server-side, authoritative).
function passwordError(pw,username){
 pw=String(pw||'');
 if(pw.length<10)return 'Password must be at least 10 characters';
 if(pw.length>128)return 'Password is too long (max 128)';
 if(!/[a-z]/.test(pw)||!/[A-Z]/.test(pw)||!/\d/.test(pw))
  return 'Password needs uppercase, lowercase and a number';
 if(username&&pw.toLowerCase()===String(username).toLowerCase())
  return 'Password cannot be the User ID';
 if(/^(password|admin|123456|qwerty|letmein)/i.test(pw))return 'Password is too common';
 return null;}
module.exports={signToken,verifyToken,hashPassword,checkPassword,passwordError};
