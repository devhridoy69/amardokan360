'use strict';
/* Session hardening: short-lived access JWT (frontend memory only, never
   localStorage) + rotating httpOnly refresh cookie. Refresh tokens are
   stored only as SHA-256 hashes; reuse of a rotated token revokes the
   whole family. CSRF: double-submit token for cookie-based refresh. */
const crypto=require('crypto');const {q,one}=require('./db');const cfg=require('./config');
const REFRESH_COOKIE='ad360_refresh',CSRF_COOKIE='ad360_csrf';
const sha=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const rand=()=>crypto.randomBytes(32).toString('base64url');
function parseCookies(req){const out={};for(const part of String(req.headers.cookie||'').split(';')){
 const i=part.indexOf('=');if(i>0)out[part.slice(0,i).trim()]=decodeURIComponent(part.slice(i+1).trim());}return out;}
function isHttps(req){return req.protocol==='https'||req.headers['x-forwarded-proto']==='https'||cfg.isProd;}
function cookie(req,name,value,{maxAge,path='/',httpOnly=true}={}){
 return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; SameSite=Strict`+
  (httpOnly?'; HttpOnly':'')+(isHttps(req)?'; Secure':'');}
async function issueSession(req,reply,user,family){
 const raw=rand(),csrf=rand(),fam=family||crypto.randomUUID();
 const days=cfg.refreshDays||14;
 await q(`INSERT INTO refresh_tokens(user_id,token_hash,family,expires_at)
   VALUES(?,?,?,DATE_ADD(NOW(),INTERVAL ? DAY))`,[user.id,sha(raw),fam,days]);
 reply.header('Set-Cookie',[
  cookie(req,REFRESH_COOKIE,raw,{maxAge:days*86400,path:'/api/auth'}),
  cookie(req,CSRF_COOKIE,csrf,{maxAge:days*86400,httpOnly:false})]);
 return csrf;}
async function clearSession(req,reply){
 reply.header('Set-Cookie',[
  cookie(req,REFRESH_COOKIE,'',{maxAge:0,path:'/api/auth'}),
  cookie(req,CSRF_COOKIE,'',{maxAge:0,httpOnly:false})]);}
function csrfOk(req){const c=parseCookies(req)[CSRF_COOKIE];
 const h=req.headers['x-csrf-token'];
 return !!c&&!!h&&c.length===String(h).length&&
  crypto.timingSafeEqual(Buffer.from(c),Buffer.from(String(h)));}
// Rotate: returns {user,csrf} or null. Reuse of revoked token => family kill.
async function rotateSession(req,reply){
 const raw=parseCookies(req)[REFRESH_COOKIE];
 if(!raw||!csrfOk(req))return null;
 const row=await one(`SELECT rt.*,u.username,u.role,u.token_version,u.status
   FROM refresh_tokens rt JOIN users u ON u.id=rt.user_id WHERE rt.token_hash=?`,[sha(raw)]);
 if(!row)return null;
 if(row.revoked_at){ // stolen/old token replayed: kill every session of user
  await q(`UPDATE refresh_tokens SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL`,[row.user_id]);
  await q(`UPDATE users SET token_version=token_version+1 WHERE id=?`,[row.user_id]);
  return null;}
 if(new Date(row.expires_at)<new Date()||row.status!=='active')return null;
 await q(`UPDATE refresh_tokens SET revoked_at=NOW() WHERE id=?`,[row.id]);
 const user={id:row.user_id,username:row.username,role:row.role,token_version:row.token_version};
 const csrf=await issueSession(req,reply,user,row.family);
 return{user,csrf};}
async function revokeSession(req){
 const raw=parseCookies(req)[REFRESH_COOKIE];
 if(raw)await q(`UPDATE refresh_tokens SET revoked_at=NOW() WHERE token_hash=?`,[sha(raw)]).catch(()=>{});}
async function revokeAllSessions(userId){
 await q(`UPDATE refresh_tokens SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL`,[userId]).catch(()=>{});}
module.exports={issueSession,clearSession,rotateSession,revokeSession,revokeAllSessions,csrfOk,sha};
