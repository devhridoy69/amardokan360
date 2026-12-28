'use strict';
/* Audit 17/18: multi-tab session rotation + partial branch/user PUT.
   Mocked MariaDB (stateful, like branch-delete.test.js): rotation is
   atomic-claim + 120s grace for concurrent tabs, reuse revokes only its
   own family (no token_version bump, other devices unaffected), CSRF is
   stable per family, logout kills only its family, password change
   kills all. Branch/user PUT: omitted fields preserve, explicit
   null/empty clears, role/role_id partial rules. */
process.env.NODE_ENV=process.env.NODE_ENV||'test';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const bcrypt=require('bcryptjs');
const PW='counter-pass';
const hash=bcrypt.hashSync(PW,10);
let state;
function reset(){state={
 users:new Map([
  [1,{id:1,username:'admin',password_hash:hash,full_name:'Admin',
    email:'admin@example.com',mobile:'01700000001',role:'admin',role_id:null,
    branch_id:null,status:'active',token_version:0,can_create_users:0,created_by:null,
    failed_attempts:0,locked_until:null}],
  [2,{id:2,username:'manager1',password_hash:hash,full_name:'Manager One',
    email:'manager@example.com',mobile:'01700000002',role:'manager',role_id:10,
    branch_id:1,status:'active',token_version:0,can_create_users:0,created_by:1,
    failed_attempts:0,locked_until:null}]]),
 roles:new Map([[10,{id:10,name:'Counter Lead',slug:'role-counter-lead',
   base_role:'manager',is_system:0,permissions:{home:['view']}}]]),
 branches:new Map([
  [1,{id:1,code:'MAIN',name:'Main Branch',address:'Addr 1',
    mobile:'01900000001',status:'inactive'}],
  [2,{id:2,code:'SECOND',name:'Second Branch',address:'Addr 2',
    mobile:'01900000002',status:'active'}]]),
 userBranches:[{user_id:2,branch_id:1}],
 tokens:[],nextTokenId:1};}
