'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');

/* Extract the label functions and run them for every print size. */
function labelSandbox(){
 const grab=(name,next)=>{
  const a=html.indexOf('function '+name);
  const b=html.indexOf('function '+next,a);
  assert.ok(a>=0&&b>a,name);
  return html.slice(a,b);};
 const sizes=html.slice(html.indexOf('var LABEL_SIZES='),
  html.indexOf('function labelSize'));
 const src=sizes
  +grab('labelSize','setLabelOrient').replace(/var LABEL_ORIENT[\s\S]*?$/,'')
  +'var LABEL_ORIENT="landscape";'
  +grab('labelDims','orientSelectHtml')
  +grab('labelPriceHtml','labelLayout')
  +grab('labelLayout','labelHtml')
  +grab('labelHtml','labelsPrintHtml')
  +grab('labelsPrintHtml','bcKey');
 const S={business:{name:'লোকমান সুপার শপ'}};
 const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,
  c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
 const money=n=>(+n||0).toFixed(2);
 const barsHtml=(code,h)=>'<svg class="barsvg" height="'+h+'"></svg>';
 return new Function('S','esc','money','barsHtml',
  src+';return{LABEL_SIZES,labelDims,labelLayout,labelHtml,labelsPrintHtml,setOrient:v=>{LABEL_ORIENT=v}};')
  (S,esc,money,barsHtml);
}

test('barcode label fields only: shop, product, barcode, number, MRP, discount price',()=>{
 const L=labelSandbox();
 const disc=L.labelHtml({name:'Rice 5kg',code:'8940001275170',price:450,
  discount:50,originalPrice:500},true,true,'38x25');
 for(const f of ['লোকমান সুপার শপ','Rice 5kg','barsvg','8940001275170',
   'MRP: ৳ 500.00','Discount Price: ৳ 450.00'])
  assert.ok(disc.includes(f),f);
 assert.doesNotMatch(disc,/Discount: ৳|off|QR|Stock|Purchase|Buy|Category/);
 const plain=L.labelHtml({name:'Rice 5kg',code:'123',price:500,
  discount:0,originalPrice:500},true,true,'38x25');
 assert.ok(plain.includes('MRP: ৳ 500.00'));
 assert.doesNotMatch(plain,/Discount Price/);
});

test('barcode label auto-fits every size/orientation, long names shrink',()=>{
 const L=labelSandbox();
 const long={name:'Extra Long Product Name Premium Quality Family Pack 10kg Special Offer Edition',
  code:'8940001275170123456789',price:12345.5,discount:2345.5,originalPrice:14691};
 for(const orient of ['landscape','portrait']){
  L.setOrient(orient);
  for(const key of Object.keys(L.LABEL_SIZES)){
   const z=L.labelDims(key);
   for(const fluid of [false,true]){
    const lay=L.labelLayout(long,true,true,z,fluid);
    const H=fluid?100*z.h/z.w:z.h;
    /* text lines + reserved barcode space fit inside label height */
    assert.ok(lay.fs*lay.lines*1.14<=H*0.70+0.001,
     key+' '+orient+' fluid='+fluid+' fs='+lay.fs+' H='+H);
    assert.ok(lay.fs>0);
    const out=L.labelHtml(long,true,true,key,fluid);
    assert.match(out,/class="lbar"/);
    assert.match(out,/MRP: ৳ 14691\.00/);
    assert.match(out,/Discount Price: ৳ 12345\.50/);
   }
  }
 }
 L.setOrient('landscape');
 const print=L.labelsPrintHtml([long],true,true,'38x25');
 assert.match(print,/@page\{size:auto;margin:0\}/);
 assert.match(print,/height:calc\(65\.79vw/);
 /* product name never clipped/overlapped; code left, prices centered */
 assert.doesNotMatch(html,/\.label\.sized \.lproduct\{[^}]*line-clamp/);
 assert.match(html,/\.label\.sized \.lproduct\{[^}]*flex:0 0 auto|\.label\.sized \.lshop,\.label\.sized \.lproduct,[^}]*flex:0 0 auto/);
 assert.match(html,/\.label\.sized \.lbar\{[^}]*flex:1 1 0;min-height:0/);
 assert.match(html,/\.label\.sized \.lcode\{align-self:flex-start;text-align:left\}/);
 assert.match(html,/\.label\.sized \.lmrp\{[^}]*text-align:center\}/);
 assert.match(html,/\.label\.sized \.ldiscprice\{[^}]*text-align:center\}/);
 assert.match(print,/\.lcode\{[^}]*text-align:left/);
 assert.match(print,/\.lmrp,\.plabel \.label \.ldiscprice\{[^}]*text-align:center/);
});

