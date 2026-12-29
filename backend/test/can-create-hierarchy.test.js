'use strict';
/* Can Create User ID hierarchy:
   Super Admin (top, always Yes) > lokman/Admin (explicit stored
   Yes/No, manages non-Admin users below him) > Yes creator (subset
   only). No must persist, block creation, and block granting Yes. */
process.env.NODE_ENV=process.env.NODE_ENV||'test';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
let JSDOM=null;try{({JSDOM}=require('jsdom'));}catch(e){}

let state;
function reset(){
 const user=(id,username,role,can,created_by,branch_id=null)=>({
  id,username,full_name:username,email:null,mobile:null,role,
  role_id:null,branch_id,status:'active',token_version:0,
  can_create_users:can,created_by});
 state={
  users:new Map([
   [1,user(1,'admin','superadmin',1,null)],
   [2,user(2,'lokman','admin',1,1)],
   [3,user(3,'staffno','staff',0,2,1)],
   [4,user(4,'staffyes','staff',1,2,1)],
   [5,user(5,'creator','staff',1,2,1)],
   [6,user(6,'child','staff',0,5,1)],
   [7,user(7,'admin2','admin',0,1)],
  ]),
  perms:new Map([
   [1,{}],
   [2,{home:['view'],newinvoice:['view','create'],stock:['view'],
       users:['view','create','edit']}],
   [3,{home:['view'],newinvoice:['view','create']}],
   [4,{home:['view'],newinvoice:['view','create']}],
   [5,{home:['view'],newinvoice:['view','create'],stock:['view']}],
   [6,{home:['view']}],
   [7,{home:['view']}],
  ]),
  branches:new Map([[3,[1]],[4,[1]],[5,[1]],[6,[1]]]),
  inserted:[],nextId:100};}
reset();
function handler(sql,params=[]){
 const s=sql.replace(/\s+/g,' ').trim();
 if(s.startsWith('INSERT INTO activity_logs'))return{insertId:1,affectedRows:1};
 if(s.includes('FROM users u LEFT JOIN roles')&&s.includes('JSON_OBJECTAGG(up.page')){
  const u=state.users.get(params[0]);if(!u)return[];
  return[{...u,role_name:null,role_slug:null,role_is_system:null,
   role_permissions:null,branch_ids:state.branches.get(u.id)||[],
   perms:state.perms.get(u.id)||{}}];}
 if(s.startsWith('SELECT COUNT(*) c FROM users u'))
  return[{c:state.users.size}];
 if(s.includes('FROM users u LEFT JOIN branches')){
  const rows=s.includes('WHERE u.id=?')
   ?[state.users.get(params[0])].filter(Boolean)
   :[...state.users.values()];
  return rows.map(u=>({...u,role_name:null,role_slug:null,branch_name:null,
   branch_ids:JSON.stringify(state.branches.get(u.id)||[])}));}
 if(s.startsWith('SELECT * FROM users WHERE id=?')){
  const u=state.users.get(params[0]);return u?[u]:[];}
 if(s.includes("COUNT(*) c FROM users WHERE role IN ('admin','superadmin')"))
  return[{c:[...state.users.values()]
   .filter(u=>['admin','superadmin'].includes(u.role)&&u.status==='active').length}];
 if(s.startsWith('SELECT id FROM roles WHERE name=?'))return[];
 if(s.includes('FROM roles WHERE id=?'))return[];
 if(s.startsWith('SELECT id,status FROM branches'))
  return params.map(id=>({id,status:'active'}));
 if(s.startsWith('SELECT branch_id FROM user_branches'))
  return(state.branches.get(params[0])||[]).map(branch_id=>({branch_id}));
 if(s.includes('FROM user_permissions WHERE user_id=?'))
  return Object.entries(state.perms.get(params[0])||{})
   .map(([page,actions])=>({page,actions:JSON.stringify(actions)}));
 if(s.startsWith('INSERT INTO users')){
  const row={id:state.nextId++,username:params[0],full_name:params[2],
   email:params[3],mobile:params[4],role:params[5],role_id:params[6],
   branch_id:params[7],status:params[8],token_version:0,
   can_create_users:params[9],created_by:params[10]};
  state.users.set(row.id,row);state.inserted.push(row);
  state.perms.set(row.id,{});state.branches.set(row.id,[]);
  return{insertId:row.id,affectedRows:1};}
 if(s.startsWith('UPDATE users SET full_name=?')){
  const u=state.users.get(params[8]);if(!u)return{affectedRows:0};
  [u.full_name,u.email,u.mobile,u.role,u.role_id,u.branch_id,u.status,
   u.can_create_users]=params.slice(0,8);
  u.token_version++;return{affectedRows:1};}
 if(s.startsWith('DELETE FROM user_branches')){
  state.branches.set(params[0],[]);return{affectedRows:1};}
 if(s.startsWith('DELETE FROM user_permissions')){
  state.perms.set(params[0],{});return{affectedRows:1};}
 if(s.startsWith('INSERT IGNORE INTO user_branches')){
  const rows=state.branches.get(params[0])||[];
  if(!rows.includes(params[1]))rows.push(params[1]);
  state.branches.set(params[0],rows);return{affectedRows:1};}
 if(s.startsWith('INSERT INTO user_permissions')){
  const perms=state.perms.get(params[0])||{};
  perms[params[1]]=JSON.parse(params[2]);
  state.perms.set(params[0],perms);return{insertId:1,affectedRows:1};}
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
 return signToken({id:u.id,username:u.username,role:u.role,
  token_version:u.token_version});};