reset();
function handler(sql,params=[]){
 const s=sql.replace(/\s+/g,' ').trim();
 if(s.startsWith('INSERT INTO activity_logs'))return{insertId:1,affectedRows:1};
 // --- refresh_tokens ---
 if(s.startsWith('INSERT INTO refresh_tokens')){
  const row={id:state.nextTokenId++,user_id:params[0],token_hash:params[1],
   family:params[2],expires_at:new Date(Date.now()+params[3]*1000),
   created_at:new Date(),
   revoked_at:null,revoke_reason:null,replaced_by_id:null,rotated_at:null};
  state.tokens.push(row);return{insertId:row.id,affectedRows:1};}
 if(s.includes('AS remaining')){
  const rows=state.tokens.filter(t=>t.family===params[1]);
  if(!rows.length)return[{remaining:null}];
  const start=Math.min(...rows.map(t=>t.created_at.getTime()));
  return[{remaining:Math.floor((start+params[0]*1000-Date.now())/1000)}];}
 if(s.includes('FROM refresh_tokens WHERE token_hash=?')){
  const row=state.tokens.find(t=>t.token_hash===params[0]);
  return row?[row]:[];}
 if(s.includes('AS not_expired')){
  const row=state.tokens.find(t=>t.id===params[0]);
  return row?[{not_expired:row.expires_at>new Date()?1:0}]:[];}
 if(s.includes('AS in_grace')){
  const row=state.tokens.find(t=>t.id===params[1]);
  const at=row&&(row.rotated_at||row.revoked_at);
  return row?[{in_grace:at&&at>=new Date(Date.now()-params[0]*1000)?1:0}]:[];}
 if(s.includes('FROM refresh_tokens')&&s.includes('revoked_at IS NULL AND expires_at>NOW()')){
  const rows=state.tokens.filter(t=>t.family===params[0]&&!t.revoked_at
   &&t.expires_at>new Date()).sort((a,b)=>b.id-a.id);
  return rows.slice(0,1).map(t=>({id:t.id}));}
 if(s.startsWith('SELECT id FROM refresh_tokens WHERE family=?'))
  return state.tokens.filter(t=>t.family===params[0]).map(t=>({id:t.id}));
 if(s.startsWith('SELECT * FROM refresh_tokens WHERE id=?')){
  const row=state.tokens.find(t=>t.id===params[0]);return row?[row]:[];}
 if(s.includes("revoke_reason='rotation'")){
  const row=state.tokens.find(t=>t.id===params[0]);
  if(!row||row.revoked_at)return{affectedRows:0};
  row.revoked_at=new Date();row.rotated_at=new Date();
  row.revoke_reason='rotation';return{affectedRows:1};}
 if(s.startsWith('UPDATE refresh_tokens SET replaced_by_id=?')){
  const row=state.tokens.find(t=>t.id===params[1]);
  if(row)row.replaced_by_id=params[0];return{affectedRows:row?1:0};}
 if(s.startsWith('UPDATE refresh_tokens SET revoked_at=NOW(),revoke_reason=?')){
  let n=0;for(const t of state.tokens){
   const match=s.includes('WHERE family=?')
    ?t.family===params[1]:t.user_id===params[1];
   if(match&&!t.revoked_at){t.revoked_at=new Date();
    t.revoke_reason=params[0];n++;}}
  return{affectedRows:n};}
 // --- users / auth ---
 if(s.includes('FROM users u LEFT JOIN roles')){ // middleware requireAuth
  const u=state.users.get(params[0]);if(!u)return[];
  const r=u.role_id?state.roles.get(u.role_id):null;
  return[{...u,role_name:r?r.name:null,role_slug:r?r.slug:null,
   role_is_system:r?r.is_system:null,role_permissions:r?r.permissions:null,
   branch_ids:state.userBranches.filter(x=>x.user_id===u.id)
    .map(x=>x.branch_id),perms:null}];}
 if(s.startsWith('SELECT password_hash FROM users')){
  const u=state.users.get(params[0]);
  return u?[{password_hash:u.password_hash}]:[];}
 if(s.includes('FROM users WHERE username=?')){
  const u=[...state.users.values()].find(x=>x.username===params[0]);
  return u?[u]:[];}
 if(s.startsWith('SELECT id,username,role,token_version,status FROM users')){
  const u=state.users.get(params[0]);return u?[u]:[];}
 if(s.startsWith('SELECT * FROM users WHERE id=?')){
  const u=state.users.get(params[0]);return u?[u]:[];}
 if(s.includes("COUNT(*) c FROM users WHERE role='admin'"))
  return[{c:[...state.users.values()]
   .filter(u=>u.role==='admin'&&u.status==='active').length}];
 if(s.startsWith('UPDATE users SET full_name=?')){
  const u=state.users.get(params[8]);if(!u)return{affectedRows:0};
  [u.full_name,u.email,u.mobile,u.role,u.role_id,u.branch_id,u.status,
   u.can_create_users]=params.slice(0,8);
  u.token_version++;return{affectedRows:1};}
 if(s.startsWith('UPDATE users SET password_hash=?,token_version')){
  const u=state.users.get(params[1]);if(!u)return{affectedRows:0};
  u.password_hash=params[0];u.token_version++;return{affectedRows:1};}
 if(s.startsWith('UPDATE users SET password_hash=?')){
  const u=state.users.get(params[1]);if(!u)return{affectedRows:0};
  u.password_hash=params[0];return{affectedRows:1};}
 if(s.startsWith('UPDATE users SET'))return{affectedRows:1};
 // --- roles / permissions / branches access ---
 if(s.includes('FROM roles WHERE id=?')){
  const r=state.roles.get(params[0]);return r?[r]:[];}
 if(s.includes('FROM user_permissions'))return[];
 if(s.startsWith('DELETE FROM user_branches')){
  state.userBranches=state.userBranches.filter(x=>x.user_id!==params[0]);
  return{affectedRows:1};}
 if(s.startsWith('DELETE FROM user_permissions'))return{affectedRows:0};
 if(s.startsWith('INSERT IGNORE INTO user_branches')){
  state.userBranches.push({user_id:params[0],branch_id:params[1]});
  return{affectedRows:1};}
 if(s.startsWith('INSERT INTO user_permissions'))return{affectedRows:1};
 if(s.startsWith('SELECT branch_id FROM user_branches'))
  return state.userBranches.filter(x=>x.user_id===params[0])
   .map(x=>({branch_id:x.branch_id}));
 if(s.startsWith('SELECT id,status FROM branches'))
  return params.map(id=>state.branches.get(id)).filter(Boolean)
   .map(b=>({id:b.id,status:b.status}));
 if(s.startsWith('SELECT id,name FROM branches'))
  return[...state.branches.values()].filter(b=>b.status==='active')
   .map(b=>({id:b.id,name:b.name}));
 if(s.includes('FROM user_branches ub JOIN branches'))return[];
 if(s.startsWith('SELECT * FROM branches WHERE id=?')){
  const b=state.branches.get(params[0]);return b?[{...b}]:[];}
 if(s.startsWith('UPDATE branches SET')){
  const b=state.branches.get(params[5]);if(!b)return{affectedRows:0};
  if(params[0]&&[...state.branches.values()]
   .some(x=>x.id!==b.id&&x.code===params[0])){
   const e=new Error('dup');e.code='ER_DUP_ENTRY';throw e;}
  [b.code,b.name,b.address,b.mobile,b.status]=params.slice(0,5);
  return{affectedRows:1};}
 return[];}
