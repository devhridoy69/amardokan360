'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('product image upload removed from Add/Edit and quick product, existing image still displays',()=>{
 assert.doesNotMatch(html,/label:"Product Image",type:"file"/);
 assert.doesNotMatch(html,/\{k:"image"[^}]*type:"file"\}/);
 const quick=html.slice(html.indexOf('quickProductModal:function'),html.indexOf('quickCodeSearch:function'));
 assert.doesNotMatch(quick,/type="file"|Product Image/);
 assert.match(html,/\{label:"Image",get:function\(r\)\{return productImageHtml\(r\)\}/);
 assert.match(html,/openModal\("Product — "\+r\.name,'<div style="margin-bottom:12px">'\+productImageHtml\(r\)/);
 // unrelated uploads untouched
 assert.match(html,/aria-label="Upload logo"/);
 assert.match(html,/id="emp-photo" type="file"/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('productImageHtml renders safe existing image, icon otherwise',()=>{
 const start=html.indexOf('function productImageHtml');
 const end=html.indexOf('function supplierSearchHtml',start);
 assert.ok(start>0&&end>start);
 const sandbox={
  esc:v=>String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),
  ic:name=>'<svg data-icon="'+name+'"></svg>'
 };
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 assert.match(sandbox.productImageHtml({name:'Rice',image:'data:image/png;base64,iVBORw0KGgo='}),/<img src="data:image\/png/);
 assert.match(sandbox.productImageHtml({name:'Rice',image:'https://example.com/rice.jpg'}),/<img src="https:\/\/example\.com\/rice\.jpg"/);
 assert.match(sandbox.productImageHtml({name:'Rice',image:'javascript:alert(1)'}),/data-icon="box"/);
 assert.match(sandbox.productImageHtml({name:'Rice'}),/data-icon="box"/);
});

test('dropdown suppress guard blocks refocus reopen, typing clears it',()=>{
 const start=html.indexOf('/* dropdown-close:start');
 const end=html.indexOf('/* dropdown-close:end */',start);
 assert.ok(start>0&&end>start);
 const sandbox={};
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 assert.equal(sandbox.dropdownSuppressed('supplier:purchase'),false);
 sandbox.suppressDropdown('supplier:purchase');
 assert.equal(sandbox.dropdownSuppressed('supplier:purchase'),true);
 sandbox.clearDropdownSuppress('supplier:purchase');
 assert.equal(sandbox.dropdownSuppressed('supplier:purchase'),false);
 const list={hidden:false,innerHTML:'<button>x</button>'};
 sandbox.closeDropdownList(list);
 assert.deepEqual(list,{hidden:true,innerHTML:''});
});

test('every polished search dropdown closes on select and guards refocus',()=>{
 // supplier (purchase / payment / product / filters)
 assert.match(html,/supplierPick:function\(context,name,id\)\{\s*suppressDropdown\("supplier:"\+context\);/);
 assert.match(html,/if\(showAll&&dropdownSuppressed\("supplier:"\+context\)\)\{closeDropdownList\(list\)/);
 assert.match(html,/if\(!showAll\)clearDropdownSuppress\("supplier:"\+context\)/);
 // product code
 assert.match(html,/productCodePick:function\(id\)\{[\s\S]*?suppressDropdown\("product-code"\)/);
 assert.match(html,/if\(!fromInput&&dropdownSuppressed\("product-code"\)\)/);
 assert.match(html,/oninput="App\.productCodeSearch\(this\.value,true\)"/);
 // POS product
 assert.match(html,/_posPickSuppressUntil=now\+1200/);
 assert.match(html,/if\(showAll&&Date\.now\(\)<\(App\._posPickSuppressUntil\|\|0\)\)/);
 // multi-shop discount/stock
 assert.match(html,/msPick:function\(kind,id\)\{[\s\S]*?suppressDropdown\("ms:"\+kind\);closeDropdownList/);
 assert.match(html,/if\(showAll&&dropdownSuppressed\("ms:"\+kind\)\)/);
 // stock transfer
 assert.match(html,/suppressDropdown\("stock-transfer"\);\s*var list=document\.getElementById\("ddlist-st"\);closeDropdownList\(list\)/);
 assert.match(html,/if\(showAll&&dropdownSuppressed\("stock-transfer"\)\)/);
 // stock check + exchange
 assert.match(html,/suppressDropdown\("stockcheck"\)/);
 assert.match(html,/suppressDropdown\("exchange"\)/);
 // category + customer filters
 assert.match(html,/catFilterSelect:function\(r,k,v\)\{suppressDropdown\("cat:"\+r\+":"\+k\)/);
 assert.match(html,/if\(dropdownSuppressed\("cat:"\+inp\.getAttribute\("data-route"\)/);
 assert.match(html,/v&&!dropdownSuppressed\("cust:"\+route\+":"\+f\.k\)/);
 assert.ok(html.includes("suppressDropdown(\\'cust:"));
 // global close clears lists and expanded state
 assert.match(html,/msCloseDropdown:function\(\)\{document\.querySelectorAll\("\.ddlist"\)\.forEach\(function\(el\)\{el\.hidden=true;el\.innerHTML=""\}\)/);
});
