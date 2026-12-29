'use strict';
/* Update User permission save: staff ticks must reach PUT /api/users/:id
   (database) exactly, legacy hidden routes (openingclosing) must not be
   wiped, an inactive branch in All Branches must not block the save, a
   failed PUT must show an English popup (never fake success), and an
   Super Admin own ticks are locked; Super Admin can change Admin ticks
   which looked like "Update dile kaj kore na"). */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
let JSDOM=null;try{({JSDOM}=require('jsdom'));}catch(e){}
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const usersRoute=fs.readFileSync(path.join(root,'backend/src/routes/users.js'),'utf8');
const bootstrap=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');

test('static guards: admin lock, inactive branch, bootstrap normalize',()=>{
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
 assert.match(html,/permAdminLock:function\(isAdminRole\)/);
 assert.match(html,/Super Admin always has all permissions and cannot change their own permission/);
 assert.match(html,/Only Super Admin can change Admin permission ticks/);
 assert.match(html,/id="uf-role-search"/);
 assert.match(html,/App\.roleAddFromUser/);
 assert.match(html,/Exact ticks: every matrix route is sent/);
 assert.match(api,/User was not updated/);
 assert.match(api,/User updated and saved to database/);
 assert.match(api,/sh\.status !== "Inactive"/);
 assert.match(usersRoute,/Admin\/Super Admin access is all branches by role/);
 assert.match(bootstrap,/Exact saved ticks as arrays/);
});

const BOOT={
 user:{id:1,username:'admin',full_name:'Admin',role:'superadmin',role_id:1,
  status:'active',branch_id:null,branches:[{id:1,name:'Main Branch'}],
  permissions:{},can_create_users:true},
 current_branch_id:1,
 branches:[{id:1,name:'Main Branch',code:'BR01',status:'active'},
  {id:2,name:'Old Branch',code:'BR02',status:'inactive'}],
 users:[
  {id:1,username:'admin',full_name:'Admin',role:'superadmin',role_id:1,
   status:'active',branch_id:null,branch_ids:[],permissions:{},
   can_create_users:true},
  {id:2,username:'sales',full_name:'Sales Man',role:'staff',role_id:4,
   status:'active',branch_id:1,branch_ids:[1],
   permissions:{home:['view'],openingclosing:['view','print']},
   can_create_users:false}],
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

async function load(putStatus){
 const calls=[];
 const dom=new JSDOM(html,{url:'https://lokmansupershop.com/',
  runScripts:'dangerously',pretendToBeVisual:true,
  beforeParse(w){
   w.fetch=async(u,opts={})=>{const url=String(u);
    calls.push({url,method:opts.method||'GET',body:opts.body});
    if(url.includes('/api/health'))return jsonRes({ok:true,db:true});
    if(url.includes('/api/auth/refresh'))return jsonRes({token:'t',csrf:'c'});
    if(url.includes('/api/bootstrap'))
     return jsonRes(JSON.parse(JSON.stringify(BOOT)));
    if(url.includes('/api/users/'))
     return putStatus===200?jsonRes({ok:true})
      :jsonRes({error:{code:'VALIDATION',
        message:'Selected branch was not found'}},putStatus);
    return jsonRes({ok:true});};}});
 const w=dom.window;
 w.eval(api);
 await wait(2200);
 return{w,calls,close:()=>w.close()};
}
async function submitAndConfirm(w){
 const form=w.document.querySelector('#modalBox form');
 assert.ok(form,'user form open');
 form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
 await wait(400);
 const yes=[...w.document.querySelectorAll('#modalBox button')]
  .find(b=>/Yes, Update User/.test(b.textContent));
 if(yes)yes.click();
 await wait(2200);
}

test('staff ticks PUT to database exact, legacy route dropped, inactive excluded',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const{w,calls,close}=await load(200);
 try{
  const target=w.S.users.find(u=>u.userId==='sales');
  w.App.userModal(target.id);await wait(300);
  // tick Stock view + POS create, All Branches (incl. inactive branch 2)
  w.document.querySelectorAll('.perm-act').forEach(cb=>{
   const r=cb.getAttribute('data-route'),a=cb.getAttribute('data-action');
   if((r==='stock'&&a==='view')||(r==='newinvoice'&&a==='create'))
    cb.checked=true;});
  const all=w.document.getElementById('uf-all-branches');
  all.checked=true;w.App.userAllBranchesToggle(all);
  await submitAndConfirm(w);
  const put=calls.find(c=>c.method==='PUT'&&c.url.includes('/api/users/2'));
  assert.ok(put,'PUT /api/users/2 fired');
  const body=JSON.parse(put.body);
  assert.deepEqual(body.permissions.stock,['view']);
  assert.ok(body.permissions.newinvoice.includes('create'));
  assert.equal(body.permissions.openingclosing,undefined,
   'legacy fallback route is not preserved');
  assert.deepEqual(body.permissions.openingbalance,[],
   'unticked matrix route saved as explicit empty');
  assert.deepEqual(body.permissions.productlist,[]);
  assert.deepEqual(body.branch_ids,[1],
   'inactive branch excluded from All Branches payload');
 }finally{close();}
});

test('failed PUT shows English popup, never silent',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const{w,close}=await load(400);
 try{
  const target=w.S.users.find(u=>u.userId==='sales');
  w.App.userModal(target.id);await wait(300);
  w.document.querySelector('.perm-act[data-route="stock"][data-action="view"]')
   .checked=true;
  await submitAndConfirm(w);
  const modal=w.document.getElementById('modalBox').textContent;
  assert.match(modal,/User was not updated/);
  assert.match(modal,/Selected branch was not found/);
  assert.match(modal,/Nothing was saved to the database/);
 }finally{close();}
});

test('super admin own ticks locked with explanation',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const{w,close}=await load(200);
 try{
  const target=w.S.users.find(u=>u.userId==='admin');
  w.App.userModal(target.id);await wait(300);
  const note=w.document.getElementById('perm-admin-note');
  assert.ok(note&&note.style.display!=='none','admin note visible');
  assert.match(note.textContent,/cannot change their own permission/);
  const boxes=[...w.document.querySelectorAll('.perm-act')];
  assert.ok(boxes.length>100&&boxes.every(cb=>cb.disabled),
   'all permission ticks locked for Super Admin own account');
  assert.equal(w.document.getElementById('uf-can-create').disabled,true);
  // switching to Staff unlocks ticks for manual selection, but the
  // Super Admin own Can Create select stays locked Yes.
  const role=w.document.getElementById('uf-role');
  role.value='Staff';w.document.getElementById('uf-role-search').value='Staff';w.App.userRoleChange('Staff');
  assert.ok(boxes.some(cb=>!cb.disabled),'staff ticks unlocked');
  assert.equal(w.document.getElementById('uf-can-create').disabled,true);
  assert.equal(w.document.getElementById('uf-can-create').value,'1');
 }finally{close();}
});