const req=(app,id,method,url,payload)=>app.inject({method,url,payload,
 headers:{authorization:`Bearer ${tok(id)}`}});
const createPayload=(username,extra={})=>({username,
 full_name:username,password:'test-pass-123',role:'staff',
 branch_ids:[1],permissions:{home:['view']},can_create_users:false,
 ...extra});

test('migration preserves existing Admin/Super Admin creation power',()=>{
 const sql=fs.readFileSync(path.join(__dirname,
  '../../database/migrations/2026-12-29-can-create-users.sql'),'utf8');
 assert.match(sql,/UPDATE users SET can_create_users=1/);
 assert.match(sql,/role IN \('admin','superadmin'\)/);
 const root=path.join(__dirname,'../..');
 const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
 const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
 const client=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
 assert.equal(html,appHtml);
 assert.match(client,/canCreateUsers: role === "Super Admin" \|\| !!u\.can_create_users/);
 assert.ok(!html.includes('data-orig-admin'));
 assert.match(html,/canCreateUsers:canCreateUsers/);
 assert.match(html,/Only Super Admin can grant the Admin role/);});

test('Super Admin sets Admin Yes/No and it persists',async()=>{
 reset();const app=buildApp({logger:false});
 let r=await req(app,1,'PUT','/api/users/2',{can_create_users:false});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(state.users.get(2).can_create_users,0);
 r=await req(app,1,'GET','/api/users/2');
 assert.equal(r.statusCode,200,r.body);
 assert.equal(r.json().user.can_create_users,false);
 r=await req(app,1,'PUT','/api/users/2',{can_create_users:true});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(state.users.get(2).can_create_users,1);
 r=await req(app,1,'GET','/api/users');
 assert.equal(r.json().users.find(u=>u.username==='lokman').can_create_users,true);
 await app.close();});

test('Admin No cannot create or grant Yes, but can revoke lower user',async()=>{
 reset();state.users.get(2).can_create_users=0;
 const app=buildApp({logger:false});
 let r=await req(app,2,'POST','/api/users',createPayload('blocked1'));
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/User creation is not allowed/);
 assert.equal(state.inserted.length,0);
 r=await req(app,2,'PUT','/api/users/3',{can_create_users:true});
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/cannot grant user-creation permission/);
 assert.equal(state.users.get(3).can_create_users,0);
 r=await req(app,2,'PUT','/api/users/4',{can_create_users:false});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(state.users.get(4).can_create_users,0);
 await app.close();});

test('Lokman Yes grants staff Yes; staff creates subset only',async()=>{
 reset();const app=buildApp({logger:false});
 let r=await req(app,2,'PUT','/api/users/3',{can_create_users:true});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(state.users.get(3).can_create_users,1);
 r=await req(app,3,'POST','/api/users',createPayload('subset1',{
  permissions:{home:['view'],newinvoice:['view','create']}}));
 assert.equal(r.statusCode,201,r.body);
 assert.equal(state.inserted[0].created_by,3);
 r=await req(app,3,'POST','/api/users',createPayload('excess1',{
  permissions:{home:['view'],purchase:['view']}}));
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/cannot grant permissions you do not have/);
 r=await req(app,3,'POST','/api/users',createPayload('excess2',{
  branch_ids:[2]}));
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/only assign branches you have access to/);
 assert.equal(state.inserted.length,1);
 await app.close();});

