'use strict';
/* Product Purchase per-product Discount (Note column -> Discount,
   Barcode column -> Note): existing branch discount auto-fills,
   changing it updates branch_stock.discount for ALL current + new
   stock in the selected branch only. Supplier total Discount below
   stays separate and purchase totals/due never move from row discount. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
let JSDOM=null;try{({JSDOM}=require('jsdom'));}catch(e){}
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');

test('backend guards: absent preserves, permission, duplicate conflict',()=>{
 assert.match(accounts,/async function resolveItemDiscount/);
 assert.match(accounts,/if\(raw===undefined\|\|raw===null\|\|raw===''\)\s*\n?\s*return\{discount:taka\(Math\.min\(currentC,maxC\)\),apply:true\}/,
  'old client without discount must not reset existing discount');
 assert.match(accounts,/Multi Shop Discount permission required to change product discount/);
 assert.match(accounts,/Duplicate product .*different price or discount/);
 assert.match(accounts,/async function setBranchDiscount/);
 assert.match(accounts,/ON DUPLICATE KEY UPDATE discount=VALUES\(discount\)/);
 // supplier total discount still the only payable reducer
 assert.equal((accounts.match(/const totalC=subtotalC-discountC\+vatC\+transportC;/g)||[]).length,2);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
 assert.ok(html.includes('"Total Sell Price","Discount","Note"'),
  'Note column became Discount, Barcode column became Note');
 assert.ok(!html.includes('pur-barcode-cell'),'barcode column gone from purchase table');
});

async function boot(perms){
 const BOOT={user:{id:1,username:'admin',full_name:'Admin',role:'admin',
   status:'active',branch_id:1,
   branches:[{id:1,name:'Main Branch'},{id:2,name:'Konabar Branch'}],
   permissions:perms,can_create_users:true},
  current_branch_id:1,
  branches:[{id:1,name:'Main Branch',code:'BR01',status:'active'},
   {id:2,name:'Konabar Branch',code:'BR02',status:'active'}],
  users:[],products:[
   {id:1,name:'Ace',barcode:'111',group_name:'G',unit:'Pcs',
    buy_price:15,sell_price:30,
    stock:[{branch_id:1,qty:11,discount:10},{branch_id:2,qty:21,discount:7}]}],
  customers:[{id:1,name:'Walk-in Customer',branch_id:null,opening_due:0}],
  suppliers:[{id:1,company_name:'Sup',branch_id:1,opening_due:0,total_due:0}],
  accounts:[{id:1,name:'Cash',branch_id:1,balance:0,type:'Cash'}],
  invoices:[],purchases:[],collections:[],expenses:[],supplier_payments:[],
  transfers:[],drafts:[],dashboard:{},roles:[],totals:{}};
 const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
 const jsonRes=(o,s=200)=>({ok:s<300,status:s,headers:{get:()=>null},
  json:async()=>o,text:async()=>JSON.stringify(o)});
 const dom=new JSDOM(html,{url:'https://x.xyz/',runScripts:'dangerously',
  pretendToBeVisual:true,beforeParse(w){
   w.fetch=async u=>{const url=String(u);
    if(url.includes('/api/health'))return jsonRes({ok:true,db:true});
    if(url.includes('/api/auth/refresh'))return jsonRes({token:'t',csrf:'c'});
    if(url.includes('/api/bootstrap'))return jsonRes(BOOT);
    return jsonRes({ok:true});};
   w.matchMedia=w.matchMedia||(()=>({matches:false,
    addEventListener(){},removeEventListener(){}}));
   w.scrollTo=()=>{};w.print=()=>{};
   if(!w.BroadcastChannel)w.BroadcastChannel=class{postMessage(){}close(){}};
   if(!w.ResizeObserver)w.ResizeObserver=class{observe(){}disconnect(){}};
   if(!w.IntersectionObserver)w.IntersectionObserver=class{observe(){}disconnect(){}};
  }});
 const w=dom.window,d=w.document;
 const s1=d.createElement('script');
 s1.textContent='window.AD360_CONFIG={apiBase:""};';d.body.appendChild(s1);
 const s2=d.createElement('script');s2.textContent=api;d.body.appendChild(s2);
 await new Promise(r=>setTimeout(r,1500));
 w.location.hash='#/purchase';
 await new Promise(r=>setTimeout(r,300));
 return{w,d,dom};
}

test('purchase row discount auto-fills, edits, note column, totals unchanged',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const P=require('../src/permissions');
 const perms=P.preset('all');delete perms.serverinfo;
 const{w,d,dom}=await boot(perms);
 try{
  w.App.addItem('purchase','111'); // Ace buy15 sell30 existing discount10
  const disc=d.querySelector('input[aria-label="Discount"]');
  assert.ok(disc,'discount input exists');
  assert.equal(disc.value,'10','existing discount 10 auto-filled');
  assert.equal(d.getElementById('pur-final-0').textContent,'Final: 20.00');
  const note=d.querySelector('input[aria-label="Note"]');
  assert.ok(note,'note input in former barcode column');
  // change discount 10 -> 5, final 25, purchase totals do not move
  const before=d.getElementById('sum-bill').textContent;
  disc.value='5';
  disc.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(d.getElementById('pur-final-0').textContent,'Final: 25.00');
  assert.equal(d.getElementById('sum-bill').textContent,before,
   'row discount must not change supplier payable');
  assert.equal(w.DRAFT.items[0].discAmt,5);
  assert.equal(w.DRAFT.items[0].price,15,'buy price untouched by discount edit');
  // invalid above sell-buy (15) clamps, final never below buy
  disc.value='99';
  disc.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(w.DRAFT.items[0].discAmt,15);
  // note saves on row
  const note2=d.querySelector('input[aria-label="Note"]');
  note2.value='fragile';
  note2.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(w.DRAFT.items[0].note,'fragile');
  // branch change: manual discount kept; fresh row takes branch default
  w.App.draftBranchChange('2');
  assert.equal(w.DRAFT.items[0].discAmt,15,'manual edit not overwritten');
  w.App.removeItem(0);
  w.App.addItem('purchase','111');
  assert.equal(d.querySelector('input[aria-label="Discount"]').value,'7',
   'Konabar existing discount 7 auto-filled');
 }finally{dom.window.close();}
});

test('no Multi Shop Discount permission: row discount read-only',
 {skip:!JSDOM&&'jsdom not installed'},async()=>{
 const P=require('../src/permissions');
 const perms=P.preset('all');delete perms.serverinfo;
 delete perms.multishopdiscount;
 const{w,d,dom}=await boot(perms);
 try{
  w.App.addItem('purchase','111');
  const disc=d.querySelector('input[aria-label="Discount"]');
  assert.equal(disc.value,'10');
  assert.equal(disc.readOnly,true,'discount locked without permission');
  w.App.itemField(0,'discAmt','5');
  assert.equal(w.DRAFT.items[0].discAmt,10,'change blocked in UI');
 }finally{dom.window.close();}
});
