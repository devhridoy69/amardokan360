'use strict';
// POS header counter opening chip + Sales Report user/branch filters.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const bootstrap=fs.readFileSync(
 path.join(root,'backend/src/routes/bootstrap.js'),'utf8');

test('POS header: own opening balance chip beside title, entry modal',()=>{
 assert.equal(html,appHtml,'index.html and app.html identical');
 // chip sits in the red area right of "New Invoice — POS Sale", sale only
 assert.match(html,/sale\?posOpeningChipHtml\(d\.shopId\)\+posSalesChipHtml\(d\.shopId\):""/);
 assert.match(html,/id="pos-opening-chip"/);
 assert.match(html,/"Opening Balance: ৳"\+money\(total\)/);
 assert.match(html,/"Set Opening Balance"/);
 assert.match(html,/from '\+esc\(last\.receivedFrom\)/);
 // strict own rows only (boss bootstrap has all rows; chip filters mine)
 assert.match(html,/function posOwnOpeningRows\(shopId\)/);
 assert.match(html,/String\(r\.salesmanId\)===String\(u\.apiId\)/);
 assert.match(html,/r\.date===today\(\)/);
 // entry modal reuses counter opening workflow + API
 assert.match(html,/App\.posOpeningModal=function\(\)/);
 assert.match(html,/Cash in hand you started the counter with today/);
 assert.match(html,/Received From \(Owner \/ Manager\)/);
 assert.match(html,/App\.posOpeningSave=async function\(\)/);
 assert.match(html,/body=\{counter:1,branch_id:\+shopId/);
 // submitted opening locks at POS: create only, never PUT/update
 assert.doesNotMatch(html,/existing\?"\/api\/opening-balances\/"\+existing\.id/);
 assert.match(html,/Submitted opening is locked/);
 assert.match(html,/can\("openingbalance","create"\)/);
 assert.match(html,/Opening Balance Create permission required/);
 // boss at POS enters only his own opening
 assert.match(html,/if\(isBossUser\(\)&&u&&u\.apiId!=null\)body\.salesman_user_id=\+u\.apiId/);
});

test('bootstrap: POS user gets only own counter opening, boss all needs view',()=>{
 assert.match(bootstrap,
  /OPT\('opening_balances',view\('openingbalance'\)\|\|view\('newinvoice'\)/);
 assert.match(bootstrap,
  /view\('openingbalance'\)&&\['superadmin','admin','manager'\]\.includes\(u\.role\)/);
 assert.match(bootstrap,/o\.salesman_user_id=\?/);
});

test('sales report: user + branch select filters combine, totals full aggregates',()=>{
 assert.match(html,/\{k:"user",label:"User",type:"select",ph:"All Users",options:salesUserOpts\}/);
 assert.match(html,/\{k:"branch",label:"Branch",type:"select",ph:"All Branches",options:salesBranchOpts\}/);
 // branch options are allowed branches only
 assert.match(html,/function salesBranchOpts\(\)\{\s*return userAllowedShops\(\)/);
 // user options merge user list + invoice users of allowed branches
 assert.match(html,/function salesUserOpts\(\)/);
 assert.match(html,/userCanBranch\(currentUser\(\),r\.shopId\|\|operatingShopId\(\)\)/);
 // combined filtering in salesRows; branch select overrides active scope
 // but never leaves allowed branches
 assert.match(html,/var base=f\.branch\?S\.invoices\.filter/);
 assert.match(html,/\(!f\.user\|\|r\.user===f\.user\)/);
 assert.match(html,/\(!f\.branch\|\|String\(r\.shopId\)===String\(f\.branch\)\)/);
 // footer totals are server full aggregates for the same filters
 // (detail rows are LIMIT 200; local sum only as demo fallback)
 assert.match(html,/footer:\["","","","Total \(Net\)","","",num\(_agg\?_agg\.qty:tQty\)/);
 assert.match(html,/money\(_agg\?_agg\.total:sum\(rs,"totalBill"\)\)/);
 // statement/profit share the same user+branch filters
 assert.match(html,/var stmtFilters=.*salesUserOpts.*salesBranchOpts/);
 // collection totals respect the same user/branch selection
 assert.match(html,/collections\)\.filter\(function\(r\)\{return inRange\(r,f\)&&\(!f\.customer\|\|r\.customer===f\.customer\)&&\(!f\.user\|\|r\.user===f\.user\)&&\(!f\.branch/);
});