test('Admin sets staff No and creation is blocked',async()=>{
 reset();const app=buildApp({logger:false});
 let r=await req(app,2,'PUT','/api/users/4',{can_create_users:false});
 assert.equal(r.statusCode,200,r.body);
 r=await req(app,4,'POST','/api/users',createPayload('blocked2'));
 assert.equal(r.statusCode,403,r.body);
 assert.equal(state.inserted.length,0);
 await app.close();});

test('non-Admin Yes passes Yes and revokes own created user only',async()=>{
 reset();const app=buildApp({logger:false});
 let r=await req(app,5,'POST','/api/users',createPayload('child2',{
  permissions:{home:['view'],stock:['view']},can_create_users:true}));
 assert.equal(r.statusCode,201,r.body);
 const child2=state.inserted[0];
 assert.equal(child2.can_create_users,1);
 assert.equal(child2.created_by,5);
 r=await req(app,5,'POST','/api/users',createPayload('excess3',{
  permissions:{home:['view'],purchase:['view']}}));
 assert.equal(r.statusCode,403,r.body);
 r=await req(app,5,'PUT',`/api/users/${child2.id}`,{can_create_users:false});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(state.users.get(child2.id).can_create_users,0);
 r=await req(app,child2.id,'POST','/api/users',createPayload('blocked3'));
 assert.equal(r.statusCode,403,r.body);
 r=await req(app,5,'PUT','/api/users/3',{can_create_users:true});
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/only manage users you created/);
 await app.close();});

test('hierarchy protection and Admin subset/legacy behaviour',async()=>{
 reset();const app=buildApp({logger:false});
 let r=await req(app,1,'PUT','/api/users/1',{can_create_users:false});
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/Super Admin cannot change their own permission/);
 r=await req(app,1,'POST','/api/users',createPayload('boss2',{role:'superadmin'}));
 assert.equal(r.statusCode,403,r.body);
 r=await req(app,1,'PUT','/api/users/3',{role:'superadmin'});
 assert.equal(r.statusCode,403,r.body);
 r=await req(app,2,'PUT','/api/users/1',{full_name:'Nope'});
 assert.equal(r.statusCode,403,r.body);
 r=await req(app,2,'PUT','/api/users/7',{can_create_users:true});
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/Only Super Admin can manage an Admin user/);
 r=await req(app,2,'PUT','/api/users/2',{can_create_users:false});
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/cannot change your own/);
 r=await req(app,2,'POST','/api/users',createPayload('adminnew',{role:'admin'}));
 assert.equal(r.statusCode,403,r.body);
 assert.match(r.body,/Only Super Admin can create or promote an Admin user/);
 r=await req(app,1,'POST','/api/users',createPayload('adminno',{
  role:'admin',branch_ids:[1],can_create_users:false}));
 assert.equal(r.statusCode,201,r.body);
 assert.equal(state.inserted.at(-1).role,'admin');
 assert.equal(state.inserted.at(-1).can_create_users,0);
 // Explicit Admin ticks are the subset ceiling.
 r=await req(app,2,'POST','/api/users',createPayload('excess4',{
  permissions:{home:['view'],purchase:['view']}}));
 assert.equal(r.statusCode,403,r.body);
 // Admin with explicit empty ticks grants nothing beyond them
 // (legacy all-access is backfilled by migration, not by role).
 state.perms.set(2,{});
 r=await req(app,2,'POST','/api/users',createPayload('legacyok',{
  branch_ids:[2],permissions:{home:['view'],purchase:['view']}}));
 assert.equal(r.statusCode,403,r.body);
 await app.close();});

