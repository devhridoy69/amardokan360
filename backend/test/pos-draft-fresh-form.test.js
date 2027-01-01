'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('fresh sale draft after Save as Draft is fully cleared',()=>{
 const start=html.indexOf('function newDraft(kind)');
 const end=html.indexOf('function isWalkInCustomer',start);
 assert.ok(start>0&&end>start);
 const sandbox={
  S:{defaultCustomer:'Walk-in Customer',defaultAccount:'Cash'},
  operatingShopId:()=>'shop-a',today:()=>'2026-12-24',nextChallanNo:()=>'CH-1003'
 };
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 const d=sandbox.newDraft('sale');
 assert.equal(d.items.length,0,'cart cleared');
 assert.equal(d.party,'Walk-in Customer','customer reset');
 assert.equal(d.payment,0);assert.equal(d.receive,0);
 assert.equal(d.discount,0);assert.equal(d.transport,0);assert.equal(d.vat,0);
 assert.equal(d.note,'');assert.equal(d.editId,null);assert.equal(d.draftId,undefined);
 assert.equal(d.date,'2026-12-24');
});

test('Save as Draft keeps draft record then resets form and rerenders',()=>{
 const start=html.indexOf('if(mode==="draft"){');
 const end=html.indexOf('if(!d.items.length){toast("Add a product first")',start);
 assert.ok(start>0&&end>start);
 const block=html.slice(start,end);
 // draft record saved into Draft Sales before reset
 assert.match(block,/S\.drafts\.unshift\(_rec\);persistState\(\);/);
 // form replaced with fresh draft on same branch, old DOM values cannot restore
 assert.match(block,/var _draftShop=d\.shopId;DRAFT=newDraft\(kind\);if\(_draftShop\)DRAFT\.shopId=_draftShop;/);
 assert.match(block,/FORM_RESET_PENDING=true;FOCUS_SCAN=true;render\(false\);/);
 // old behaviour (keep editing same draft in place) is gone
 assert.doesNotMatch(block,/d\.draftId=_rec\.id/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('Draft Sales row click / Continue loads draft into POS',()=>{
 // row click in modal list + draft list page, Continue button, delete isolated
 assert.equal((html.match(/onclick:"App\.draftOpen\("/g)||[]).length,2);
 assert.equal((html.match(/>Continue<\/button>/g)||[]).length,2);
 assert.equal((html.match(/event\.stopPropagation\(\);App\.draftDelete\(/g)||[]).length,2);
 assert.match(html,/r\.onclick\?' style="cursor:pointer" title="Click to continue" onclick="'\+r\.onclick\+'"'/);
 // draftOpen loads full saved draft (customer/items/amounts) into POS
 const start=html.indexOf('draftOpen:function(id)');
 const block=html.slice(start,start+700);
 assert.match(block,/DRAFT=JSON\.parse\(JSON\.stringify\(d\.draft\)\);DRAFT\.draftId=d\.id;/);
 assert.match(block,/FORM_RESET_PENDING=true;/);
 assert.match(block,/location\.hash="#\/"\+\(d\.kind==="purchase"\?"purchase":"newinvoice"\)/);
});

test('completing resumed draft removes it and settles stock reserve',()=>{
 // reserved qty not double-deducted; leftover reserve released; draft removed
 assert.match(html,/var _already=_resumeD&&_resumeD\.shopId===d\.shopId\?Math\.min\(_resumeMap\[i\.name\]\|\|0,\+i\.qty\|\|0\):0;/);
 assert.match(html,/adjustBranchStock\(p,-\(\(\+i\.qty\|\|0\)-_already\),d\.shopId\)/);
 assert.match(html,/if\(_resumeMap\[nm\]>0\)\{var _pp=S\.products/);
 assert.match(html,/if\(d\.draftId&&S\.drafts\)S\.drafts=S\.drafts\.filter\(function\(x\)\{return x\.id!==d\.draftId\}\);DRAFT=newDraft\(kind\)/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('fast hold/resume shortcuts F7 hold, F4 resume',()=>{
 assert.match(html,/e\.key==="F7"\)\{e\.preventDefault\(\);if\(DRAFT&&DRAFT\.items&&DRAFT\.items\.length\)App\.saveInvoice\(route==="purchase"\?"purchase":"sale","draft"\)/);
 assert.match(html,/e\.key==="F4"&&route==="newinvoice"\)\{e\.preventDefault\(\);App\.draftSalesModal\(\)\}/);
 assert.match(html,/F7 hold draft · F4 resume draft/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});
