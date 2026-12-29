'use strict';
/* Product Purchase Discount = supplier invoice discount on the TOTAL
   taka (not product discount): Subtotal - Discount = Total payable,
   Due = Total - Payment. Totals must reflect in real time on product
   add/remove, qty/Buy/Sell typing, Discount and Payment edit. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
let JSDOM=null;try{({JSDOM}=require('jsdom'));}catch(e){}
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');

test('backend: supplier discount reduces payable once, invalid blocked',()=>{
 // create + edit: total = subtotal - discount + vat + transport
 assert.equal((accounts.match(/const totalC=subtotalC-discountC\+vatC\+transportC;/g)||[]).length,2);
 assert.match(accounts,/if\(discountC>subtotalC\)\s*\n?\s*throw bad\(`Discount cannot be more than the purchase total/);
 assert.match(accounts,/const dueC=totalC-appliedC;/);
 // draft keeps whole draft (discount/payment) and offline body sends it
 assert.match(api,/payload: d \}/);
 assert.match(api,/discount: num\(rec\.discount\), transport: num\(rec\.transport\)/);
 // purchase row inputs reflect while typing, not only on blur
 assert.match(html,/oninput="App\.itemField\('\+i\+',\\'price\\',this\.value,true\)"/);
 assert.match(html,/oninput="App\.itemField\('\+i\+',\\'sell\\',this\.value,true\)"/);
 assert.match(html,/oninput="App\.itemField\('\+i\+',\\'qty\\',this\.value,true\)"/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('purchase totals reflect realtime: add/discount/payment/qty/remove/auto',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const P=require('../src/permissions');
 const perms=P.preset('all');delete perms.serverinfo;
 const BOOT={user:{id:1,username:'admin',full_name:'Admin',role:'admin',
   status:'active',branch_id:1,branches:[{id:1,name:'Main Branch'}],
   permissions:perms,can_create_users:true},
  current_branch_id:1,
  branches:[{id:1,name:'Main Branch',code:'BR01',status:'active'}],
  users:[],products:[
   {id:1,name:'Ace',barcode:'111',group_name:'G',unit:'Pcs',
    buy_price:1000,sell_price:1200,stock:[{branch_id:1,qty:11,discount:0}]},
   {id:2,name:'Roll',barcode:'222',group_name:'G',unit:'Pcs',
    buy_price:500,sell_price:600,stock:[{branch_id:1,qty:5,discount:0}]}],
  customers:[{id:1,name:'Walk-in Customer',branch_id:null,opening_due:0}],
  suppliers:[{id:1,company_name:'Sup',branch_id:1,opening_due:0,total_due:0}],
  accounts:[{id:1,name:'Cash',branch_id:1,balance:0,type:'Cash'}],
  invoices:[],purchases:[],collections:[],expenses:[],supplier_payments:[],
  transfers:[],drafts:[],dashboard:{},roles:[],totals:{}};
 const jsonRes=(o,s=200)=>({ok:s<300,status:s,headers:{get:()=>null},
  json:async()=>o,text:async()=>JSON.stringify(o)});
 const errors=[];
 const dom=new JSDOM(html,{url:'https://x.xyz/',runScripts:'dangerously',
  pretendToBeVisual:true,beforeParse(w){
   w.fetch=async u=>{const url=String(u);
    if(url.includes('/api/health'))return jsonRes({ok:true,db:true});
    if(url.includes('/api/auth/refresh'))return jsonRes({token:'t',csrf:'c'});
    if(url.includes('/api/bootstrap'))return jsonRes(BOOT);
    return jsonRes({ok:true});};
   w.addEventListener('error',e=>errors.push(String(e.message)));
   w.matchMedia=w.matchMedia||(()=>({matches:false,
    addEventListener(){},removeEventListener(){}}));
   w.scrollTo=()=>{};w.print=()=>{};
   if(!w.BroadcastChannel)w.BroadcastChannel=class{postMessage(){}close(){}};
   if(!w.ResizeObserver)w.ResizeObserver=class{observe(){}disconnect(){}};
   if(!w.IntersectionObserver)w.IntersectionObserver=class{observe(){}disconnect(){}};
  }});
 try{
  const w=dom.window,d=w.document;
  const s1=d.createElement('script');
  s1.textContent='window.AD360_CONFIG={apiBase:""};';d.body.appendChild(s1);
  const s2=d.createElement('script');s2.textContent=api;d.body.appendChild(s2);
  await new Promise(r=>setTimeout(r,1500));
  w.location.hash='#/purchase';
  await new Promise(r=>setTimeout(r,300));
  const txt=id=>d.getElementById(id).textContent;
  const type=(el,v)=>{el.value=v;
   el.dispatchEvent(new w.Event('input',{bubbles:true}));};

  w.App.addItem('purchase','111'); // buy 1000
  assert.equal(txt('sum-line'),'1,000.00');
  assert.equal(txt('sum-bill'),'1,000.00');
  type(d.getElementById('inv-discount'),'100');
  assert.equal(txt('sum-disc'),'100.00');
  assert.equal(txt('sum-bill'),'900.00','1000 - 100 discount = 900');
  type(d.getElementById('inv-payment'),'400');
  assert.equal(txt('sum-pay'),'400.00');
  assert.equal(txt('sum-currentdue'),'500.00','900 - 400 = 500 due');

  w.App.addItem('purchase','222'); // + buy 500, manual payment stays
  assert.equal(txt('sum-line'),'1,500.00');
  assert.equal(txt('sum-bill'),'1,400.00');
  assert.equal(txt('sum-currentdue'),'1,000.00');
  assert.equal(d.getElementById('inv-payment').value,'400');

  // typing Buy Price reflects immediately (no blur needed)
  const buy=d.querySelectorAll('input[aria-label="Buy Price"]')[1];
  type(buy,'550');
  assert.equal(txt('sum-line'),'1,550.00');
  assert.equal(txt('sum-bill'),'1,450.00');
  // typing Qty reflects immediately
  const qty=d.querySelectorAll('input[aria-label="Qty"]')[0];
  type(qty,'2');
  assert.equal(txt('sum-line'),'2,550.00');
  assert.equal(txt('sum-bill'),'2,450.00');
  // remove reflects immediately
  w.App.removeItem(1);
  assert.equal(txt('sum-line'),'2,000.00');
  assert.equal(txt('sum-bill'),'1,900.00');
  // discount above subtotal clamps with a clear note, total never negative
  type(d.getElementById('inv-discount'),'99999');
  assert.equal(txt('sum-disc'),'2,000.00');
  assert.equal(txt('sum-bill'),'0.00');
  assert.match(txt('pur-disc-note'),/Discount cannot exceed Subtotal/);
  type(d.getElementById('inv-discount'),'100');
  assert.equal(txt('sum-bill'),'1,900.00');
  assert.equal(txt('pur-disc-note'),'');
  // Auto payment follows Total again
  w.App.paymentAuto();
  assert.equal(d.getElementById('inv-payment').value,'1900');
  w.App.addItem('purchase','222');
  assert.equal(txt('sum-bill'),'2,400.00');
  assert.equal(d.getElementById('inv-payment').value,'2400');
  assert.equal(txt('sum-currentdue'),'0.00');
  assert.deepEqual(errors,[]);
 }finally{dom.window.close();}
});
