'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('fresh purchase draft is fully empty with new challan/date',()=>{
 const start=html.indexOf('function newDraft(kind)');
 const end=html.indexOf('function isWalkInCustomer',start);
 assert.ok(start>0&&end>start);
 const sandbox={
  S:{suppliers:[{name:'Shihab Baba Group'}],defaultCustomer:'Walk-in Customer',defaultAccount:'Cash'},
  operatingShopId:()=>'shop-a',today:()=>'2026-12-24',nextChallanNo:()=>'CH-1003'
 };
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 const d=sandbox.newDraft('purchase');
 assert.equal(d.party,'','supplier unselected');
 assert.equal(d.items.length,0,'product rows cleared');
 assert.equal(d.discount,0);assert.equal(d.payment,'');assert.equal(d.receive,0);
 assert.equal(d.category,'');assert.equal(d.group,'');assert.equal(d.note,'');
 assert.equal(d.transport,0);assert.equal(d.vat,0);assert.equal(d.editId,null);
 assert.equal(d.challan,'CH-1003');assert.equal(d.date,'2026-12-24');
 const sale=sandbox.newDraft('sale');
 assert.equal(sale.party,'Walk-in Customer','sale default untouched');
});

test('purchase save/print reset cannot restore old supplier/amounts',()=>{
 // explicit reset flag set when fresh draft replaces saved one
 assert.match(html,/DRAFT=newDraft\(kind\);FORM_RESET_PENDING=true;/);
 // render skips focus-value restore + preserved-form snapshot on reset
 assert.match(html,/var _formReset=FORM_RESET_PENDING;/);
 assert.match(html,/scroll!==true&&!_formReset\)\{/);
 // group/category show empty placeholder, no supplier-group fallback
 assert.match(html,/catTypeHtml\("inv-group",d\.group\|\|"","Search group","supplierGroups"\)/);
 assert.match(html,/catTypeHtml\("inv-category",d\.category,"Search category","expenseCats"\)/);
 assert.doesNotMatch(html,/party:kind==="purchase"\?\(\(S\.suppliers\[0\]/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});
