'use strict';
/* Add User typed custom role + single Super Admin.
   Mocked MariaDB: POST /api/users with custom_role_name creates the
   role row and the user (role_id pointing at it) in one flow;
   duplicate role name conflicts without creating a user; creating or
   promoting another Super Admin is blocked for everyone. */
process.env.NODE_ENV=process.env.NODE_ENV||'test';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
let state;
function reset(){state={
 roles:new Map([[5,{id:5,name:'Cashier',slug:'role-cashier',base_role:'staff',
   is_system:0,permissions:{home:['view']}}],
  [6,{id:6,name:'Super Admin',slug:'superadmin',base_role:'superadmin',
   is_system:1,permissions:null}]]),
 users:new Map([[1,{id:1,username:'admin',full_name:'Admin',role:'superadmin',
   role_id:6,branch_id:null,status:'active',token_version:0,
   can_create_users:0,created_by:null}],
  [2,{id:2,username:'staff1',full_name:'Staff One',role:'staff',role_id:null,
   branch_id:1,status:'active',token_version:0,can_create_users:0,
   created_by:1}]]),
 insertedRoles:[],insertedUsers:[],userPerms:[],nextRoleId:50,nextUserId:99};}
reset();
function handler(sql,params=[]){
 const s=sql.replace(/\s+/g,' ').trim();
 if(s.startsWith('INSERT INTO activity_logs'))return{insertId:1,affectedRows:1};
 if(s.includes('FROM users u LEFT JOIN roles')){ // requireAuth
  const u=state.users.get(params[0]);if(!u)return[];
  const r=u.role_id?state.roles.get(u.role_id):null;
  return[{...u,role_name:r?r.name:null,role_slug:r?r.slug:null,
   role_is_system:r?r.is_system:null,role_permissions:r?r.permissions:null,
   branch_ids:u.branch_id?[u.branch_id]:[],perms:{home:['view']}}];}
 if(s.startsWith('SELECT id FROM roles WHERE name=?')){
  const r=[...state.roles.values()].find(x=>x.name===params[0]);
  return r?[{id:r.id}]:[];}
 if(s.includes('FROM roles WHERE id=?')){
  const r=state.roles.get(params[0]);return r?[r]:[];}
 if(s.startsWith('INSERT INTO roles')){
  const row={id:state.nextRoleId++,slug:params[0],name:params[1],
   base_role:params[2],is_system:params[3],
   permissions:JSON.parse(params[4]),created_by:params[5]};
  state.roles.set(row.id,row);state.insertedRoles.push(row);
  return{insertId:row.id,affectedRows:1};}
 if(s.startsWith('SELECT id,status FROM branches'))
  return params.map(id=>({id,status:'active'}));
 if(s.startsWith('INSERT INTO users')){
  const row={id:state.nextUserId++,username:params[0],full_name:params[2],
   role:params[5],role_id:params[6],branch_id:params[7],status:params[8]};
  state.users.set(row.id,{...row,token_version:0,can_create_users:0,
   created_by:params[10]});
  state.insertedUsers.push(row);return{insertId:row.id,affectedRows:1};}
 if(s.startsWith('SELECT * FROM users WHERE id=?')){
  const u=state.users.get(params[0]);return u?[u]:[];}
 if(s.startsWith('SELECT branch_id FROM user_branches'))return[{branch_id:1}];
 if(s.includes('FROM user_permissions'))return[];
 if(s.startsWith('UPDATE users SET full_name=?')){
  const u=state.users.get(params[8]);if(!u)return{affectedRows:0};
  [u.full_name,u.email,u.mobile,u.role,u.role_id,u.branch_id,u.status,
   u.can_create_users]=params.slice(0,8);return{affectedRows:1};}
 if(s.startsWith('INSERT INTO user_permissions')){
  state.userPerms.push({user_id:params[0],page:params[1],
   actions:JSON.parse(params[2])});return{insertId:1,affectedRows:1};}
 if(/^(INSERT|UPDATE|DELETE)/.test(s))return{insertId:1,affectedRows:1};
 return[];}
const fakeDb={pool:{end:async()=>{}},pingDb:async()=>true,
 q:async(sql,params)=>handler(sql,params),
 one:async(sql,params)=>handler(sql,params)[0]||null,
 tx:async fn=>fn(null)};
require.cache[require.resolve('../src/db')]={exports:fakeDb};
const {buildApp}=require('../src/app');
const {signToken}=require('../src/auth');
const tok=id=>{const u=state.users.get(id);
 return signToken({id:u.id,username:u.username,role:u.role,token_version:0});};
const post=(app,id,payload)=>app.inject({method:'POST',url:'/api/users',
 payload,headers:{authorization:`Bearer ${tok(id)}`}});

