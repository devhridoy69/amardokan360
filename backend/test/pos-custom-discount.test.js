'use strict';
/* POS Custom Discount permission: ticked salesman may give extra
   discount down to Buy Price; unticked salesman sells at the product
   fixed price only (fixed branch discount still applies). */
process.env.NODE_ENV=process.env.NODE_ENV||'test';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
let JSDOM=null;try{({JSDOM}=require('jsdom'));}catch(e){}
const ROOT=path.join(__dirname,'..','..');

const SALE={home:['view'],newinvoice:['view','create'],
 invoicelist:['view','print'],draftlist:['view','edit','delete']};
let state;
function reset(){
 const user=(id,username,role,can=0,created_by=1)=>({id,username,
  full_name:username,email:null,mobile:null,role,role_id:null,
  branch_id:role==='staff'?1:null,status:'active',token_version:0,
  can_create_users:can,created_by});
 state={users:new Map([
   [1,user(1,'admin','superadmin',1,null)],
   [2,user(2,'lokman','admin',1)],              // explicit ticks + custom (migration)
   [3,user(3,'adminno','admin',1)],             // explicit ticks, unticked custom
   [4,user(4,'salesno','staff')],
   [5,user(5,'salesyes','staff')],
   [6,user(6,'creator','staff',1,2)],           // Can Create + Custom Discount
   [7,user(7,'creatorno','staff',1,2)],         // Can Create, no Custom Discount
   [8,user(8,'legacyadmin','admin',1)],         // no saved ticks = all
  ]),
  perms:new Map([
   [1,{}],
   [2,{...SALE,customdiscount:['view'],users:['view','create','edit']}],
   [3,{...SALE,users:['view','create','edit']}],
   [4,{...SALE}],
   [5,{...SALE,customdiscount:['view']}],
   [6,{...SALE,customdiscount:['view'],users:['view','create','edit']}],
   [7,{...SALE,users:['view','create','edit']}],
   [8,{}],
  ]),
  branches:new Map([[4,[1]],[5,[1]],[6,[1]],[7,[1]]]),
  invoices:new Map(),items:new Map(),nextInv:100,nextUser:100};}
