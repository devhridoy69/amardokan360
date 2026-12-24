'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('1 product barcode label shows MRP and discount price only',()=>{
 assert.match(html,/function labelPriceHtml\(l,showPrice\)/);
 assert.match(html,/MRP: ৳ '\+money\(orig\)/);
 assert.match(html,/Discount Price: ৳ '\+money\(final\)/);
 assert.doesNotMatch(html,/Discount: ৳ '\+money\(d\)\+' off/);
 assert.match(html,/discount:discountAmount\(p,shopEntry\(p,operatingShopId\(\)\)\),originalPrice:\+p\.sell/);
});

test('2 product code search dropdown, Enter loads existing, duplicate never creates',()=>{
 assert.match(html,/id="product-code-search"[^>]*onfocus="App\.productCodeSearch/);
 assert.match(html,/onclick="App\.productCodeSearch\(this\.value\)"/);
 assert.match(html,/productCodeKey:function\(e,input\)/);
 assert.match(html,/Existing product loaded for update/);
 assert.match(html,/Product already exists — existing information loaded for update/);
 assert.match(html,/quickCodeSearch:function\(q,kind\)/);
 assert.match(html,/quickCodeKey:function\(e,input,kind\)/);
 assert.match(html,/no duplicate created/);
 assert.doesNotMatch(html,/Add stock to selected branch\(es\)\?/);
});

test('3 mouse wheel cannot change focused number/price inputs',()=>{
 assert.match(html,/document\.addEventListener\("wheel"/);
 assert.match(html,/closest\('input\[type="number"\]'\)/);
 assert.match(html,/document\.activeElement===el\)e\.preventDefault\(\)/);
 assert.match(html,/\{passive:false,capture:true\}/);
});

test('4 POS dropdown closes immediately and does not reopen on refocus',()=>{
 assert.match(html,/_posPickSuppressUntil=now\+1200/);
 assert.match(html,/Date\.now\(\)<\(App\._posPickSuppressUntil\|\|0\)/);
 assert.match(html,/posPick:function[\s\S]*?_dd\.hidden=true;_dd\.innerHTML=""/);
});

test('5 challan history and per-product print quantity modal',()=>{
 assert.match(html,/Challan \/ Product Purchase History/);
 assert.match(html,/scopedRows\(S\.purchases\)/);
 assert.match(html,/chalanBarcodeModal:function\(id\)/);
 assert.match(html,/Print Quantity/);
 assert.match(html,/class="cell chalan-print-qty"/);
 assert.match(html,/chalanBarcodePrint:function\(id\)/);
 assert.match(html,/Maximum 1000 labels at a time/);
});

test('6 branch management lists all allowed branches, not only active branch',()=>{
 const start=html.indexOf('function renderBranches()');
 const end=html.indexOf('function renderUsers()',start);
 const fn=html.slice(start,end);
 assert.match(fn,/userAllowedShops\(\)\.map\(function\(sh\)/);
 assert.doesNotMatch(fn,/visibleShops\(\)\.map\(function\(sh\)/);
});

test('7 Add Product hides qty/prices/discount on create, edit keeps them',()=>{
 assert.match(html,/if\(!editRow\)fields=fields\.filter\(function\(f\)\{return \["qty","buy","sell","discountAmount"\]/);
 assert.match(html,/hideQty:!editRow/);
 assert.match(html,/extraHtml:f\.hideQty\?""/);
 assert.match(html,/if\(route==="newproduct"&&!u\.editId\)\{vals\.qty=0;vals\.buy=0;vals\.sell=0;vals\.discountAmount=0/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});