test('typed custom role name creates role + user with that role',async()=>{
 reset();const app=buildApp({logger:false});
 const r=await post(app,1,{username:'counter1',full_name:'Counter One',
  password:'counter-pass',role:'staff',role_id:null,
  custom_role_name:'Security',custom_role_base_role:'staff',
  branch_ids:[1],permissions:{home:['view'],newinvoice:['view','create']}});
 assert.equal(r.statusCode,201,r.body);
 assert.equal(state.insertedRoles.length,1);
 assert.equal(state.insertedRoles[0].name,'Security');
 assert.equal(state.insertedRoles[0].is_system,0);
 assert.deepEqual(state.insertedRoles[0].permissions,{},'role title carries no permissions');
 assert.equal(state.insertedUsers.length,1);
 assert.equal(state.insertedUsers[0].role_id,state.insertedRoles[0].id);
 assert.equal(r.json().role_id,state.insertedRoles[0].id);
 await app.close();});

test('duplicate typed role name conflicts, no user created',async()=>{
 reset();const app=buildApp({logger:false});
 const r=await post(app,1,{username:'counter2',full_name:'Counter Two',
  password:'counter-pass',role:'staff',role_id:null,
  custom_role_name:'Cashier',custom_role_base_role:'staff',
  branch_ids:[1],permissions:{home:['view']}});
 assert.equal(r.statusCode,409,r.body);
 assert.match(r.body,/already exists/);
 assert.equal(state.insertedUsers.length,0);
 assert.equal(state.insertedRoles.length,0);
 await app.close();});

test('nobody can create or promote another Super Admin',async()=>{
 reset();const app=buildApp({logger:false});
 const create=await post(app,1,{username:'boss2',full_name:'Boss Two',
  password:'boss-pass',role:'superadmin',role_id:6,branch_ids:[]});
 assert.equal(create.statusCode,403,create.body);
 assert.equal(state.insertedUsers.length,0);
 const promote=await app.inject({method:'PUT',url:'/api/users/2',
  payload:{role:'superadmin',role_id:6,branch_ids:[1]},
  headers:{authorization:`Bearer ${tok(1)}`}});
 assert.equal(promote.statusCode,403,promote.body);
 assert.equal(state.users.get(2).role,'staff');
 await app.close();});

test('Add Role saves role name only, permissions empty',async()=>{
 reset();const app=buildApp({logger:false});
 const r=await app.inject({method:'POST',url:'/api/roles',
  payload:{name:'Security',base_role:'staff',permissions:{}},
  headers:{authorization:`Bearer ${tok(1)}`}});
 assert.equal(r.statusCode,201,r.body);
 assert.equal(state.insertedRoles.length,1);
 assert.equal(state.insertedRoles[0].name,'Security');
 assert.deepEqual(state.insertedRoles[0].permissions,{});
 await app.close();});

test('selecting saved role: manual ticks only, role perms not auto-granted',async()=>{
 reset();const app=buildApp({logger:false});
 // Cashier role (id 5) carries home:view; manual tick is newinvoice only.
 const r=await post(app,1,{username:'counter3',full_name:'Counter Three',
  password:'counter-pass',role:'staff',role_id:5,branch_ids:[1],
  permissions:{newinvoice:['view','create']}});
 assert.equal(r.statusCode,201,r.body);
 assert.deepEqual(state.userPerms.map(x=>x.page),['newinvoice']);
 assert.deepEqual(state.userPerms[0].actions,['view','create']);
 await app.close();});

test('add user UI: role search/select/add title only, manual ticks',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
 const appHtml=fs.readFileSync(
  path.join(__dirname,'../../frontend/public/app.html'),'utf8');
 assert.equal(html,appHtml);
 assert.ok(!html.includes('__new_custom__'));
 assert.match(html,/id="uf-role-search"/);
 assert.match(html,/placeholder="Search role"/);
 assert.match(html,/App\.roleSearch/);
 assert.match(html,/App\.roleAddFromUser/);
 assert.match(html,/Role is a title only/);
 assert.match(html,/App\.addRoleNameModal\(\)[^<]*Add Role/);
 assert.match(html,/id="arn-name"/);
 assert.match(html,/placeholder="Role Name e\.g\. Security"/);
 assert.match(html,/Permissions are not auto-selected/);
 assert.ok(!/permPreset\(\'(admin|manager|staff|custom|view)\'\)">/.test(html));
 assert.ok(html.includes("Select All</button>"));
 assert.ok(html.includes("Select None</button>"));
 assert.match(html,/x\.slug!=="superadmin"/);
 assert.match(html,/Role title only/);
 const client=fs.readFileSync(
  path.join(__dirname,'../../frontend/public/api-client.js'),'utf8');
 assert.match(client,/custom_role_name: r\.customRoleName/);
 assert.match(client,/App\.saveRoleName/);
 assert.match(client,/permissions: \{\}/);
 assert.match(client,/Array\.isArray\(b\.roles\)/);});

test('Admin title alone grants nothing; explicit ticks rule, Super Admin all',()=>{
 const {can}=require('../src/permissions');
 const admin={role:'admin',permissions:{newinvoice:['view','create']}};
 assert.equal(can(admin,'newinvoice','create'),true);
 assert.equal(can(admin,'users','edit'),false);
 assert.equal(can({role:'superadmin',permissions:{}},'users','edit'),true);
});
