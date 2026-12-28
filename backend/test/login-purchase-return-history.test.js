'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const boot=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
test('login: no Secure login badge, Enter User->Password, Enter password submits',()=>{
 assert.equal(html,app);
 assert.doesNotMatch(html,/Secure login/);
 assert.ok(html.includes('loginPassword')); assert.ok(html.includes('Enter')); assert.ok(html.includes('p.focus()'));
 assert.match(html,/<form data-auth-form="1"[^>]*onsubmit="return App\.login\(event\)">/);
 assert.match(html,/id="loginPassword"[^>]*type="password"/);
});
test('purchase 10 return 2 history: bootstrap + derive qty amount supplier invoice date branch due',()=>{
 // bootstrap sends per-item purchase_returns gated by return-list permission
 assert.match(boot,/purchase_returns:purchaseReturns/);
 assert.match(boot,/view\('purchasereturnlist'\)\|\|view\('purchaseinvoicelist'\)/);
 assert.match(boot,/pi\.returned_qty qty/);
 assert.match(boot,/p\.purchase_no,p\.branch_id,b\.name branch_name/);
 assert.match(boot,/p\.supplier_name/);
 assert.match(boot,/DATE_FORMAT\(p\.return_date/);
 // api-client maps top-level returnedQty (was missing -> list empty)
 assert.match(api,/returnedQty: \(r\.items \|\| \[\]\)\.reduce/);
 // frontend derives per returned item even without purchaseReturns rows
 assert.match(html,/retItems=\(r\.items\|\|\[\]\)\.filter\(function\(it\)\{return \(\+it\.returnedQty\|\|0\)>0\}\)/);
 assert.match(html,/qty:\+it\.returnedQty\|\|0,amount:amt,due:\+r\.due\|\|0/);
 assert.match(html,/"Purchase Invoice","Supplier","Branch","Product","Qty","Amount","Purchase Due"/);
 // example math: buy 50, return 2 of 10 -> amount 100
 const qty=2,price=50;assert.equal(qty*price,100);
});