const fakeDb={pool:{end:async()=>{}},pingDb:async()=>true,
 q:async(sql,params)=>handler(sql,params),
 one:async(sql,params)=>handler(sql,params)[0]||null,
 tx:async fn=>fn(null)};
require.cache[require.resolve('../src/db')]={exports:fakeDb};
const {buildApp}=require('../src/app');
const {signToken}=require('../src/auth');
const adminTok=()=>signToken({id:1,username:'admin',role:'admin',
 token_version:state.users.get(1).token_version});
function jarOf(res,prev={}){
 const jar={...prev};
 for(const c of res.headers['set-cookie']||[]){
  const pair=c.split(';')[0],i=pair.indexOf('=');
  jar[pair.slice(0,i)]=decodeURIComponent(pair.slice(i+1));}
 return jar;}
const cookieHeader=jar=>Object.entries(jar)
 .map(([k,v])=>`${k}=${encodeURIComponent(v)}`).join('; ');
async function login(app,username='manager1'){
 const r=await app.inject({method:'POST',url:'/api/auth/login',
  payload:{username,password:PW}});
 assert.equal(r.statusCode,200,r.body);
 return{res:r,jar:jarOf(r),body:r.json()};}
const refresh=(app,jar,csrf)=>app.inject({method:'POST',
 url:'/api/auth/refresh',payload:{},
 headers:{cookie:cookieHeader(jar),
  'x-csrf-token':csrf!==undefined?csrf:(jar.ad360_csrf||'')}});

test('multi-device login, CSRF stable per family, rotation works',async()=>{
 reset();const app=buildApp({logger:false});
 const d1=await login(app),d2=await login(app);
 // unlimited devices: separate families, separate CSRF tokens
 assert.notEqual(d1.jar.ad360_csrf,d2.jar.ad360_csrf);
 assert.equal(new Set(state.tokens.map(t=>t.family)).size,2);
 assert.equal(d1.body.user.email,'manager@example.com');
 assert.equal(d1.body.user.mobile,'01700000002');
 const r1=await refresh(app,d1.jar);
 assert.equal(r1.statusCode,200,r1.body);
 const jar1b=jarOf(r1,d1.jar);
 assert.notEqual(jar1b.ad360_refresh,d1.jar.ad360_refresh); // rotated
 assert.equal(jar1b.ad360_csrf,d1.jar.ad360_csrf); // CSRF stable
 assert.equal(r1.json().csrf,d1.body.csrf);
 const r2=await refresh(app,d2.jar); // other device unaffected
 assert.equal(r2.statusCode,200,r2.body);
 await app.close();});

