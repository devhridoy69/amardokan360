'use strict';
/* Session hardening: short-lived access JWT (frontend memory only, never
   localStorage) + rotating httpOnly refresh cookie. Refresh tokens are
   stored only as SHA-256 hashes.

   Multi-tab / multi-device: every login is its own token FAMILY, and a
   user may hold unlimited families (tabs share one family via the cookie
   jar; each device/browser profile logs in as a new family). Rotation
   revokes the presented token with revoke_reason='rotation' and issues a
   successor in the same family. A second tab that still presents the
   just-rotated token within ROTATION_GRACE_SECONDS (its refresh was
   already in flight when the first tab rotated) is issued another token
   in the same family instead of being logged out — the successor stays
   valid too, so both tabs keep working whichever Set-Cookie lands last.
   Reuse outside that grace window (or of a logout/password-revoked
   token) revokes ONLY that family: other devices keep working and
   token_version is NOT bumped, so live access tokens elsewhere survive.

   CSRF: double-submit token, stable per family — a deterministic HMAC of
   the family id under the JWT secret. Rotation therefore never changes
   the CSRF token, so concurrent tabs cannot invalidate each other's
   header/cookie pair. A fresh login (new family) gets a fresh CSRF. */
const crypto=require('crypto');const {q,one,tx}=require('./db');const cfg=require('./config');
const REFRESH_COOKIE='ad360_refresh',CSRF_COOKIE='ad360_csrf';
const ROTATION_GRACE_SECONDS=120;
// Absolute session cap: one login (one family) lives at most 12 hours
// from the moment of login, however often it refreshes. Rotation only
// ever shortens the successor's life to the family's remaining time.
const SESSION_MAX_SECONDS=12*3600;
const sha=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const rand=()=>crypto.randomBytes(32).toString('base64url');
const csrfForFamily=family=>crypto.createHmac('sha256',cfg.jwtSecret)
 .update('ad360-csrf:'+family).digest('base64url');
function parseCookies(req){const out={};for(const part of String(req.headers.cookie||'').split(';')){
 const i=part.indexOf('=');if(i>0)out[part.slice(0,i).trim()]=decodeURIComponent(part.slice(i+1).trim());}return out;}
