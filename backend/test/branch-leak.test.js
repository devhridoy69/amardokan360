'use strict';
// Branch leak: a branch user must never see/edit another branch's
// account/customer/supplier (global NULL-branch masters stay shared),
// global search follows the same scope + permission, and an
// attendance-only user never receives employee NID/bank/pay fields.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const {entityScope,assertEntityBranch,newEntityBranch,
 entityBranchUpdate}=require('../src/branch-scope');

const staff={user:{role:'staff',branch_ids:[2]}};
const multi={user:{role:'manager',branch_ids:[2,3]}};
const admin={user:{role:'admin',branch_ids:[]}};

test('entityScope: own branch + global, never another branch',()=>{
 assert.deepEqual(entityScope(staff,'c.branch_id'),
  {sql:'(c.branch_id IN (?) OR c.branch_id IS NULL)',params:[2]});
 assert.deepEqual(entityScope(multi,'branch_id').params,[2,3]);
 assert.deepEqual(entityScope(admin,'branch_id'),{sql:'1=1',params:[]});
 // selected branch filter narrows even for admin, global stays
 assert.deepEqual(entityScope({user:admin.user,branchId:5},'a.branch_id'),
  {sql:'(a.branch_id=? OR a.branch_id IS NULL)',params:[5]});
 assert.deepEqual(entityScope({user:{role:'staff',branch_ids:[]}},'branch_id'),
  {sql:'branch_id IS NULL',params:[]});
});

test('assertEntityBranch blocks other branch, allows own/global/admin',()=>{
 assert.throws(()=>assertEntityBranch(staff,9,'Customer'),
  /belongs to another branch/);
 assert.doesNotThrow(()=>assertEntityBranch(staff,2,'Customer'));
 assert.doesNotThrow(()=>assertEntityBranch(staff,null,'Customer'));
 assert.doesNotThrow(()=>assertEntityBranch(admin,9,'Customer'));
});

test('new record branch: branch user never silently global',()=>{
 assert.equal(newEntityBranch(staff,undefined,'Customer'),2);
 assert.equal(newEntityBranch(staff,2,'Supplier'),2);
 assert.throws(()=>newEntityBranch(staff,9,'Account'),/assigned branch/);
 assert.equal(newEntityBranch(admin,undefined,'Customer'),null);
 assert.throws(()=>newEntityBranch(multi,undefined,'Customer'),
  /branch_id is required/);
});

test('branch assignment change is Admin only (no claiming global)',()=>{
 assert.equal(entityBranchUpdate(staff,2,undefined,'Customer'),2);
 assert.equal(entityBranchUpdate(staff,2,2,'Customer'),2);
 assert.throws(()=>entityBranchUpdate(staff,null,2,'Customer'),
  /Only Admin can change the branch/);
 assert.throws(()=>entityBranchUpdate(staff,2,null,'Customer'),
  /Only Admin can change the branch/);
 assert.equal(entityBranchUpdate(admin,null,2,'Customer'),2);
 assert.equal(entityBranchUpdate(admin,2,null,'Customer'),null);
});

test('backend surfaces are entity-scoped',()=>{
 const customers=read('backend/src/routes/customers.js');
 assert.match(customers,/entityScope\(req,'c\.branch_id'\)/);
 assert.match(customers,/entityScope\(req,'s\.branch_id'\)/);
 assert.match(customers,/assertEntityBranch\(req,customer\.branch_id,'Customer'\)/);
 assert.match(customers,/assertEntityBranch\(req,supplier\.branch_id,'Supplier'\)/);
 assert.match(customers,/newEntityBranch\(req,b\.branch_id,'Supplier'\)/);
 // due figures count only accessible branches
 assert.match(customers,/branchScope\(req,'i\.branch_id'\)/);
 assert.match(customers,/branchScope\(req,'p\.branch_id'\)/);
 const boot=read('backend/src/routes/bootstrap.js');
 assert.match(boot,/custScope=entityScope\(req,'c\.branch_id'\)/);
 assert.match(boot,/supScope=\(can\(u,'purchase','create'\)/); // any-branch supplier for purchase/product add
 assert.match(boot,/accScope=entityScope\(req,'a\.branch_id'\)/);
 const reports=read('backend/src/routes/reports.js');
 assert.match(reports,/canCust=can\(req\.user,'customerdue','view'\)/);
 assert.match(reports,/canSup=can\(req\.user,'supplier','view'\)/);
 assert.match(reports,/entityScope\(req,'branch_id'\)/);
 const accounts=read('backend/src/routes/accounts.js');
 assert.match(accounts,/newEntityBranch\(req,req\.body\.branch_id,'Account'\)/);
 // sale/purchase/booking/opening reject another branch's party
 assert.match(read('backend/src/routes/sales.js'),
  /Selected customer belongs to another branch/);
 assert.doesNotMatch(accounts,/Selected supplier belongs to another branch/); // supplier any-branch usable in purchase
 assert.match(read('backend/src/routes/modules.js'),
  /Selected customer belongs to another branch/);
});

test('attendance-only user gets no NID/bank/pay in bootstrap',()=>{
 const boot=read('backend/src/routes/bootstrap.js');
 assert.match(boot,/if\(!view\('employees'\)\)\{[\s\S]*?e\.nid=null;[\s\S]*?e\.guarantor_nid=null;/);
 assert.match(boot,/if\(!view\('salary'\)\)\{[\s\S]*?e\.bank_name=null;e\.bank_account=null;[\s\S]*?e\.mobile_banking_no=null;/);
});

test('supplier branch column: schema + idempotent migration',()=>{
 assert.match(read('database/schema.sql'),
  /CREATE TABLE IF NOT EXISTS suppliers\([\s\S]*?branch_id BIGINT UNSIGNED NULL/);
 const mig=read('database/migrations/2026-12-25-supplier-branch.sql');
 assert.match(mig,/ALTER TABLE suppliers\s+ADD COLUMN IF NOT EXISTS branch_id/);
});

test('frontend: shopId mapped, operating branch on create, search guard',()=>{
 const api=read('frontend/public/api-client.js');
 assert.match(api,/shopId: sid\(c\.branch_id\)/);
 assert.match(api,/shopId: sid\(s\.branch_id\)/);
 assert.match(api,/\["customers", "suppliers", "accounts"\][\s\S]*?operatingShopId/);
 const html=read('index.html');
 assert.match(html,/function entityVisible\(r\)/);
 assert.match(html,/S\.customers\.filter\(function\(c\)\{return entityVisible\(c\)&&/);
 assert.match(html,/S\.suppliers\.filter\(function\(x\)\{return entityVisible\(x\)&&/);
 assert.equal(html,read('frontend/public/app.html'),
  'index.html = frontend/public/app.html');
});
