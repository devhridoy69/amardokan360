'use strict';
/* Server-side reports: registry/permission/scope/export guards. */
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');

test('report-rows registry covers sales, invoice list, reports',()=>{
 const src=read('backend/src/routes/report-rows.js');
 for(const k of['salesreport','invoicelist','monthlysales','salesstatement',
  'salesprofit','productreport','productwisesale','groupwisesales',
  'supplierwisesales','salesreturnreport','paychannelreport','branchsales',
  'dailyclosing','stock','incomereport','expensereport','expensecatreport',
  'statement','newstatement','openingclosing','customerdue','todaysdue',
  'staffpaymentlist','staffsalaryreport','staffattendancereport',
  'deletedreports','stocktransferreport','activitylogs','returnlist',
  'recyclebin','purchaseinvoicelist','purchasereturnlist'])
  assert.ok(src.includes(k+':{page:'),k);
});
test('permission checked before query, export needs print tick',()=>{
 const src=read('backend/src/routes/report-rows.js');
 assert.ok(src.indexOf("can(req.user,reg.page,'view')")<src.indexOf('await one('));
 assert.ok(src.includes("req.query.export==='1'&&!can(req.user,reg.page,'print')"));
 assert.ok(src.includes('EXPORT_CAP=10000'));
 assert.ok(src.includes('truncated'));
});
test('branch scope + cost masking + full filtered sums',()=>{
 const src=read('backend/src/routes/report-rows.js');
 assert.ok(src.includes('resolveBranch(req'));
 assert.ok(src.includes('branchScope(req,col)'));
 assert.ok(src.includes("can(req.user,'costprice','view')"));
 assert.ok(src.includes('COUNT(*) total'));
 assert.ok(src.includes('filterTotals(rows,ctx)'));
});
test('frontend server mode + export intercept + index=app',()=>{
 const idx=read('index.html'),app=read('frontend/public/app.html');
 assert.strictEqual(idx,app);
 for(const s of['srGet(route,u)','srExport(route','SR_GROUPED',
  'Server report failed'])assert.ok(idx.includes(s),s);
 const api=read('frontend/public/api-client.js');
 assert.ok(api.includes('/api/report-rows/'));
 assert.ok(api.includes('reportRows: reportRows'));
});
test('report indexes migration mirrored in schema',()=>{
 const mig=read('database/migrations/2027-01-02-report-indexes.sql');
 const schema=read('database/schema.sql');
 for(const name of['idx_inv_branch_status_return','idx_pur_branch_status_date',
  'idx_ledger_branch_date_type','idx_log_action_branch'])
  {assert.ok(mig.includes(name),name);assert.ok(schema.includes(name),name);}
});
test('route registered in app',()=>{
 assert.ok(read('backend/src/app.js').includes("'report-rows'"));
});
