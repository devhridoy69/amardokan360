'use strict';
/* Permission effectiveness: exact ticks rule frontend + backend,
   matrix follows saved Menu Category Layout, Lokman/Admin entry,
   ABCD Can Create chain, Promo banner removed. */
process.env.NODE_ENV=process.env.NODE_ENV||'test';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
let JSDOM=null;try{({JSDOM}=require('jsdom'));}catch(e){}
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const P=require('../src/permissions');

test('backend can(): tick only, former fallbacks dead',()=>{
 const u=perms=>({role:'staff',permissions:perms});
 assert.equal(P.can(u({newproduct:['view','edit']}),'productlist','view'),false);
 assert.equal(P.can(u({productlist:['view']}),'productlist','view'),true);
 assert.equal(P.can(u({advancebooking:['view','print']}),'preorderpayment','view'),false);
 assert.equal(P.can(u({stocktransfer:['view','print']}),'stocktransferreport','view'),false);
 assert.equal(P.can(u({stock:['view']}),'stockcheck','view'),false);
 assert.equal(P.can(u({openingclosing:['view','print']}),'openingbalance','view'),false);
 assert.equal(P.can(u({purchase:['view']}),'costprice','view'),false);
 assert.equal(P.can(u({costprice:['view']}),'costprice','view'),true);
 assert.equal(P.can({role:'admin',permissions:{}},'users','delete'),false);
 assert.equal(P.can({role:'admin',permissions:{users:['delete']}},'users','delete'),true);
 assert.equal(P.can({role:'superadmin',permissions:{}},'serverinfo','view'),true);
 assert.equal(P.can({role:'admin',permissions:{serverinfo:['view']}},'serverinfo','view'),false);
 assert.equal(P.canExchangeReturn(u({invoicelist:['edit']}),'return'),false);
 assert.equal(P.canExchangeReturn(u({exchangereturn:['return']}),'return'),true);
 assert.equal(P.canExchangeReturn(u({exchangereturn:['return']}),'exchange'),false);
 // explicit empty survives sanitize (untick really saves)
 assert.deepEqual(P.sanitizePerms({home:[],users:['view','create']},'staff'),
  {home:[],users:['view']});
 assert.deepEqual(P.sanitizePerms({adminpanel:['view']},'staff'),{});
 const view=P.preset('view');
 assert.equal(view.openingdue,undefined);
 assert.equal(view.serverinfo,undefined);
 assert.equal(view.customdiscount,undefined);
 assert.deepEqual(view.home,['view']);
});

