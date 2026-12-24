'use strict';
// No optimistic/local create without permission in ANY module:
// category add needs its own Create grant (newcustomer create is not
// enough), plus buttons hide, diff-sync rolls back synchronously,
// backend requirePerm stays the second line, warning is a popup.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const customers=fs.readFileSync(path.join(root,'backend/src/routes/customers.js'),'utf8');
const {preset,can}=require('../src/permissions');

test('customer category needs newgroup create, not newcustomer create',()=>{
 const staff={role:'staff',permissions:preset('staff')};
 assert.equal(can(staff,'newcustomer','create'),true);
 assert.equal(can(staff,'newgroup','create'),false);
 assert.match(html,/addCustomerGroupModal:function\(\)\{if\(!can\("newgroup","create"\)\)return denyPerm\("newgroup","create"\)/);
 assert.doesNotMatch(html,/c\.store==="groups"&&CUS_DRAFT&&can\("newcustomer","create"\)/);
 assert.match(html,/deleteCustomerGroup:function\(\)\{if\(!can\("newgroup","delete"\)\)/);
 assert.match(customers,/app\.post\('\/customer-groups',\{preHandler:requirePerm\('newgroup','create'\)\}/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('plus/minus buttons hide without permission; deny is English popup',()=>{
 assert.match(html,/function plusAllowed\(handler\)/);
 assert.match(html,/var _plus=f\.plus&&plusAllowed\(f\.plus\)/);
 assert.match(html,/if\(f\.plus&&plusAllowed\(f\.plus\)\)/);
 assert.match(html,/openModal\("Permission required"/);
 assert.match(html,/Nothing was created or changed\. Ask Admin to grant it\./);
});

test('diff-sync guard rolls back unauthorized create/edit/delete at once',()=>{
 assert.match(api,/function guardDiff\(before\)/);
 assert.match(api,/guardDiff\(before\); \/\/ synchronous rollback/);
 assert.match(api,/guardDiff\(before\); \/\/ second line/);
 for(const k of ['groups: "newgroup"','prodGroups: "productgroup"',
  'incomeCats: "incomehead"','expenseCats: "expensehead"',
  'customers: "newcustomer"','products: "newproduct"','users: "users"'])
  assert.ok(api.includes(k),k);
 assert.match(api,/unauthorized CREATE: remove local row at once/);
 assert.match(api,/unauthorized DELETE: restore deleted server row/);
 assert.match(api,/refresh\(true\); \/\/ immediate rollback/);
});
