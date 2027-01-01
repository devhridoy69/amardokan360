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
test('DD/MM/YY date system + cross-year range regression',()=>{
 const vm=require('node:vm');
 const hsrc=read('backend/src/helpers.js');
 const fn=hsrc.match(/function validDate[\s\S]*?\nconst reqDate/)[0].replace(/\nconst reqDate$/,'');
 const ctx={DATE_RE:/^\d{4}-\d{2}-\d{2}$/};vm.runInNewContext(fn+';this.parseDateInput=parseDateInput',ctx);
 const parseDateInput=ctx.parseDateInput;
 assert.strictEqual(parseDateInput('01/12/26'),'2026-12-01');
 assert.strictEqual(parseDateInput('01/01/27'),'2027-01-01');
 assert.strictEqual(parseDateInput('01/12/2026'),'2026-12-01');
 assert.strictEqual(parseDateInput('2026-12-01'),'2026-12-01');
 assert.strictEqual(parseDateInput('31/02/26'),null);
 assert.strictEqual(parseDateInput('12/13/26'),null);
 const idx=read('index.html');
 assert.ok(idx.includes('placeholder="DD/MM/YY"'));
 assert.ok(idx.includes('function parseDateInput'));
 assert.ok(!idx.includes('type="date"'),'no native locale date inputs');
 const src=read('backend/src/routes/report-rows.js');
 assert.ok(src.includes('parseDateInput(f.__start'));
});