reset();
function handler(sql,params=[]){
 const s=sql.replace(/\s+/g,' ').trim();
 if(s.startsWith('INSERT INTO activity_logs'))return{insertId:1,affectedRows:1};
 if(s.includes('FROM users u LEFT JOIN roles')&&s.includes('JSON_OBJECTAGG(up.page')){
  const u=state.users.get(params[0]);if(!u)return[];
  return[{...u,role_name:null,role_slug:null,role_is_system:null,
   role_permissions:null,branch_ids:state.branches.get(u.id)||[],
   perms:state.perms.get(u.id)||{}}];}
 if(s.startsWith('SELECT * FROM users WHERE id=?')){
  const u=state.users.get(params[0]);return u?[u]:[];}
 if(s.includes('FROM user_permissions WHERE user_id=?'))
  return Object.entries(state.perms.get(params[0])||{})
   .map(([page,actions])=>({page,actions:JSON.stringify(actions)}));
 if(s.startsWith('SELECT id,status FROM branches'))
  return params.map(id=>({id,status:'active'}));
 if(s.startsWith('SELECT branch_id FROM user_branches'))
  return(state.branches.get(params[0])||[]).map(branch_id=>({branch_id}));
 if(s.includes('FROM roles WHERE id=?'))return[];
 if(s.startsWith('SELECT id FROM roles WHERE name=?'))return[];
 if(s.includes('FROM closing_balances'))return[];
 if(s.includes('advance_booking_items'))return[{qty:0}];
 if(s.includes('FROM products p LEFT JOIN branch_stock'))
  return[{name:'Test Product',barcode:'1001',group_name:'General',
   unit:'Pcs',sell_price:100,buy_price:70,qty:1000,discount:10}];
 if(s.includes('FROM accounts'))
  return[{id:1,branch_id:1,status:'active',name:'Cash'}];
 if(s.startsWith('SELECT name FROM branches'))return[{name:'Main Branch'}];
 if(s.startsWith('SELECT v FROM settings'))return[{v:'1'}];
 if(s.startsWith('INSERT INTO invoices(')){
  const id=state.nextInv++;
  const inv={id,invoice_no:params[0],branch_id:params[1],
   customer_id:params[2],created_by:params[6],account_id:params[7],
   subtotal:params[8],discount:params[9],vat:params[10],
   transport:params[11],total_bill:params[12],cost_total:params[13],
   payment:params[14],due:params[15],sale_date:params[25],
   status:params[26],stock_reserved:params[27]};
  state.invoices.set(id,inv);state.items.set(id,[]);
  return{insertId:id,affectedRows:1};}
 if(s.startsWith('UPDATE invoices SET invoice_no=?')){
  const inv=state.invoices.get(params[1]);
  if(inv)inv.invoice_no=params[0];return{affectedRows:1};}
 if(s.startsWith('INSERT INTO invoice_items')){
  const invId=params[0];
  const rows=state.items.get(invId)||[];
  rows.push({invoice_id:invId,product_id:params[1],
   product_name:params[3]||params[2],rate:params[5]!==undefined&&s.includes('custom_barcode_id')?params[5]:params[4],
   discount:s.includes('custom_barcode_id')?params[6]:params[5],
   price:s.includes('custom_barcode_id')?params[7]:params[6],
   qty:s.includes('custom_barcode_id')?params[9]:params[8]});
  state.items.set(invId,rows);return{insertId:1,affectedRows:1};}
 if(s.includes('FROM invoices WHERE id=?')&&s.includes("status='draft'")){
  const inv=state.invoices.get(params[0]);
  return inv&&inv.status==='draft'?[inv]:[];}
 if(s.startsWith('SELECT * FROM invoice_items WHERE invoice_id=?'))
  return state.items.get(params[0])||[];
 if(s.startsWith('DELETE FROM invoice_items')){
  state.items.set(params[0],[]);return{affectedRows:1};}
 if(s.startsWith('DELETE FROM invoices WHERE id=?')){
  state.invoices.delete(params[0]);return{affectedRows:1};}
 if(s.startsWith('UPDATE invoices SET branch_id=?')){
  const inv=state.invoices.get(params[params.length-1]);
  if(inv){inv.branch_id=params[0];inv.subtotal=params[7];
   inv.discount=params[8];inv.total_bill=params[11];}
  return{affectedRows:1};}
 if(s.startsWith('INSERT INTO users')){
  const row={id:state.nextUser++,username:params[0],full_name:params[2],
   email:params[3],mobile:params[4],role:params[5],role_id:params[6],
   branch_id:params[7],status:params[8],token_version:0,
   can_create_users:params[9],created_by:params[10]};
  state.users.set(row.id,row);state.perms.set(row.id,{});
  state.branches.set(row.id,[]);return{insertId:row.id,affectedRows:1};}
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
const {preset,sanitizePerms,canCustomDiscount}=require('../src/permissions');
const tok=id=>{const u=state.users.get(id);
 return signToken({id:u.id,username:u.username,role:u.role,
  token_version:u.token_version});};
const req=(app,id,method,url,payload)=>app.inject({method,url,payload,
 headers:{authorization:`Bearer ${tok(id)}`}});
// Product: Sell 100, Buy 70, fixed branch discount 10 -> fixed price 90.
const saleBody=(extra={})=>({branch_id:1,walking_customer:true,
 customer_name:'Walk-in Customer',account_id:1,status:'completed',
 discount_value:0,discount_unit:'tk',transport_value:0,
 transport_unit:'tk',vat:0,payment:90,receive:90,
 items:[{product_id:1,qty:1,discount:10,sell_price:100}],...extra});

test('permission definition: presets never auto-grant staff/manager/view',()=>{
 assert.deepEqual(preset('all').customdiscount,['view']);
 assert.equal(preset('manager').customdiscount,undefined);
 assert.equal(preset('staff').customdiscount,undefined);
 assert.equal(preset('view').customdiscount,undefined);
 assert.deepEqual(sanitizePerms({customdiscount:['view']},'staff'),
  {customdiscount:['view']});
 assert.deepEqual(sanitizePerms({customdiscount:[]},'admin'),
  {customdiscount:[]},'explicit untick is kept');
 assert.equal(canCustomDiscount({role:'superadmin',permissions:{}}),true);
 assert.equal(canCustomDiscount({role:'staff',
  permissions:{customdiscount:['view']}}),true);
 assert.equal(canCustomDiscount({role:'staff',permissions:{}}),false);
 const sql=fs.readFileSync(path.join(ROOT,
  'database/migrations/2026-12-29-pos-custom-discount.sql'),'utf8');
 assert.match(sql,/INSERT INTO user_permissions/);
 assert.match(sql,/'customdiscount'/);
 assert.match(sql,/u\.role='admin'/);
 assert.match(sql,/EXISTS \(SELECT 1 FROM user_permissions/);
 assert.doesNotMatch(sql,/staff|manager/);});

test('backend: unticked salesman fixed price ok, extra discount blocked',async()=>{
 reset();const app=await buildApp();
 try{
  // fixed discount sale succeeds at 90
  let r=await req(app,4,'POST','/api/sales',saleBody());
  assert.equal(r.statusCode,201,r.body);
  assert.equal(r.json().invoice.total_bill,90);
  assert.equal(r.json().invoice.items[0].discount,10);
  const before=state.invoices.size;
  // extra item discount
  r=await req(app,4,'POST','/api/sales',saleBody({payment:80,receive:80,
   items:[{product_id:1,qty:1,discount:20,sell_price:100}]}));
  assert.equal(r.statusCode,400,r.body);
  assert.match(r.body,/Custom Discount permission required/);
  // invoice discount
  r=await req(app,4,'POST','/api/sales',saleBody({payment:85,receive:85,
   discount_value:5}));
  assert.equal(r.statusCode,400,r.body);
  assert.match(r.body,/Custom Discount permission required/);
  // manual rate reduction
  r=await req(app,4,'POST','/api/sales',saleBody({payment:80,receive:80,
   items:[{product_id:1,qty:1,discount:10,sell_price:90}]}));
  assert.equal(r.statusCode,400,r.body);
  assert.match(r.body,/Custom Discount permission required/);
  // offline-style queued submit (idempotency key) same gate
  r=await req(app,4,'POST','/api/sales',saleBody({payment:80,receive:80,
   idempotency_key:'offline-test-key-1',client_uuid:'offline-test-key-1',
   items:[{product_id:1,qty:1,discount:20,sell_price:100}]}));
  assert.equal(r.statusCode,400,r.body);
  assert.equal(state.invoices.size,before,'blocked sales create nothing');
 }finally{await app.close();}});

test('backend: ticked salesman discounts to Buy Price, never below',async()=>{
 reset();const app=await buildApp();
 try{
  let r=await req(app,5,'POST','/api/sales',saleBody({payment:70,receive:70,
   items:[{product_id:1,qty:1,discount:30,sell_price:100}]}));
  assert.equal(r.statusCode,201,r.body);
  assert.equal(r.json().invoice.total_bill,70);
  // manual rate reduction counts as discount, floor = Buy Price
  r=await req(app,5,'POST','/api/sales',saleBody({payment:70,receive:70,
   items:[{product_id:1,qty:1,discount:10,sell_price:80}]}));
  assert.equal(r.statusCode,201,r.body);
  assert.equal(r.json().invoice.total_bill,70);
  assert.equal(r.json().invoice.items[0].discount,30);
  // below Buy Price blocked
  r=await req(app,5,'POST','/api/sales',saleBody({payment:60,receive:60,
   items:[{product_id:1,qty:1,discount:40,sell_price:100}]}));
  assert.equal(r.statusCode,400,r.body);
  assert.match(r.body,/below Purchase Price/);
  // invoice discount cannot push below total Buy Price (clamped at 70)
  r=await req(app,5,'POST','/api/sales',saleBody({payment:70,receive:70,
   discount_value:50}));
  assert.equal(r.statusCode,201,r.body);
  assert.equal(r.json().invoice.total_bill,70);
 }finally{await app.close();}});

test('backend: Admin preserved, explicit untick blocks, Super Admin always',async()=>{
 reset();const app=await buildApp();
 try{
  const extra={payment:80,receive:80,
   items:[{product_id:1,qty:1,discount:20,sell_price:100}]};
  let r=await req(app,2,'POST','/api/sales',saleBody(extra)); // lokman explicit+tick
  assert.equal(r.statusCode,201,r.body);
  r=await req(app,8,'POST','/api/sales',saleBody(extra)); // legacy admin all
  assert.equal(r.statusCode,201,r.body);
  r=await req(app,1,'POST','/api/sales',saleBody(extra)); // super admin
  assert.equal(r.statusCode,201,r.body);
  r=await req(app,3,'POST','/api/sales',saleBody(extra)); // admin unticked
  assert.equal(r.statusCode,400,r.body);
  assert.match(r.body,/Custom Discount permission required/);
  r=await req(app,3,'POST','/api/sales',saleBody()); // fixed still ok
  assert.equal(r.statusCode,201,r.body);
 }finally{await app.close();}});

test('backend: draft gate + permitted draft completed by unticked blocked',async()=>{
 reset();const app=await buildApp();
 try{
  // unticked draft with extra discount blocked
  let r=await req(app,4,'POST','/api/sales',saleBody({status:'draft',
   payment:0,receive:0,
   items:[{product_id:1,qty:1,discount:20,sell_price:100}]}));
  assert.equal(r.statusCode,400,r.body);
  // unticked normal draft at fixed price works
  r=await req(app,4,'POST','/api/sales',saleBody({status:'draft',
   payment:0,receive:0}));
  assert.equal(r.statusCode,201,r.body);
  const ownDraft=r.json().invoice.id;
  // unticked draft update adding invoice discount blocked
  r=await req(app,4,'PUT','/api/drafts/'+ownDraft,
   saleBody({status:'draft',payment:0,receive:0,discount_value:5}));
  assert.equal(r.statusCode,400,r.body);
  assert.match(r.body,/Custom Discount permission required/);
  // permitted user draft with extra discount
  r=await req(app,5,'POST','/api/sales',saleBody({status:'draft',
   payment:0,receive:0,
   items:[{product_id:1,qty:1,discount:20,sell_price:100}]}));
  assert.equal(r.statusCode,201,r.body);
  const draftId=r.json().invoice.id;
  // unticked Admin completing it with the extra discount: blocked,
  // draft remains (staff may only complete their own draft anyway)
  r=await req(app,3,'POST','/api/sales',saleBody({payment:80,receive:80,
   draft_id:draftId,
   items:[{product_id:1,qty:1,discount:20,sell_price:100}]}));
  assert.equal(r.statusCode,400,r.body);
  assert.match(r.body,/Custom Discount permission required/);
  assert.ok(state.invoices.has(draftId),'draft not consumed by blocked sale');
 }finally{await app.close();}});

test('tick saves in DB and Can Create subset granting applies',async()=>{
 reset();const app=await buildApp();
 try{
  // Super Admin ticks salesman -> saved
  let r=await req(app,1,'PUT','/api/users/4',{full_name:'salesno',
   role:'staff',branch_ids:[1],status:'active',can_create_users:false,
   permissions:{...SALE,customdiscount:['view']}});
  assert.equal(r.statusCode,200,r.body);
  assert.deepEqual(state.perms.get(4).customdiscount,['view']);
  // now the salesman can discount (token_version bumped by update)
  r=await req(app,4,'POST','/api/sales',saleBody({payment:80,receive:80,
   items:[{product_id:1,qty:1,discount:20,sell_price:100}]}));
  assert.equal(r.statusCode,201,r.body);
  // creator WITH the tick may grant it
  r=await req(app,6,'POST','/api/users',{username:'newkid1',
   full_name:'newkid1',password:'test-pass-123',role:'staff',
   branch_ids:[1],can_create_users:false,
   permissions:{home:['view'],customdiscount:['view']}});
  assert.equal(r.statusCode,201,r.body);
  assert.deepEqual(state.perms.get(r.json().id).customdiscount,['view']);
  // creator WITHOUT the tick may not grant it
  r=await req(app,7,'POST','/api/users',{username:'newkid2',
   full_name:'newkid2',password:'test-pass-123',role:'staff',
   branch_ids:[1],can_create_users:false,
   permissions:{home:['view'],customdiscount:['view']}});
  assert.equal(r.statusCode,403,r.body);
  assert.match(r.body,/cannot grant permissions you do not have/);
 }finally{await app.close();}});

test('frontend: matrix row, presets, POS locks wired',()=>{
 const html=fs.readFileSync(path.join(ROOT,'index.html'),'utf8');
 const appHtml=fs.readFileSync(path.join(ROOT,'frontend/public/app.html'),'utf8');
 assert.equal(html,appHtml,'index.html identical to app.html');
 assert.ok(html.includes('["customdiscount","Custom Discount","v"]'),
  'Custom Discount tick under Invoice');
 assert.ok(html.includes('if(r!=="customdiscount")o[r]=["view"]'),
  'view preset excludes custom discount');
 assert.ok(html.includes('"expensesubhead","customdiscount"'),
  'manager preset excludes custom discount');
 assert.ok(html.includes('function canCustomDiscount()'));
 assert.ok(html.includes('_cdLock=sale&&!it.customBarcodeId&&!canCustomDiscount()'));
 assert.ok(html.includes('Custom Discount permission required for extra discount. Product fixed discount still applies.'));
 assert.ok(html.includes('id="inv-discount" type="number" value="\'+d.discount+\'" oninput="App.recalc()"\'+(canCustomDiscount()?"":\' disabled'),
  'invoice discount locked without permission');});

test('frontend POS render: unticked locked at fixed price, ticked editable',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const html=fs.readFileSync(path.join(ROOT,'index.html'),'utf8');
 const apiClient=fs.readFileSync(path.join(ROOT,
  'frontend/public/api-client.js'),'utf8');
 const boot={user:{id:4,username:'salesno',full_name:'Sales No',
   role:'staff',status:'active',branch_id:1,
   branches:[{id:1,name:'Main Branch'}],permissions:{...SALE},
   can_create_users:false},
  current_branch_id:1,
  branches:[{id:1,name:'Main Branch',code:'BR01',status:'active'}],
  users:[{id:4,username:'salesno',full_name:'Sales No',role:'staff',
   status:'active',branch_id:1,branch_ids:[1],permissions:{...SALE},
   can_create_users:false}],
  products:[{id:1,name:'Test Product',barcode:'1001',
   group_name:'General',unit:'Pcs',buy_price:70,sell_price:100,
   stock:[{branch_id:1,qty:20,reserved_qty:0,discount:10}]}],
  customers:[{id:1,name:'Walk-in Customer',branch_id:null,
   opening_due:0,points:0}],
  suppliers:[],accounts:[{id:1,name:'Cash',branch_id:1,balance:1000,
   type:'Cash'}],
  invoices:[],purchases:[],collections:[],expenses:[],
  supplier_payments:[],drafts:[],dashboard:{},roles:[
   {id:1,slug:'superadmin',name:'Super Admin',base_role:'superadmin',is_system:1,permissions:null,user_count:1},
   {id:2,slug:'admin',name:'Admin',base_role:'admin',is_system:1,permissions:null,user_count:0},
   {id:3,slug:'manager',name:'Manager',base_role:'manager',is_system:1,permissions:null,user_count:0},
   {id:4,slug:'staff',name:'Staff',base_role:'staff',is_system:1,permissions:null,user_count:1},
   {id:5,slug:'custom',name:'Custom',base_role:'staff',is_system:1,permissions:null,user_count:0}],
  totals:{},settings:{},section_errors:{}};
 const jsonRes=obj=>({ok:true,status:200,headers:{get:()=>null},
  json:async()=>obj,text:async()=>JSON.stringify(obj)});
 const dom=new JSDOM(html,{url:'https://lokmansupershop.com/#/newinvoice',
  runScripts:'dangerously',pretendToBeVisual:true,
  beforeParse(window){
   window.fetch=async u=>{const url=String(u);
    if(url.includes('/api/health'))return jsonRes({ok:true,db:true,migration:'ok'});
    if(url.includes('/api/auth/refresh'))return jsonRes({token:'t',csrf:'c'});
    if(url.includes('/api/bootstrap'))return jsonRes(boot);
    return jsonRes({ok:true});};
   window.matchMedia=window.matchMedia
    ||(()=>({matches:false,addEventListener(){},removeEventListener(){}}));
   window.scrollTo=()=>{};window.print=()=>{};
   if(!window.BroadcastChannel)
    window.BroadcastChannel=class{postMessage(){}close(){}};
   if(!window.ResizeObserver)
    window.ResizeObserver=class{observe(){}disconnect(){}};
   if(!window.IntersectionObserver)
    window.IntersectionObserver=class{observe(){}disconnect(){}};}});
 try{
  const w=dom.window,d=w.document;
  const s1=d.createElement('script');
  s1.textContent='window.AD360_CONFIG={apiBase:""};';
  d.body.appendChild(s1);
  const s2=d.createElement('script');s2.textContent=apiClient;
  d.body.appendChild(s2);
  await new Promise(r=>setTimeout(r,2000));
  if(w.startSession)w.startSession();
  w.location.hash='#/newinvoice';
  if(w.render)w.render(false);
  await new Promise(r=>setTimeout(r,300));
  assert.equal(w.canCustomDiscount(),false);
  w.App.addItem('sale','1001',{fromScanner:true});
  await new Promise(r=>setTimeout(r,300));
  const disc=d.querySelector('input[aria-label="Discount Amount"]');
  const price=d.querySelector('input[aria-label="Price"]');
  const invDisc=d.getElementById('inv-discount');
  assert.ok(disc&&price&&invDisc,'POS fields render');
  assert.equal(disc.value,'10','fixed discount shows');
  assert.equal(disc.disabled,true,'item discount locked');
  assert.equal(price.disabled,true,'manual price locked');
  assert.equal(invDisc.disabled,true,'invoice discount locked');
  assert.ok(d.body.textContent.includes(
   'Custom Discount permission required for extra discount'));
  // grant the tick -> fields editable
  const me=w.S.users.filter(u=>String(u.id)===String(w.S.currentUserId))[0];
  me.permissions.customdiscount=['view'];
  w.render(false);
  await new Promise(r=>setTimeout(r,300));
  assert.equal(w.canCustomDiscount(),true);
  assert.equal(d.querySelector('input[aria-label="Discount Amount"]').disabled,false);
  assert.equal(d.getElementById('inv-discount').disabled,false);
 }finally{dom.window.close();}});
