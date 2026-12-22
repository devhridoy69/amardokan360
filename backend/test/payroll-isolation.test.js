'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'../..',p),'utf8');
test('payroll isolation: HRM writes no supershop expense/ledger',()=>{
 const modules=read('backend/src/routes/modules.js');
 assert.ok(!modules.includes("type:'salary'"));
 assert.ok(!modules.includes("type:'salary_delete'"));
 assert.ok(!modules.includes('Salary Advance - ${'));
 assert.ok(!modules.includes('Salary - ${'));
 const index=read('index.html');
 for(const id of['pay-account','adv-account','sal-account','pp-account'])
  assert.ok(!index.includes(id),id);
 assert.ok(!index.includes('scopedRows(S.staffPayments).forEach(function(r){push('));
 assert.equal(index,read('frontend/public/app.html'));
 const mig=read('database/migrations/2026-12-22-payroll-isolation.sql');
 assert.match(mig,/hrm_payroll_ledger_archive/);
 assert.match(mig,/DELETE FROM cash_ledger/);
 assert.match(mig,/UPDATE salary_payments SET account_id=NULL/);
});
