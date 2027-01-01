'use strict';
// Submitted counter opening locks: POS user can neither increase nor
// decrease it; only Admin (Admin panel) corrects any user's opening,
// with a written cause recorded in the Admin Opening Edit Report.
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const html=read('index.html'),app=read('frontend/public/app.html');
const modules=read('backend/src/routes/modules.js');
const bootstrap=read('backend/src/routes/bootstrap.js');
const api=read('frontend/public/api-client.js');
const schema=read('database/schema.sql');
const mig=read('database/migrations/2026-12-25-opening-admin-audit.sql');

test('backend: counter edit/delete admin-only, cause + audit row',()=>{
 assert.match(modules,/const counterEdit=isCounterOpening\(cur\)/);
 assert.match(modules,/if\(!\['admin','superadmin'\]\.includes\(req\.user\.role\)\)throw forbidden\(\s*'Opening balance is locked after submit/);
 assert.doesNotMatch(modules,/can only be increased/);
 assert.match(modules,/Adjustment Cause is required — write why this opening/);
 assert.match(modules,/INSERT INTO opening_balance_adjustments/);
 assert.match(modules,/old_amount,new_amount,cause,created_by/);
 assert.match(modules,/Counter Opening Admin Edit/);
 assert.match(modules,/isCounterOpening\(cur\)&&!\['admin','superadmin'\]\.includes\(req\.user\.role\)/);
 // identity of a submitted opening cannot be moved, amount only
 assert.match(modules,/only the amount can be corrected/);
});

test('backend: edit report endpoint + bootstrap are Admin only',()=>{
 assert.match(modules,/app\.get\('\/opening-balances\/adjustments'/);
 assert.match(modules,/Opening Balance edit report is Admin only/);
 assert.match(bootstrap,/OPT\('opening_adjustments',\s*\['admin','superadmin'\]\.includes\(u\.role\)&&view\('openingbalance'\)/);
 assert.match(bootstrap,/opening_adjustments:openingAdjustments/);
 assert.match(api,/b\.opening_adjustments/);
 assert.match(api,/S\.openingAdjustments/);
});

test('schema + migration: adjustment audit table',()=>{
 for(const s of[schema,mig]){
  assert.match(s,/CREATE TABLE IF NOT EXISTS opening_balance_adjustments/);
  assert.match(s,/old_amount DECIMAL\(12,2\) NOT NULL/);
  assert.match(s,/new_amount DECIMAL\(12,2\) NOT NULL/);
  assert.match(s,/cause VARCHAR\(500\) NOT NULL/);
  assert.match(s,/salesman_name VARCHAR\(160\)/);
  assert.match(s,/admin_name VARCHAR\(160\)/);}
});

test('frontend: POS locked, Admin panel cause + report list',()=>{
 assert.equal(html,app,'index.html = frontend/public/app.html');
 assert.match(html,/Submitted opening is locked — it cannot be increased or decreased/);
 assert.doesNotMatch(html,/Locked — Admin correction only/);
 assert.doesNotMatch(html,/can only increase opening balance/);
 assert.match(html,/Admin Opening Edit Report/);
 assert.match(html,/\["Edit Date","User","Branch","Opening Date","Shift","Old Amount","New Amount","Admin","Cause"\]/);
 assert.match(html,/ob-cadjustment-cause/);
 assert.match(html,/counterRow&&!isAdminUser\(\)\)act='<span class="chip">Locked<\/span>'/);
 // POS save never PUTs an existing opening
 assert.doesNotMatch(html,/existing\?"\/api\/opening-balances\/"\+existing\.id/);
});