function isHttps(req){return req.protocol==='https'||req.headers['x-forwarded-proto']==='https'||cfg.isProd;}
function cookie(req,name,value,{maxAge,path='/',httpOnly=true}={}){
 return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; SameSite=Strict`+
  (httpOnly?'; HttpOnly':'')+(isHttps(req)?'; Secure':'');}
function setSessionCookies(req,reply,raw,family,maxAge){
 const age=Math.max(0,Math.floor(maxAge));
 reply.header('Set-Cookie',[
  cookie(req,REFRESH_COOKIE,raw,{maxAge:age,path:'/api/auth'}),
  cookie(req,CSRF_COOKIE,csrfForFamily(family),{maxAge:age,httpOnly:false})]);}
async function insertToken(conn,userId,family,remainingSeconds){
 const raw=rand();
 const secs=Math.max(1,Math.floor(remainingSeconds));
 const r=await q(`INSERT INTO refresh_tokens(user_id,token_hash,family,expires_at)
   VALUES(?,?,?,DATE_ADD(NOW(),INTERVAL ? SECOND))`,[userId,sha(raw),family,secs],conn);
 return{raw,id:r.insertId};}
async function issueSession(req,reply,user,family){
 const fam=family||crypto.randomUUID();
 const{raw}=await insertToken(null,user.id,fam,SESSION_MAX_SECONDS);
 setSessionCookies(req,reply,raw,fam,SESSION_MAX_SECONDS);
 return{csrf:csrfForFamily(fam),expiresIn:SESSION_MAX_SECONDS};}
async function clearSession(req,reply){
 reply.header('Set-Cookie',[
  cookie(req,REFRESH_COOKIE,'',{maxAge:0,path:'/api/auth'}),
  cookie(req,CSRF_COOKIE,'',{maxAge:0,httpOnly:false})]);}
const safeEqual=(a,b)=>!!a&&!!b&&String(a).length===String(b).length&&
 crypto.timingSafeEqual(Buffer.from(String(a)),Buffer.from(String(b)));
// Double-submit check only (cookie === header). rotateSession additionally
// binds the pair to the presented token's family.
function csrfOk(req){return safeEqual(parseCookies(req)[CSRF_COOKIE],
 req.headers['x-csrf-token']);}
function csrfOkForFamily(req,family){
 const expected=csrfForFamily(family);
 return safeEqual(parseCookies(req)[CSRF_COOKIE],expected)&&
  safeEqual(req.headers['x-csrf-token'],expected);}
async function revokeFamily(conn,family,reason){
 await q(`UPDATE refresh_tokens SET revoked_at=NOW(),revoke_reason=?
   WHERE family=? AND revoked_at IS NULL`,[reason,family],conn);}
// Rotate: returns {user,csrf} or null. Atomic: the presented row is
// locked (FOR UPDATE) and claimed with a conditional UPDATE inside one
// transaction, so two tabs refreshing the same token at the same moment
// cannot both rotate it — the loser takes the grace path below.
async function rotateSession(req,reply){
 const raw=parseCookies(req)[REFRESH_COOKIE];
 if(!raw)return null;
 const out=await tx(async conn=>{
  // Lock only the token row; the user row is read unlocked afterwards so
  // rotation never deadlocks against user edits / password changes.
  let row=await one(`SELECT * FROM refresh_tokens WHERE token_hash=? FOR UPDATE`,
   [sha(raw)],conn);
  if(!row)return null;
  // CSRF failure changes no state: a tab with a stale/missing CSRF pair
  // must not kill the family for every other tab.
  if(!csrfOkForFamily(req,row.family))return null;
  const user=await one(`SELECT id,username,role,token_version,status
    FROM users WHERE id=?`,[row.user_id],conn);
  if(!user||user.status!=='active')return null;
  // Absolute 12h cap from the family's first token (= the login).
  // Judged on the database clock. Refresh can never extend past it.
  const fam=await one(`SELECT TIMESTAMPDIFF(SECOND,NOW(),
      DATE_ADD(MIN(created_at),INTERVAL ? SECOND)) AS remaining
    FROM refresh_tokens WHERE family=?`,[SESSION_MAX_SECONDS,row.family],conn);
  const remaining=fam?Number(fam.remaining):0;
  if(!(remaining>0)){await revokeFamily(conn,row.family,'expired');return null;}
  const issue=async()=>{
   const next=await insertToken(conn,row.user_id,row.family,remaining);
   return{user:{id:user.id,username:user.username,role:user.role,
    token_version:user.token_version},raw:next.raw,family:row.family,
    nextId:next.id,expiresIn:remaining};};
  if(!row.revoked_at){
   // Grace/expiry are judged on the database clock, not app-server time.
   const fresh=await one(`SELECT (expires_at>NOW()) AS not_expired
     FROM refresh_tokens WHERE id=?`,[row.id],conn);
   if(!fresh||!Number(fresh.not_expired))return null;
   const claim=await q(`UPDATE refresh_tokens
     SET revoked_at=NOW(),revoke_reason='rotation',rotated_at=NOW()
     WHERE id=? AND revoked_at IS NULL`,[row.id],conn);
   if(claim.affectedRows){
    const issued=await issue();
    await q(`UPDATE refresh_tokens SET replaced_by_id=? WHERE id=?`,
     [issued.nextId,row.id],conn);
    return issued;}
   // Lost a concurrent claim (another tab rotated first): re-read the
   // row and fall through to the revoked-token handling below.
   row=await one(`SELECT * FROM refresh_tokens WHERE id=? FOR UPDATE`,
    [row.id],conn);
   if(!row||!row.revoked_at)return null;}
  // Presented token is already revoked.
  if(row.revoke_reason==='rotation'){
   const g=await one(`SELECT (COALESCE(rotated_at,revoked_at)>=
      NOW()-INTERVAL ? SECOND) AS in_grace
     FROM refresh_tokens WHERE id=?`,[ROTATION_GRACE_SECONDS,row.id],conn);
   if(g&&Number(g.in_grace)){
    // Concurrent tab: only honour the grace window while the family is
    // still alive (an active, unexpired successor exists). The
    // successor is locked so a simultaneous logout/revoke serializes
    // against this check instead of racing the insert.
    const successor=await one(`SELECT id FROM refresh_tokens
      WHERE family=? AND revoked_at IS NULL AND expires_at>NOW()
      ORDER BY id DESC LIMIT 1 FOR UPDATE`,[row.family],conn);
    if(successor)return issue();}}
  // Reuse after the grace window, or of a token revoked by logout /
  // password change / an earlier reuse: kill this family only. Other
  // devices (other families) and token_version stay untouched.
  await revokeFamily(conn,row.family,'reuse');
  return null;});
 if(!out)return null;
 setSessionCookies(req,reply,out.raw,out.family,out.expiresIn);
 return{user:out.user,csrf:csrfForFamily(out.family),expiresIn:out.expiresIn};}
// Logout revokes the presented token's whole family (every tab of this
// browser profile), never the user's other devices. Presenting an
// already-rotated token still logs the family out.
async function revokeSession(req){
 const raw=parseCookies(req)[REFRESH_COOKIE];
 if(!raw)return;
 try{await tx(async conn=>{
  const row=await one(`SELECT family FROM refresh_tokens WHERE token_hash=?`,
   [sha(raw)],conn);
  if(!row)return;
  // Lock the family's rows first so a concurrent rotation/grace issue
  // serializes against the logout instead of slipping a token past it.
  await q(`SELECT id FROM refresh_tokens WHERE family=? FOR UPDATE`,
   [row.family],conn);
  await revokeFamily(conn,row.family,'logout');});}catch{}}
// Password change/reset: every family of the user dies (callers also
// bump token_version so live access JWTs die immediately).
async function revokeAllSessions(userId,reason='password',conn){
 const run=q(`UPDATE refresh_tokens SET revoked_at=NOW(),revoke_reason=?
   WHERE user_id=? AND revoked_at IS NULL`,[reason,userId],conn);
 // Inside a caller's transaction a failure must roll the password
 // change back too; standalone, revocation stays best-effort.
 if(conn)await run;else await run.catch(()=>{});}
module.exports={issueSession,clearSession,rotateSession,revokeSession,
 revokeAllSessions,csrfOk,csrfForFamily,sha,ROTATION_GRACE_SECONDS,
 SESSION_MAX_SECONDS};