test('concurrent tabs: same token twice, stale token in grace',async()=>{
 reset();const app=buildApp({logger:false});
 const d=await login(app);
 // two tabs refresh the SAME cookie at the same moment
 const[a,b]=await Promise.all([refresh(app,d.jar),refresh(app,d.jar)]);
 assert.equal(a.statusCode,200,a.body);
 assert.equal(b.statusCode,200,b.body);
 const jarA=jarOf(a,d.jar),jarB=jarOf(b,d.jar);
 assert.equal(jarA.ad360_csrf,d.jar.ad360_csrf);
 assert.equal(jarB.ad360_csrf,d.jar.ad360_csrf);
 // both tabs keep working with their own successor
 assert.equal((await refresh(app,jarA)).statusCode,200);
 assert.equal((await refresh(app,jarB)).statusCode,200);
 // sequential stale presentation inside the grace window also works
 const d2=await login(app);
 const first=await refresh(app,d2.jar);
 assert.equal(first.statusCode,200);
 const stale=await refresh(app,d2.jar); // pre-rotation cookie
 assert.equal(stale.statusCode,200,stale.body);
 assert.equal((await refresh(app,jarOf(first,d2.jar))).statusCode,200);
 await app.close();});

test('reuse after grace revokes only that family, no tv bump',async()=>{
 reset();const app=buildApp({logger:false});
 const d1=await login(app),d2=await login(app);
 const rotated=await refresh(app,d1.jar);
 assert.equal(rotated.statusCode,200);
 const successorJar=jarOf(rotated,d1.jar);
 // age the rotated token past the 120s grace window
 const old=state.tokens.find(t=>t.revoke_reason==='rotation');
 old.rotated_at=new Date(Date.now()-121000);
 old.revoked_at=new Date(Date.now()-121000);
 const reuse=await refresh(app,d1.jar);
 assert.equal(reuse.statusCode,401);
 // whole family dead, including the live successor
 assert.equal((await refresh(app,successorJar)).statusCode,401);
 // other device untouched, token_version not bumped
 assert.equal(state.users.get(2).token_version,0);
 assert.equal((await refresh(app,d2.jar)).statusCode,200);
 const me=await app.inject({method:'GET',url:'/api/auth/me',
  headers:{authorization:`Bearer ${d2.body.token}`}});
 assert.equal(me.statusCode,200,me.body);
 assert.equal(me.json().user.email,'manager@example.com');
 assert.equal(me.json().user.mobile,'01700000002');
 await app.close();});

test('wrong CSRF is rejected without killing the family',async()=>{
 reset();const app=buildApp({logger:false});
 const d=await login(app);
 const badPair={...d.jar,ad360_csrf:'attacker-planted-value-000000'};
 assert.equal((await refresh(app,badPair)).statusCode,401);
 assert.equal((await refresh(app,d.jar,'wrong-header')).statusCode,401);
 assert.equal((await refresh(app,d.jar)).statusCode,200);
 await app.close();});