test('barcode search list: all matching, scroll/keyboard, selected preserved',()=>{
 assert.match(html,/function bcFiltered\(q\)[\s\S]*?return S\.products\.filter/);
 assert.doesNotMatch(html,/bcFiltered\(u\.bcQuery\|\|""\)\.slice/);
 assert.match(html,/bcKey:function\(ev\)/);
 assert.match(html,/ArrowDown[\s\S]*?PageDown/);
 assert.match(html,/function bcRefreshList\(keepKey\)[\s\S]*?scrollTop/);
 assert.match(html,/data-bc-key=/);
 assert.match(html,/overscroll-behavior:contain;scrollbar-gutter:stable/);
 assert.match(html,/searchProducts\(q,q\?100000:50\)/);
 assert.match(html,/function ddKeyNav\(ev,listId\)/);
});

test('cost hidden low-permission; barcode/transfer print strict',()=>{
 assert.match(html,/function canSeeCost\(\)/);
 assert.match(html,/hasTick\("costprice","view",u\)/);
 assert.doesNotMatch(html,/canSeeCost[\s\S]{0,200}can\("purchase","view"\)/);
 assert.match(html,/cols\.filter\(function\(x\)\{return x\.label!=="Purchase Price"\}\)/);
 assert.match(html,/canSeeCost\(\)\?\["Purchase Price","Stock Value"\]/);
 assert.match(html,/if\(can\(route,"print"\)\)\{toast\(labels\.length\+" labels ready/);
 assert.match(html,/if\(can\("barcodecustom","print"\)\)/);
 assert.match(html,/App\.stPrint=function\(id,mode\)\{\s*if\(!can\("stocktransfer","print"\)\)/);
 assert.match(html,/if\(can\("stocktransfer","print"\)\)/);
 assert.match(html,/barcodeReprint:function\(id\)\{[\s\S]*?can\(currentRoute\(\),"print"\)/);
});

test('multi-tab session frontend: locks, broadcast, boot restore',()=>{
 assert.match(api,/navigator\.locks\.request\("ad360-refresh"/);
 assert.match(api,/new BroadcastChannel\("ad360-auth"\)/);
 assert.match(api,/authBroadcast\(\{ type: "logout" \}\)/);
 assert.match(api,/authBroadcast\(\{ type: "login", username: username \}\)/);
 assert.doesNotMatch(api,/if \(loggedOutFlag\) \{ bootHide\(\); return; \}/);
});

test('branch code / user email / previous due cause payloads',()=>{
 assert.match(api,/code: x\.code \|\| ""/);
 assert.match(api,/if \(r\.code !== undefined\) out\.code = r\.code \|\| null/);
 assert.match(api,/email: u\.email \|\| ""/);
 assert.match(api,/adjustment_cause: r\._dueAdjustmentCause/);
 assert.match(html,/dueAdjustmentGuard/);
 assert.match(html,/Adjustment Cause/);
});

test('receipt exact server + offline reconcile + walk-in default',()=>{
 assert.match(api,/function serverRecord\(res, kind\)/);
 assert.match(api,/printServerRecord\(exact, kind, mode, origPrintHtml\)/);
 assert.match(api,/server no " \+/);
 assert.match(api,/walking_customer: walkIn \? true : undefined/);
 assert.match(api,/customer_name: walkIn \? "Walk-in Customer"/);
 assert.doesNotMatch(html,/Walking Customer Name|inv-walk-/);
 assert.match(html,/customerSearchHtml/);
 assert.match(html,/customerEnter:function/);
});

test('counter list, exchanges, anchors mapped; return delete endpoint',()=>{
 assert.match(api,/S\.counterBalances = b\.counter_balances\.map/);
 assert.match(api,/S\.exchanges = b\.exchanges\.map/);
 assert.match(api,/window\.AD360_BALANCE_ANCHORS/);
 assert.match(api,/window\.AD360_ACCOUNT_OPENING/);
 assert.match(api,/\/api\/invoices\/" \+ a\[1\] \+ "\/return"/);
 assert.match(html,/User Opening \/ Closing List/);
 assert.match(html,/counterListPrint/);
});

test('payroll delete local status + confirm cause opts pass through',()=>{
 assert.match(api,/payrollItemId: x\.payroll_item_id/);
 assert.match(api,/item\.status = item\.paid <= 0 \? "Pending"/);
 assert.match(api,/function \(msg, cb, label, confirmOpts\)/);
 assert.match(api,/\}, label, confirmOpts\);/);
});

test('index and app.html identical',()=>{
 assert.equal(html,appHtml);
});

test('stock transfer UI: From left, To right two-column, no warehouse fields, print + POS copy',()=>{
 const form=html.slice(html.indexOf('function renderStockTransfer()'),
  html.indexOf('function rackCapacityPill'));
 assert.ok(form.indexOf('modField("From"')<form.indexOf('modField("To"'));
 assert.match(form,/st-form/);
 assert.doesNotMatch(form,/From Warehouse|To Warehouse|st-from-wh|st-to-wh/);
 assert.match(form,/stLocOpts\(fromId\)/);
 assert.match(form,/stLocOpts\(toDef\)/);
 assert.match(html,/function stLocOpts\(sel\)[\s\S]*?optgroup label="Branch"[\s\S]*?optgroup label="Warehouse"/);
 assert.match(html,/function stParseLoc\(v\)/);
 assert.match(form,/Print<\/button>/);
 assert.match(form,/POS Print<\/button>/);
 assert.match(html,/whDirectSend/); /* warehouse->branch direct send preserved */
 const modules=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
 assert.match(modules,/warehouses\/:id\/direct-send/);
 assert.match(modules,/if\(fromId===toId&&!fromWh&&!toWh\)/);
});

test('cost price explicit permission + barcode/transfer print toggles',()=>{
 const {preset,sanitizePerms,can}=require('../src/permissions');
 assert.equal(preset('staff').costprice,undefined);
 assert.deepEqual(sanitizePerms({costprice:['view','print']},'staff'),{costprice:['view']});
 assert.equal(can({role:'staff',permissions:{costprice:['view']}},'costprice','view'),true);
 assert.match(html,/hasTick\("costprice","view",u\)/);
 assert.match(html,/\["costprice","Buy \/ Cost Price","v"\]/);
 assert.match(html,/\["barcode","Product Barcode","vcp"\]/);
 assert.match(html,/\["stocktransfer","Stock Transfer","vcedpx"\]/);
 assert.match(html,/can\("stocktransfer","print"\)/);
});

test('opening locked admin-only, closing no dup/branch-move, no self-accept',()=>{
 const modules=require('node:fs').readFileSync(
  require('node:path').join(__dirname,'../src/routes/modules.js'),'utf8');
 assert.match(modules,/Opening balance is locked after submit/);
 assert.match(modules,/opening_balance_adjustments/);
 assert.match(modules,/Closing branch cannot be changed/);
 assert.match(modules,/Closing already exists for this period/);
 assert.match(modules,/You cannot accept your own day closing/);
 assert.match(html,/Opening balance is locked/);
 assert.match(html,/Admin Opening Edit Report/);
});
