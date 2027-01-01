'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('Add Product message state persists in heading area until cleared',()=>{
 const start=html.indexOf('/* product-form-message:start */');
 const end=html.indexOf('/* product-form-message:end */',start);
 assert.ok(start>0&&end>start,'message helpers present');
 let element={outerHTML:''};
 const sandbox={
  document:{getElementById(){return element}},
  esc:v=>String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;'),
  ic:name=>'<svg data-icon="'+name+'"></svg>',
  toast(){}
 };
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 sandbox.setProductFormMessage('This product already exists, so a duplicate was not created.','warn','duplicate');
 assert.match(element.outerHTML,/product-form-message warn/);
 assert.match(element.outerHTML,/duplicate was not created/);
 assert.match(sandbox.productFormMessageHtml(),/aria-live="polite"/);
 sandbox.clearProductFormMessage('discount');
 assert.match(sandbox.productFormMessageHtml(),/duplicate was not created/,'unrelated clear keeps notice');
 sandbox.clearProductFormMessage('duplicate');
 assert.match(element.outerHTML,/hidden/);
 assert.match(html,/product-form-head"><h2 class="sec">Add Product/);
 assert.match(html,/productFormMessageHtml\(\)/);
});

test('duplicate and Add Product errors explain why inline, not only toast',()=>{
 assert.match(html,/This product already exists, so a duplicate was not created\. Its saved information is loaded below for update/);
 assert.match(html,/It cannot be added again, and Edit permission is required to update it/);
 assert.match(html,/name matches .* but the code matches/);
 assert.match(html,/Product Name is required\. Enter a product name, then save again/);
 assert.match(html,/Select at least one shop for this product, then save again/);
 assert.match(html,/fix the price or discount, then save again/);
 assert.match(html,/currentRoute\(\)==="newproduct"[\s\S]*?setProductFormMessage\(m,"error","toast"\)/);
 assert.match(html,/if\(route==="newproduct"\)clearProductFormMessage\(\);\s*FORM_RESET_PENDING=true;render\(false\);return false/);
 assert.match(html,/cancelEdit:function\(route\)\{if\(route==="newproduct"\)clearProductFormMessage\(\)/);
});

test('supplier search is a polished custom dropdown everywhere it matters',()=>{
 assert.doesNotMatch(html,/inv-supplier-list/);
 assert.doesNotMatch(html,/<datalist id="inv-supplier-list">/);
 assert.match(html,/supplierSearchHtml\("purchase","",d\.party,"Search supplier"\)/);
 assert.match(html,/type:"supplier",context:"product",ph:"Search supplier"/);
 assert.match(html,/supplierSearchHtml\("supplierpayment","supplier",SP\.supplier,"Search supplier"\)/);
 assert.match(html,/type:"suppliersearch",ph:"Search supplier"/);
 assert.match(html,/supplierSearch:function\(context,q,showAll\)/);
 assert.match(html,/\[x\.mobile,/);
 assert.match(html,/Due ৳/);
 assert.match(html,/No supplier found — check the spelling, or add a new supplier with the \+ button/);
 assert.match(html,/e\.key==="ArrowDown"\|\|e\.key==="ArrowUp"/);
});

test('supplier product and code dropdowns share clean white card styling',()=>{
 assert.match(html,/\.ddlist,\.searchdrop\{position:absolute;left:auto!important;right:0!important;width:max\(100%,min\(340px,92vw\)\)!important/);
 assert.match(html,/background:#fff!important;color:var\(--ink\);border:1px solid #dfe7e3!important;border-radius:18px!important/);
 assert.match(html,/box-shadow:0 24px 55px rgba\(15,60,55,\.20\)/);
 assert.match(html,/\.dditem:hover,\.dditem\.active,\.searchitem:hover,\.searchitem\.active\{background:#eef8f3!important/);
 assert.match(html,/\.dditem \.dd-main small,\.searchitem \.dd-main small/);
 assert.match(html,/id="ddlist-product-code"/);
 assert.match(html,/id="ddlist-pos"/);
 assert.match(html,/Code: '.*Stock:/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('purchase buttons short, no Paper Size, print opens immediately after save',()=>{
 assert.doesNotMatch(html,/Product Purchase \+ A4 Print|Product Purchase \+ POS Print/);
 assert.match(html,/\(sale\?"Perform Sale":"Purchase"\)/);
 assert.match(html,/\(sale\?"Perform Sale \+ POS Print":"A4 Print"\)/);
 assert.match(html,/saveInvoice\('\+jsArg\(kind\)\+',\\'printpos\\'\)">POS Print<\/button>/);
 assert.doesNotMatch(html,/Paper Size <select/);
 assert.match(html,/else if\(mode==="print"\|\|mode==="printpos"\|\|mode==="save"\)\{\s*FOCUS_SCAN=true;render\(false\);printHtml\(mode==="printpos"\?purchasePosHtml\(rec\):invoiceHtml\(rec\),true\)/);
 assert.match(html,/if\(auto\)\{\s*window\.print\(\);/);
});

test('Add Product full-screen balanced grid alignment',()=>{
 assert.equal(html,appHtml);
 assert.match(html,/\.product-form-full form\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
 assert.match(html,/\.product-form-full \.field-wide\{grid-column:1\/-1\}/);
 assert.match(html,/class="field field-wide"/);
 assert.match(html,/\.product-form-full input\.in,\.product-form-full select\.in\{height:46px/);
 assert.match(html,/\.product-form-full \.shopchip\{display:flex;flex-direction:column;height:100%\}/);
 assert.match(html,/\.product-form-full \.shopchip \.shop-extra\{margin-top:auto/);
 assert.match(html,/@media\(max-width:1150px\)\{\.product-form-full form\{grid-template-columns:repeat\(2/);
 assert.match(html,/@media\(max-width:680px\)\{\.product-form-full form\{grid-template-columns:minmax\(0,1fr\)\}/);
 assert.match(html,/ph:"Discount",cls:editRow\?f\.cls:"field-span2"/);
});
