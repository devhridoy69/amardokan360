'use strict';
/* Branch delete password-confirmation unit test (mocked MariaDB).
   DELETE /api/branches/:id must require the current user's password,
   verified server-side with bcrypt: missing/wrong password deletes
   nothing, right password deletes, in-use guard still blocks, and
   repeated wrong passwords hit the route rate limit. */
process.env.NODE_ENV=process.env.NODE_ENV||'test';
const test=require('node:test');const assert=require('node:assert');
const bcrypt=require('bcryptjs');
const {preset}=require('../src/permissions');
const ADMIN_PW='AdminPass123';
const adminHash=bcrypt.hashSync(ADMIN_PW,10);
let branches,userCounts,dataCounts;
function resetBranches(){branches=new Map([
 [1,{id:1,name:'Main',status:'active'}],
 [2,{id:2,name:'Empty Branch',status:'active'}],
 [3,{id:3,name:'Busy Branch',status:'active'}],
 [4,{id:4,name:'Access-List User Branch',status:'active'}],
 [5,{id:5,name:'Data Branch',status:'active'}]]);
 // branch 3: 2 primary-branch users; branch 4: 1 user only via the
 // branch access list (user_branches); branch 5: data, no users.
 userCounts=new Map([[3,2],[4,1]]);dataCounts=new Map([[5,5]]);}
resetBranches();
function handler(sql,params=[]){
 const s=sql.replace(/\s+/g,' ').trim();
 if(s.startsWith('INSERT INTO activity_logs'))return{insertId:1,affectedRows:1};
 if(s.startsWith('DELETE FROM branches WHERE id=?')){
  const had=branches.delete(params[0]);return{affectedRows:had?1:0};}
 if(s.startsWith('DELETE FROM'))return{affectedRows:0};
 if(s.includes('FROM users u LEFT JOIN roles')){ // middleware requireAuth
  if(params[0]===1)return[{id:1,username:'admin',full_name:'Admin',role:'admin',
   branch_id:null,status:'active',token_version:0,branch_ids:null,perms:preset('all')}];
  return[{id:2,username:'staff1',full_name:'Staff One',role:'staff',
   branch_id:2,status:'active',token_version:0,branch_ids:[2],
   perms:{home:['view']}}];}
 if(s.includes('SELECT password_hash FROM users'))
  return params[0]===1?[{password_hash:adminHash}]:[];
 if(s.includes('SELECT id FROM branches WHERE id=?'))
  return branches.has(params[0])?[{id:params[0]}]:[];
 if(s.includes('SELECT COUNT(*) c FROM branches'))return[{c:branches.size}];
 if(s.includes('COUNT(DISTINCT')) // assigned-user guard (primary + access list)
  return[{c:userCounts.get(params[0])||0}];
 if(s.includes('FROM invoices WHERE branch_id')) // data guard
  return[{u:dataCounts.get(params[0])||0}];
 if(s.includes('FROM branches'))return[...branches.values()];
 return[];}
const fakeDb={pool:{end:async()=>{}},pingDb:async()=>true,
 q:async(sql,params)=>handler(sql,params),
 one:async(sql,params)=>handler(sql,params)[0]||null,
 tx:async fn=>fn(null)};
require.cache[require.resolve('../src/db')]={exports:fakeDb};
const {buildApp}=require('../src/app');
const {signToken}=require('../src/auth');
const adminTok=signToken({id:1,username:'admin',role:'admin',token_version:0});
const staffTok=signToken({id:2,username:'staff1',role:'staff',token_version:0});
const del=(app,url,token,payload)=>app.inject({method:'DELETE',url,payload,
 headers:{'content-type':'application/json',
  ...(token?{authorization:`Bearer ${token}`}:{})}});

test('branch delete: password required, wrong blocked, right deletes',async()=>{
 resetBranches();
 const app=buildApp({logger:false});
 // No password (body-less, browser style) -> clear error, nothing deleted
 let r=await del(app,'/api/branches/2',adminTok);
 assert.equal(r.statusCode,400);
 assert.match(r.json().error.message,/Password is required to delete a branch/);
 assert.ok(branches.has(2));
 // Wrong password -> clear error, nothing deleted
 r=await del(app,'/api/branches/2',adminTok,{password:'wrong-password'});
 assert.equal(r.statusCode,400);
 assert.match(r.json().error.message,/Incorrect password — branch was not deleted/);
 assert.ok(branches.has(2));
 // Right password -> deleted
 r=await del(app,'/api/branches/2',adminTok,{password:ADMIN_PW});
 assert.equal(r.statusCode,200);
 assert.ok(!branches.has(2));
 // Existing users block even with the right password, with the count
 r=await del(app,'/api/branches/3',adminTok,{password:ADMIN_PW});
 assert.equal(r.statusCode,400);
 assert.match(r.json().error.message,/This branch has 2 user\(s\) — delete or move all users to another branch first/);
 assert.ok(branches.has(3));
 // A user assigned only via the branch access list also blocks
 r=await del(app,'/api/branches/4',adminTok,{password:ADMIN_PW});
 assert.equal(r.statusCode,400);
 assert.match(r.json().error.message,/This branch has 1 user\(s\)/);
 assert.ok(branches.has(4));
 // After that user is moved/deleted, delete with password succeeds
 userCounts.delete(4);
 r=await del(app,'/api/branches/4',adminTok,{password:ADMIN_PW});
 assert.equal(r.statusCode,200);
 assert.ok(!branches.has(4));
 // Data guard still blocks a user-free branch with records
 r=await del(app,'/api/branches/5',adminTok,{password:ADMIN_PW});
 assert.equal(r.statusCode,400);
 assert.match(r.json().error.message,/Branch has data — set it Inactive instead/);
 assert.ok(branches.has(5));
 await app.close();});

test('branch delete: unauthenticated 401, staff 403',async()=>{
 resetBranches();
 const app=buildApp({logger:false});
 let r=await del(app,'/api/branches/2',null,{password:ADMIN_PW});
 assert.equal(r.statusCode,401);
 r=await del(app,'/api/branches/2',staffTok,{password:ADMIN_PW});
 assert.equal(r.statusCode,403);
 assert.ok(branches.has(2));
 await app.close();});

test('branch delete: repeated wrong passwords are rate-limited',async()=>{
 resetBranches();
 const app=buildApp({logger:false});
 let last=null;
 for(let i=0;i<11;i++)
  last=await del(app,'/api/branches/2',adminTok,{password:'wrong-'+i});
 assert.equal(last.statusCode,429);
 assert.ok(branches.has(2));
 await app.close();});
