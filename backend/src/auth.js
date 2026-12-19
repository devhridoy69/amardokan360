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
module.exports={signToken,verifyToken,hashPassword,checkPassword};
