'use strict';
// POS draft hold cancel: Cancel button in Draft Sales tab + Draft List,
// staff (POS user) permission, held stock back, no money plus/minus.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const sales=fs.readFileSync(path.join(root,'backend/src/routes/sales.js'),'utf8');
const {preset}=require('../src/permissions');

test('Cancel button (labelled) in Draft Sales modal and Draft List',()=>{
 assert.equal((html.match(/>Cancel<\/button>/g)||[]).length>=2,true);
 assert.equal((html.match(/title="Cancel this held draft — held stock goes back, no money moves"/g)||[]).length,2);
 assert.equal((html.match(/event\.stopPropagation\(\);App\.draftDelete\(/g)||[]).length,2,
  'cancel click must not open/continue the draft');
 assert.doesNotMatch(html,/title="Delete draft"/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('POS staff preset can cancel; frontend preset matches backend',()=>{
 assert.deepEqual(preset('staff').draftlist,['view','edit','delete']);
 assert.match(html,/draftlist:\["view","edit","delete"\]/);
 const mig=fs.readFileSync(path.join(root,
  'database/migrations/2026-12-24-draft-cancel-permission.sql'),'utf8');
 assert.match(mig,/UPDATE user_permissions up[\s\S]*u\.role='staff'/);
 assert.match(mig,/base_role='staff'/);
 assert.match(mig,/NOT JSON_CONTAINS/,'idempotent grant');
});

test('cancel confirm explains stock back, no money; open draft cleared',()=>{
 const start=html.indexOf('draftDelete:function(id)');
 const block=html.slice(start,start+1200);
 assert.match(block,/can\("draftlist","delete"\)/);
 assert.match(block,/Cancel held draft/);
 assert.match(block,/Held stock will go back\. No money was taken, so no account will change\./);
 assert.match(block,/adjustBranchStock\(_pp,\+i\.qty\|\|0,d\.shopId\)/,'local held stock released');
 assert.match(block,/DRAFT\.draftId===id[\s\S]*DRAFT=newDraft\(_dk\)/,
  'cancelling the open draft clears POS form');
 assert.match(block,/Draft cancelled — held stock released/);
 // no account/cash adjustment anywhere in cancel path
 assert.doesNotMatch(block,/adjAccount|applyPayments|reversePayments/);
});

test('backend: draft moves no money, cancel releases reserve only',()=>{
 // ledger written only for completed sale
 assert.match(sales,/if\(!isDraft\)await ledger\(conn,\{accountId,branchId,type:'sale'/);
 // draft creation reserves stock
 assert.match(sales,/if\(isDraft\)await deductStock\(conn,branchId,lines,1\);/);
 const del=sales.slice(sales.indexOf("app.delete('/drafts/:id'"));
 const delBlock=del.slice(0,del.indexOf("app.post('/invoices/:id/return'"));
 assert.match(delBlock,/requirePerm\('draftlist','delete'\)/);
 assert.match(delBlock,/role==='staff'&&Number\(inv\.created_by\)!==Number\(req\.user\.id\)/,
  'staff cancels own draft only');
 assert.match(delBlock,/if\(inv\.stock_reserved\)[\s\S]*deductStock\(conn,inv\.branch_id,[\s\S]*-1\)/,
  'held stock released on cancel');
 assert.doesNotMatch(delBlock,/ledger\(/,'cancel moves no money');
});

test('sale completion from draft: stock/money once',()=>{
 assert.match(sales,/if\(resumeDraft\.stock_reserved\)\s*\n?\s*await adjustReserve\(conn,resumeDraft\.branch_id,resumeItems,branchId,lines\);/,
  'only reserve difference moves on completion');
 assert.match(sales,/DELETE FROM invoices WHERE id=\?`,\[resumeDraft\.id\]/,
  'draft removed on completion');
});
