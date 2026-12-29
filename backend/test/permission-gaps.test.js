'use strict';
// Permission gaps 2026-12-23: staff preset parity, salary delete,
// discount own permission, users/branches checkbox, warehouse print.
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const index=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const {preset,sanitizePerms,ALL}=require('../src/permissions');
test('frontend=backend actions for fixed pages, index identical',()=>{
 assert.equal(index,appHtml);
 for(const m of ['["warehouses","Warehouses","vcedp"]',
  '["rackmanagement","Rack Management","vcedp"]',
  '["salary","Salary Payment","vcedp"]',
  'openingbalance:["view","create","edit","print"]',
  'closingbalance:["view","create","edit","print"]',
  'can("salary","delete")','can("warehouses","print")',
  'can("rackmanagement","print")'])
  assert.ok(index.includes(m),'marker '+m);
 assert.ok(!index.includes('can("warehouses","print")||can("warehouses","view")'));
 assert.ok(!index.includes('staffpaymentlist","delete"'));
 assert.deepEqual(ALL.warehouses,['view','create','edit','delete','print']);
 assert.deepEqual(ALL.rackmanagement,['view','create','edit','delete','print']);
 assert.ok(ALL.salary.includes('delete'));
 // sanitize now keeps the new actions (checkbox can grant them)
 const s=sanitizePerms({salary:['view','delete'],warehouses:['view','print'],
  rackmanagement:['print']},'staff');
 assert.deepEqual(s.salary,['view','delete']);
 assert.deepEqual(s.warehouses,['view','print']);
});
test('staff preset opening/closing both sides; manager no delete',()=>{
 const p=preset('staff');
 for(const page of ['openingbalance','closingbalance'])
  assert.deepEqual(p[page],['view','create','edit','print']);
 const m=preset('manager');
 assert.ok(!m.salary.includes('delete')&&m.salary.includes('print'));
 assert.deepEqual(m.branches,['view']);assert.ok(!m.users);
});
test('discount own endpoint; stock sync never sends discount',()=>{
 assert.ok(api.includes('/discount", { method: "PUT"'));
 assert.ok(!api.includes('qty: num(n.qty), discount:'));
 const prod=fs.readFileSync(path.join(root,'backend/src/routes/products.js'),'utf8');
 assert.ok(prod.includes("'/products/:id/discount'"));
 assert.ok(prod.includes("['multishopdiscount','create']"));
 assert.ok(prod.includes('Multi Shop Discount — ask Admin'));
});
test('users/branches checkbox backend, migration preserves print',()=>{
 const users=fs.readFileSync(path.join(root,'backend/src/routes/users.js'),'utf8');
 const branches=fs.readFileSync(path.join(root,'backend/src/routes/branches.js'),'utf8');
 // Can Create is explicit flag authority; users:create tick alone
 // does not bypass No. Delete remains a tick-gated action.
 assert.ok(users.includes('const canCreate=req=>hasCreateFlag(req)'));
 assert.ok(!users.includes("can(req.user,'users','create')"));
 assert.ok(users.includes("can(req.user,'users','delete')"));
 assert.ok(!branches.includes('adminOnly,requirePerm'));
 const mig=fs.readFileSync(path.join(root,
  'database/migrations/2026-12-23-permission-gaps.sql'),'utf8');
 assert.ok(mig.includes("page IN ('warehouses','rackmanagement')"));
 assert.ok(mig.includes('NOT JSON_CONTAINS'));
});