const BOOT={
 user:{id:1,username:'admin',full_name:'Admin',role:'superadmin',role_id:1,
  status:'active',branch_id:null,branches:[{id:1,name:'Main Branch'}],
  permissions:{},can_create_users:true},
 current_branch_id:1,
 branches:[{id:1,name:'Main Branch',code:'BR01',status:'active'}],
 users:[
  {id:1,username:'admin',full_name:'Admin',role:'superadmin',role_id:1,
   status:'active',branch_id:null,branch_ids:[],permissions:{},
   can_create_users:true},
  {id:2,username:'lokman',full_name:'Lokman',role:'admin',role_id:2,
   status:'active',branch_id:null,branch_ids:[],
   permissions:{home:['view'],users:['view','edit']},
   can_create_users:true},
  {id:3,username:'staffno',full_name:'Staff No',role:'staff',role_id:4,
   status:'active',branch_id:1,branch_ids:[1],
   permissions:{home:['view']},can_create_users:false}],
 products:[],customers:[],suppliers:[],
 accounts:[{id:1,name:'Cash',branch_id:1,balance:0,type:'Cash'}],
 invoices:[],purchases:[],damages:[],collections:[],expenses:[],
 supplier_payments:[],transfers:[],drafts:[],dashboard:{},
 roles:[1,2,3,4,5].map(i=>({id:i,
  slug:['superadmin','admin','manager','staff','custom'][i-1],
  name:['Super Admin','Admin','Manager','Staff','Custom'][i-1],
  base_role:['superadmin','admin','manager','staff','staff'][i-1],
  is_system:1,permissions:null,user_count:0})),
 totals:{sales:[],returns:[],exchanges:[],purchases:[],expenses:[],
  collections:[],supplier_payments:[],damages:[],sale_items:[],
  return_items:[],purchase_items:[],purchase_return_items:[],
  exchange_items:[],cash:[],advance_bookings:[],customer_due:[],
  supplier_due:[],deleted_invoices:[]},
 quotations:[],warehouses:[],warehouse_stock:[],pos_today_sales:[],
 section_errors:{},deleted_reports:[]};
const jsonRes=(obj,status=200)=>({ok:status<300,status,
 headers:{get:()=>null},json:async()=>obj,
 text:async()=>JSON.stringify(obj)});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function loadUi(boot){
 const calls=[];
 const root=path.join(__dirname,'../..');
 const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
 const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
 const dom=new JSDOM(html,{url:'https://lokmansupershop.com/',
  runScripts:'dangerously',pretendToBeVisual:true,
  beforeParse(w){
   w.fetch=async(u,opts={})=>{const url=String(u);
    calls.push({url,method:opts.method||'GET',body:opts.body});
    if(url.includes('/api/health'))return jsonRes({ok:true,db:true});
    if(url.includes('/api/auth/refresh'))return jsonRes({token:'t',csrf:'c'});
    if(url.includes('/api/bootstrap'))
     return jsonRes(JSON.parse(JSON.stringify(boot)));
    if(url.includes('/api/users/'))return jsonRes({ok:true});
    return jsonRes({ok:true});};}});
 const w=dom.window;w.eval(api);await wait(2200);
 return{w,calls,close:()=>w.close()};}

test('frontend Admin Edit shows stored Yes, saves No, reopen shows No',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 let ui=await loadUi(BOOT);
 try{
  const target=ui.w.S.users.find(u=>u.userId==='lokman');
  assert.equal(target.canCreateUsers,true);
  ui.w.App.userModal(target.id);await wait(300);
  const cc=ui.w.document.getElementById('uf-can-create');
  assert.equal(cc.value,'1');
  assert.equal(cc.disabled,false);
  cc.value='0';
  const form=ui.w.document.querySelector('#modalBox form');
  form.dispatchEvent(new ui.w.Event('submit',{bubbles:true,cancelable:true}));
  await wait(400);
  const yes=[...ui.w.document.querySelectorAll('#modalBox button')]
   .find(b=>/Yes, Update User/.test(b.textContent));
  assert.ok(yes,'confirm update shown');yes.click();await wait(2200);
  const put=ui.calls.find(c=>c.method==='PUT'&&c.url.includes('/api/users/2'));
  assert.ok(put,'PUT Admin user fired');
  assert.equal(JSON.parse(put.body).can_create_users,false);
 }finally{ui.close();}
 const bootNo=JSON.parse(JSON.stringify(BOOT));
 bootNo.users[1].can_create_users=false;
 ui=await loadUi(bootNo);
 try{
  const target=ui.w.S.users.find(u=>u.userId==='lokman');
  assert.equal(target.canCreateUsers,false);
  ui.w.App.userModal(target.id);await wait(300);
  const cc=ui.w.document.getElementById('uf-can-create');
  assert.equal(cc.value,'0');
  assert.equal(cc.disabled,false);
 }finally{ui.close();}});