test('logout revokes only its family, stale-token logout too',async()=>{
 reset();const app=buildApp({logger:false});
 const d1=await login(app),d2=await login(app);
 let r=await app.inject({method:'POST',url:'/api/auth/logout',payload:{},
  headers:{authorization:`Bearer ${d1.body.token}`,
   cookie:cookieHeader(d1.jar)}});
 assert.equal(r.statusCode,200,r.body);
 assert.equal((await refresh(app,d1.jar)).statusCode,401);
 assert.equal((await refresh(app,d2.jar)).statusCode,200);
 // logout presenting a just-rotated (stale) cookie still ends the family
 const d3=await login(app);
 const rotated=await refresh(app,d3.jar);
 assert.equal(rotated.statusCode,200);
 r=await app.inject({method:'POST',url:'/api/auth/logout',payload:{},
  headers:{authorization:`Bearer ${rotated.json().token}`,
   cookie:cookieHeader(d3.jar)}});
 assert.equal(r.statusCode,200,r.body);
 assert.equal((await refresh(app,jarOf(rotated,d3.jar))).statusCode,401);
 await app.close();});

test('password change revokes every family and bumps tv',async()=>{
 reset();const app=buildApp({logger:false});
 const d1=await login(app),d2=await login(app);
 const r=await app.inject({method:'POST',
  url:'/api/auth/change-password',
  payload:{current_password:PW,new_password:'new-counter-pass'},
  headers:{authorization:`Bearer ${d1.body.token}`}});
 assert.equal(r.statusCode,200,r.body);
 assert.equal((await refresh(app,d1.jar)).statusCode,401);
 assert.equal((await refresh(app,d2.jar)).statusCode,401);
 assert.equal(state.users.get(2).token_version,1);
 assert.ok(state.tokens.every(t=>t.revoked_at
  &&t.revoke_reason==='password'));
 await app.close();});

test('branch PUT partial: omitted preserve, explicit clear',async()=>{
 reset();const app=buildApp({logger:false});
 const put=(id,payload)=>app.inject({method:'PUT',
  url:`/api/branches/${id}`,payload,
  headers:{authorization:`Bearer ${adminTok()}`}});
 let r=await put(1,{name:'Renamed Branch'});
 assert.equal(r.statusCode,200,r.body);
 let b=state.branches.get(1);
 assert.equal(b.name,'Renamed Branch');
 assert.equal(b.code,'MAIN'); // not wiped
 assert.equal(b.address,'Addr 1');
 assert.equal(b.mobile,'01900000001');
 assert.equal(b.status,'inactive'); // omitted status preserved
 r=await put(1,{});assert.equal(r.statusCode,200,r.body);
 assert.equal(state.branches.get(1).code,'MAIN');
 r=await put(1,{code:null,address:'',mobile:null});
 assert.equal(r.statusCode,200,r.body);
 b=state.branches.get(1);
 assert.equal(b.code,null);assert.equal(b.address,null);
 assert.equal(b.mobile,null);
 assert.equal(b.name,'Renamed Branch');assert.equal(b.status,'inactive');
 r=await put(1,{status:'active'});
 assert.equal(state.branches.get(1).status,'active');
 assert.equal(state.branches.get(1).name,'Renamed Branch');
 r=await put(1,{name:''});assert.equal(r.statusCode,400);
 r=await put(999,{name:'Ghost'});assert.equal(r.statusCode,404);
 // create still requires a name
 r=await app.inject({method:'POST',url:'/api/branches',
  payload:{code:'X1'},headers:{authorization:`Bearer ${adminTok()}`}});
 assert.equal(r.statusCode,400);
 await app.close();});