test('migration backfills legacy access once, then untick rules',()=>{
 const sql=fs.readFileSync(path.join(root,
  'database/migrations/2026-12-30-permission-effectiveness.sql'),'utf8');
 assert.match(sql,/__legacy_admin_all__/);
 assert.match(sql,/DELETE FROM user_permissions WHERE page='__legacy_admin_all__'/);
 for(const page of ['costprice','productlist','stocktransferreport',
  'preorderpayment','stockcheck','dashcard_sales','selfdashboard',
  'branchdashboard','adminpanel','users','backup','openingdue'])
  assert.ok(sql.includes(`'${page}'`),page);
 assert.match(sql,/DELETE FROM user_permissions WHERE page IN \('openingclosing','exchangeproduct','returninvoice'\)/);
 assert.match(sql,/up\.page='serverinfo' AND u\.role<>'superadmin'/);
 assert.match(sql,/JSON_REMOVE\(actions/);
});

/* ---- API chain fixture (mocked MariaDB) ---- */
let state;
function reset(){
 const user=(id,username,role,can,created_by,branch_id=null)=>({
  id,username,full_name:username,email:null,mobile:null,role,
  role_id:null,branch_id,status:'active',token_version:0,
  can_create_users:can,created_by});
 state={users:new Map([
   [1,user(1,'admin','superadmin',1,null)],
   [2,user(2,'lokman','admin',1,1)],
   [3,user(3,'lokmanno','admin',0,1)],
  ]),
  perms:new Map([[1,{}],
   [2,{home:['view'],newinvoice:['view','create'],stock:['view'],
       quotationbill:['view'],users:['view','edit','delete']}],
   [3,{home:['view'],users:['view','edit','delete']}]]),
  branches:new Map(),inserted:[],nextId:100};}
reset();
function handler(sql,params=[]){
 const s=sql.replace(/\s+/g,' ').trim();
 if(s.startsWith('INSERT INTO activity_logs'))return{insertId:1,affectedRows:1};
 if(s.includes('FROM users u LEFT JOIN roles')&&s.includes('JSON_OBJECTAGG(up.page')){
  const u=state.users.get(params[0]);if(!u)return[];
  return[{...u,role_name:null,role_slug:null,role_is_system:null,
   role_permissions:null,branch_ids:state.branches.get(u.id)||[],
   perms:state.perms.get(u.id)||{}}];}
 if(s.startsWith('SELECT COUNT(*) c FROM users u'))return[{c:state.users.size}];
 if(s.includes('FROM users u LEFT JOIN branches')){
  const rows=s.includes('WHERE u.id=?')
   ?[state.users.get(params[0])].filter(Boolean):[...state.users.values()];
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
const payload=(username,extra={})=>({username,full_name:username,
 password:'test-pass-123',role:'staff',branch_ids:[1],
 permissions:{home:['view']},can_create_users:false,...extra});

test('ABCD chain: subset only, Yes/No toggle, Lokman No revoke',async()=>{
 reset();const app=buildApp({logger:false});
 try{
  // Lokman (ABCD + Yes) creates User1 with AB + Yes
  let r=await req(app,2,'POST','/api/users',payload('user1',{
   can_create_users:true,
   permissions:{home:['view'],newinvoice:['view','create']}}));
  assert.equal(r.statusCode,201,r.body);
  const user1=state.inserted.at(-1).id;
  // excess permission blocked
  r=await req(app,2,'POST','/api/users',payload('excess',{
   permissions:{home:['view'],purchase:['view']}}));
  assert.equal(r.statusCode,403,r.body);
  // User1 creates User2 with A only + Yes; excess stock blocked
  r=await req(app,user1,'POST','/api/users',payload('excess2',{
   permissions:{home:['view'],stock:['view']}}));
  assert.equal(r.statusCode,403,r.body);
  r=await req(app,user1,'POST','/api/users',payload('user2',{
   can_create_users:true,permissions:{home:['view']}}));
  assert.equal(r.statusCode,201,r.body);
  const user2=state.inserted.at(-1).id;
  // User2 creates User3 with A
  r=await req(app,user2,'POST','/api/users',payload('user3',{
   permissions:{home:['view']}}));
  assert.equal(r.statusCode,201,r.body);
  // granting users ticks creator does not hold blocked
  r=await req(app,user1,'POST','/api/users',payload('excess3',{
   permissions:{home:['view'],users:['view','edit']}}));
  assert.equal(r.statusCode,403,r.body);
  // No: Lokman sets User1 No -> creation blocked immediately
  r=await req(app,2,'PUT',`/api/users/${user1}`,{can_create_users:false});
  assert.equal(r.statusCode,200,r.body);
  r=await req(app,user1,'POST','/api/users',payload('blocked1'));
  assert.equal(r.statusCode,403,r.body);
  // Yes again restores
  r=await req(app,2,'PUT',`/api/users/${user1}`,{can_create_users:true});
  assert.equal(r.statusCode,200,r.body);
  r=await req(app,user1,'POST','/api/users',payload('again1'));
  assert.equal(r.statusCode,201,r.body);
  // Admin Can Create No: cannot create or grant Yes, can revoke lower
  r=await req(app,3,'POST','/api/users',payload('blocked2'));
  assert.equal(r.statusCode,403,r.body);
  r=await req(app,3,'PUT',`/api/users/${user2}`,{can_create_users:false});
  assert.equal(r.statusCode,200,r.body);
  r=await req(app,3,'PUT',`/api/users/${user2}`,{can_create_users:true});
  assert.equal(r.statusCode,403,r.body);
  // nobody creates Super Admin
  r=await req(app,1,'POST','/api/users',payload('super2',{role:'superadmin'}));
  assert.equal(r.statusCode,403,r.body);
 }finally{await app.close();}
});

/* ---- Frontend jsdom: matrix order, Lokman entry, Promo banner ---- */
const BOOT={user:{id:2,username:'lokman',full_name:'Lokman',role:'admin',
  role_id:2,status:'active',branch_id:null,
  branches:[{id:1,name:'Main Branch'}],
  permissions:{home:['view'],selfdashboard:['view'],
   branchdashboard:['view'],newinvoice:['view','create'],
   multishopdiscount:['view','create','edit'],
   multishopstock:['view','create','edit'],
   users:['view','edit','delete'],adminpanel:['view']},
  can_create_users:true},
 current_branch_id:1,
 branches:[{id:1,name:'Main Branch',code:'BR01',status:'active'}],
 users:[
  {id:1,username:'admin',full_name:'Admin',role:'superadmin',role_id:1,
   status:'active',branch_id:null,branch_ids:[],permissions:{},
   can_create_users:true},
  {id:2,username:'lokman',full_name:'Lokman',role:'admin',role_id:2,
   status:'active',branch_id:null,branch_ids:[],
   permissions:{home:['view'],users:['view','edit','delete']},
   can_create_users:true},
  {id:3,username:'sales',full_name:'Sales',role:'staff',role_id:4,
   status:'active',branch_id:1,branch_ids:[1],created_by:2,
   permissions:{home:['view']},can_create_users:false}],
 products:[{id:1,name:'Water',barcode:'1213',group_name:'General',
  unit:'Pcs',buy_price:10,sell_price:20,alert_qty:1,status:'active',
  branch_qty:5,final_price:20,stock:[{branch_id:1,qty:5,discount:0}]}],
 customers:[],suppliers:[],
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
 headers:{get:()=>null},json:async()=>obj,text:async()=>JSON.stringify(obj)});
const wait=ms=>new Promise(r=>setTimeout(r,ms));

test('frontend: matrix layout order/renames, Lokman entry, Promo banner',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const dom=new JSDOM(html,{url:'https://lokmansupershop.com/',
  runScripts:'dangerously',pretendToBeVisual:true,
  beforeParse(w){w.fetch=async(u)=>{
   const url=String(u);
   if(url.includes('/api/health'))return jsonRes({ok:true,db:true});
   if(url.includes('/api/auth/refresh'))return jsonRes({token:'t',csrf:'c'});
   if(url.includes('/api/bootstrap'))
    return jsonRes(JSON.parse(JSON.stringify(BOOT)));
   return jsonRes({ok:true});};}});
 const w=dom.window;
 try{
  w.eval(api);
  for(let i=0;i<40&&w.eval('(currentUser()||{}).userId')!=='lokman';i++)
   await wait(250);
  assert.equal(w.eval('(currentUser()||{}).userId'),'lokman');
  w.eval('startSession()'); // as after a real login
  // Lokman/Admin entry: Admin Panel + Users + Add User visible
  assert.equal(w.eval('canAccessRoute("adminpanel")'),true,
   w.eval('JSON.stringify({u:currentUser(),auth:SESSION_AUTH,can:can("adminpanel","view"),manage:canManageUsers()})'));
  assert.equal(w.eval('canAccessRoute("users")'),true);
  assert.equal(w.eval('can("users","create")'),true);
  assert.equal(w.eval('canAccessRoute("serverinfo")'),false);
  const panel=w.eval('renderAdminPanel()');
  assert.match(panel,/Users &amp; Permissions|Users & Permissions/);
  // custom layout Dashboard > Sale > Quotation > Promo + renames
  w.eval(`applyMenuLayout({categories:[
   {id:'c1',label:'Dashboard',icon:'home',items:[['Home Renamed','home',1]]},
   {id:'c2',label:'Sale',icon:'file',items:[['POS Renamed','newinvoice',1],['Invoice List','invoicelist',0]]},
   {id:'c3',label:'Quotation',icon:'file',items:[['Quote Renamed','quotationbill',1]]},
   {id:'c4',label:'Promo',icon:'percent',items:[['Discount Renamed','multishopdiscount',1]]}],
   directModules:[{route:'stock',label:'Stock Direct',icon:'box'}],
   deleted:['recyclebin']})`);
  const sections=JSON.parse(w.eval(
   'JSON.stringify(permMatrixSections().map(s=>({label:s.label,rows:s.rows.map(r=>({route:r.route,label:r.label,state:r.state}))})))'));
  const labels=sections.map(s=>s.label);
  assert.ok(labels.indexOf('Dashboard')<labels.indexOf('Sale'));
  assert.ok(labels.indexOf('Sale')<labels.indexOf('Quotation'));
  assert.ok(labels.indexOf('Quotation')<labels.indexOf('Promo'));
  assert.equal(labels[1],'Direct Sidebar');
  assert.equal(labels.at(-1),'Deleted Modules');
  const allRows=sections.flatMap(s=>s.rows);
  const byRoute=r=>allRows.filter(x=>x.route===r);
  assert.equal(byRoute('stock').length,1);
  assert.equal(byRoute('stock')[0].label,'Stock Direct');
  assert.equal(byRoute('newinvoice')[0].label,'POS Renamed');
  assert.equal(byRoute('multishopdiscount')[0].label,'Discount Renamed');
  assert.equal(byRoute('invoicelist').length,0); // inactive hidden
  const hidden=JSON.parse(w.eval(
   'JSON.stringify(permMatrixSections().hiddenRoutes)'));
  assert.ok(hidden.includes('invoicelist'));
  assert.equal(byRoute('recyclebin')[0].state,'deleted');
  assert.equal(byRoute('customdiscount').length,1);
  assert.equal(byRoute('costprice').length,1);
  assert.equal(byRoute('dashcard_sales').length,1);
  // dashcards right after home in Dashboard section
  const dash=sections[0].rows.map(r=>r.route);
  assert.equal(dash[0],'home');
  assert.ok(dash.indexOf('dashcard_sales')>dash.indexOf('home'));
  // user modal: search matches renamed + original, Yes/No present
  w.eval('App.userModal()');await wait(300);
  const doc=w.document;
  const searchTexts=[...doc.querySelectorAll('.perm-page')]
   .map(el=>el.getAttribute('data-search'));
  assert.ok(searchTexts.some(t=>t.includes('pos renamed')&&t.includes('new invoice')));
  assert.ok(doc.getElementById('uf-can-create'));
  assert.ok(doc.querySelector('.perm-tools'));
  // Inactive modules hidden from matrix/search/counts, ticks kept
  w.eval(`applyMenuLayout({categories:[
   {id:'c1',label:'Dashboard',icon:'home',items:[['Dashboard','home',1]]},
   {id:'c2',label:'Sale',icon:'file',items:[['New Invoice','newinvoice',1],['Draft List','draftlist',0],['Advance Payment','preorderpayment',0]]},
   {id:'c3',label:'Only Inactive',icon:'file',items:[['Booking Cash','bookingcash',0]]},
   {id:'c4',label:'Quotation',icon:'file',items:[['Quotation','quotationbill',1]]},
   {id:'c5',label:'Promo',icon:'percent',items:[['Discount','multishopdiscount',1]]}],
   directModules:[],deleted:['recyclebin']})`);
  w.eval(`S.users.filter(u=>u.userId==='sales')[0].permissions=
   {home:['view'],newinvoice:['view'],draftlist:['view','edit'],
    preorderpayment:['view'],bookingcash:['view']}`);
  w.eval("App.userModal(S.users.filter(u=>u.userId==='sales')[0].id)");
  await wait(300);
  let pageText=[...doc.querySelectorAll('.perm-page')]
   .map(el=>el.textContent).join(' ');
  assert.doesNotMatch(pageText,/Draft List|Booking Cash|Inactive/);
  assert.ok(!doc.querySelector('.perm-act[data-route="draftlist"]'));
  assert.ok(!doc.querySelector('.perm-act[data-route="preorderpayment"]'));
  assert.ok(![...doc.querySelectorAll('.perm-mod-head')]
   .some(el=>el.textContent.includes('Only Inactive')));
  assert.ok([...doc.querySelectorAll('.perm-mod-head')]
   .some(el=>el.textContent.includes('Deleted Modules')));
  const saleSec=[...doc.querySelectorAll('.perm-mod')]
   .find(el=>el.querySelector('.perm-mod-head').textContent.includes('Sale'));
  assert.equal(saleSec.querySelector('.perm-mod-count').textContent,'1 / 3');
  w.eval("App.permSearch('draft')");
  assert.ok(![...doc.querySelectorAll('.perm-page')]
   .some(el=>el.style.display!=='none'&&
    el.getAttribute('data-search').includes('draft')));
  w.eval("App.permSearch('')");
  const hiddenTicks=()=>[...doc.querySelectorAll('.perm-hidden-act')]
   .map(el=>el.getAttribute('data-route')+':'+el.getAttribute('data-action'));
  assert.deepEqual(hiddenTicks().sort(),
   ['bookingcash:view','draftlist:edit','draftlist:view',
    'preorderpayment:view']);
  w.eval("App.permPreset('all')");
  assert.deepEqual(hiddenTicks().sort(),
   ['bookingcash:view','draftlist:edit','draftlist:view',
    'preorderpayment:view']);
  w.eval("App.permPreset('clear')");
  assert.deepEqual(hiddenTicks().sort(),
   ['bookingcash:view','draftlist:edit','draftlist:view',
    'preorderpayment:view']);
  // save payload keeps hidden inactive ticks exactly
  w.eval("App.saveUser({preventDefault(){}},"+
   "S.users.filter(u=>u.userId==='sales')[0].id)");
  const pending=JSON.parse(w.eval(
   'JSON.stringify(App._pendingUser.permissions)'));
  assert.deepEqual(pending.draftlist,['view','edit']);
  assert.deepEqual(pending.preorderpayment,['view']);
  assert.deepEqual(pending.bookingcash,['view']);
  // reactivation shows the same ticks again
  w.eval(`S.users.filter(u=>u.userId==='sales')[0].permissions=
   App._pendingUser.permissions`);
  w.eval(`applyMenuLayout({categories:[
   {id:'c1',label:'Dashboard',icon:'home',items:[['Dashboard','home',1]]},
   {id:'c2',label:'Sale',icon:'file',items:[['New Invoice','newinvoice',1],['Draft List','draftlist',1],['Advance Payment','preorderpayment',1]]}],
   directModules:[],deleted:[]})`);
  w.eval("App.userModal(S.users.filter(u=>u.userId==='sales')[0].id)");
  await wait(300);
  const tick=(route,action)=>doc.querySelector(
   `.perm-act[data-route="${route}"][data-action="${action}"]`);
  assert.ok(tick('draftlist','view').checked);
  assert.ok(tick('draftlist','edit').checked);
  assert.ok(tick('preorderpayment','view').checked);
  // Promo/Discount banner removed, form kept
  const disc=w.eval('renderMultiDiscount()');
  assert.doesNotMatch(disc,/ms-intro/);
  assert.match(disc,/Discount Amount/);
  assert.match(disc,/Multi Shop Discount/);
  const stock=w.eval('renderMultiStock()');
  assert.doesNotMatch(stock,/ms-intro/);
  assert.match(stock,/Multi Shop Stock Update/);
 }finally{w.close();}
});

test('mobile permission UI CSS present',()=>{
 assert.match(html,/@media\(max-width:860px\)\{[\s\S]{0,4000}\.grid2,\.grid2r/);
 assert.match(html,/\.perm-tools/);
 assert.match(html,/\.perm-panel/);
 assert.match(html,/id="uf-can-create"/);
});
