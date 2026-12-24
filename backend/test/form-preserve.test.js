'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');

function control(name,type,value,checked){
 return {name,id:'',type,value,checked:!!checked,selectionStart:null,selectionEnd:null,
  getAttribute(){return null},focus(){this.focused=true},setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b}};
}
function form(controls){
 return {getAttribute(k){return k==='data-preserve-form'?'crud:newproduct':null},
  querySelectorAll(){return controls}};
}

test('background rerender preserves unsaved Add Product inputs',()=>{
 const start=html.indexOf('function preservedFormSnapshot()');
 const end=html.indexOf('function portalStickyBar()',start);
 assert.ok(start>0&&end>start,'snapshot functions present');
 const name=control('name','text','Rice 5kg');
 name.selectionStart=4;name.selectionEnd=4;
 const before=[name,control('sell','number','650'),control('group','select','Grocery'),
  control('shopIds','checkbox','shop1',true),control('shopIds','checkbox','shop2',false),
  control('shopQty_shop1','number','25'),control('secret','password','do-not-keep')];
 const after=[control('name','text',''),control('sell','number',''),control('group','select',''),
  control('shopIds','checkbox','shop1',false),control('shopIds','checkbox','shop2',true),
  control('shopQty_shop1','number',''),control('secret','password','')];
 let forms=[form(before)],scrolled=null;
 const sandbox={
  document:{activeElement:name,querySelectorAll(){return forms},getElementById(){return null}},
  window:{scrollY:840,scrollTo(x,y){scrolled=[x,y]},App:{shopSelectCount(){}}},
  App:{shopSelectCount(){}}
 };
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 const snap=sandbox.preservedFormSnapshot();
 forms=[form(after)];
 sandbox.restorePreservedForm(snap);
 assert.equal(after[0].value,'Rice 5kg');
 assert.equal(after[1].value,'650');
 assert.equal(after[2].value,'Grocery');
 assert.equal(after[3].checked,true);
 assert.equal(after[4].checked,false);
 assert.equal(after[5].value,'25');
 assert.equal(after[6].value,'','password never preserved');
 assert.equal(after[0].focused,true);
 assert.deepEqual(scrolled,[0,840]);
});

test('preserve only same-route background render; explicit reset clears',()=>{
 assert.match(html,/data-preserve-form="crud:/);
 assert.match(html,/scroll===false&&LAST_ROUTE===route&&!FORM_RESET_PENDING/);
 assert.match(html,/restorePreservedForm\(_preservedForm\)/);
 assert.match(html,/FORM_RESET_PENDING=true;render\(false\);return false/);
 assert.match(html,/FORM_RESET_PENDING=true;render\(false\);window\.scrollTo\(0,0\)/);
 assert.match(html,/cancelEdit:function\(route\)\{if\(route==="newproduct"\)clearProductFormMessage\(\);ui\(route\)\.editId=null;FORM_RESET_PENDING=true;render\(false\)\}/);
 assert.match(api,/window\.addEventListener\("focus", focusRefresh\)/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});