test('user PUT partial: contact fields and role/role_id rules',async()=>{
 reset();const app=buildApp({logger:false});
 const put=payload=>app.inject({method:'PUT',url:'/api/users/2',payload,
  headers:{authorization:`Bearer ${adminTok()}`}});
 const u=()=>state.users.get(2);
 let r=await put({full_name:'Manager Renamed'});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(u().full_name,'Manager Renamed');
 assert.equal(u().email,'manager@example.com'); // not wiped
 assert.equal(u().mobile,'01700000002');
 assert.equal(u().role,'manager');assert.equal(u().role_id,10);
 r=await put({email:null});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(u().email,null); // explicit clear
 assert.equal(u().mobile,'01700000002');
 assert.equal(u().full_name,'Manager Renamed'); // omitted preserves
 r=await put({mobile:''});
 assert.equal(u().mobile,null);
 assert.equal(u().full_name,'Manager Renamed');
 r=await put({});assert.equal(r.statusCode,200,r.body);
 assert.equal(u().role,'manager');assert.equal(u().role_id,10);
 // same base role + role_id omitted: custom role preserved
 r=await put({role:'manager'});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(u().role,'manager');assert.equal(u().role_id,10);
 // Permission rule: plain Admin cannot change role/permission;
 // only Super Admin can (and never their own).
 r=await put({role_id:null});
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/Only Super Admin can change user permission/);
 state.users.get(1).role='superadmin';
 // explicit role_id null clears, base role preserved (not forced staff)
 r=await put({role_id:null});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(u().role,'manager');assert.equal(u().role_id,null);
 // reassign custom role, then base-role change clears it
 r=await put({role_id:10});
 assert.equal(u().role,'manager');assert.equal(u().role_id,10);
 r=await put({role:'staff'});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(u().role,'staff');assert.equal(u().role_id,null);
 await app.close();});

test('static: grace, family-only revoke, refresh limit, me fields',()=>{
 const src=f=>fs.readFileSync(path.join(__dirname,'../src',f),'utf8');
 const session=src('session.js'),auth=src('routes/auth.js'),
  middleware=src('middleware.js');
 assert.match(session,/ROTATION_GRACE_SECONDS=120/);
 assert.match(session,/revoke_reason='rotation'/);
 assert.match(session,/csrfForFamily/);
 assert.doesNotMatch(session,/token_version=token_version\+1/);
 assert.doesNotMatch(session,/WHERE user_id=\? AND revoked_at IS NULL`\)\[row/);
 assert.match(auth,/auth\/refresh.*rateLimit:\{max:1000/s);
 assert.match(auth,/email:u\.email\|\|null,mobile:u\.mobile\|\|null/);
 assert.match(middleware,/u\.email,u\.mobile/);});

test('absolute 12h session cap: refresh cannot extend past login+12h',async()=>{
 reset();const app=buildApp({logger:false});
 const d=await login(app);
 assert.equal(d.body.session_expires_in,12*3600);
 const cookies=(d.res.headers['set-cookie']||[]).join(' ');
 assert.match(cookies,/Max-Age=43200/);
 // access token never outlives the remaining session
 const payload=JSON.parse(Buffer.from(
  signToken({id:2,username:'manager1',role:'manager',token_version:0},60)
  .split('.')[1],'base64url').toString());
 assert.equal(payload.exp-payload.iat,60);
 // age the family to 11h old: refresh works but only ~1h remains
 const loginAt=Date.now()-11*3600000;
 for(const t of state.tokens)t.created_at=new Date(loginAt);
 const r=await refresh(app,d.jar);
 assert.equal(r.statusCode,200,r.body);
 const left=r.json().session_expires_in;
 assert.ok(left<=3600&&left>3500,'remaining '+left);
 assert.match((r.headers['set-cookie']||[]).join(' '),
  new RegExp('Max-Age='+left+'\\b'));
 const successor=state.tokens[state.tokens.length-1];
 assert.ok(successor.expires_at.getTime()<=loginAt+12*3600000+2000,
  'successor expiry capped at login+12h');
 // past 12h: refresh refused, family revoked as expired
 for(const t of state.tokens)
  t.created_at=new Date(Date.now()-12*3600000-60000);
 const jar=jarOf(r,d.jar);
 assert.equal((await refresh(app,jar)).statusCode,401);
 assert.ok(state.tokens.every(t=>t.revoked_at));
 assert.ok(state.tokens.some(t=>t.revoke_reason==='expired'));
 // a fresh login (new family) still works and gets a full 12h
 const d2=await login(app);
 assert.equal(d2.body.session_expires_in,12*3600);
 assert.equal((await refresh(app,d2.jar)).statusCode,200);
 await app.close();});
