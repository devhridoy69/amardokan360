'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const modules=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
const perms=require('../src/permissions');
const mig=fs.readFileSync(path.join(root,
 'database/migrations/2027-01-02-manual-total-sales.sql'),'utf8');

test('Accounts Opening Balance shows POS day sheet UI',()=>{
 assert.match(html,/openingbalance:renderOpeningDaySheet/);
 assert.match(html,/openingdaysheet:renderOpeningDaySheet/);
 assert.ok(!html.includes('openingbalance:renderOpeningBalance'));});

test('no Manual Total Sales module/menu/permission/route',()=>{
 assert.strictEqual(perms.PAGES.accounts.manualtotalsales,undefined);
 assert.ok(!html.includes('manualtotalsales'));
 assert.ok(!html.includes('Manual Total Sales'));
 assert.ok(!modules.includes('manualtotalsales'));
 assert.ok(!modules.includes("'/manual-total-sales'"));});

test('Total Sales inline input + Save in Opening Balance summary',()=>{
 assert.match(html,/id="ds-totalsales"/);
 assert.match(html,/App\.daySheetTotalSalesSave\(\)/);
 assert.match(html,/\/api\/opening-day-sheet\/total-sales/);
 assert.match(modules,/app\.post\('\/opening-day-sheet\/total-sales'/);
 assert.match(modules,/requireAnyPerm\(\[\['openingdaysheet','create'\]/);});

test('isolated: manual table, no ledger/dashboard posting, auto hidden',()=>{
 assert.match(mig,/CREATE TABLE IF NOT EXISTS manual_total_sales/);
 const api=modules.slice(modules.indexOf("app.post('/opening-day-sheet/total-sales'"),
  modules.indexOf("app.post('/opening-balances'"));
 assert.match(api,/INSERT INTO manual_total_sales/);
 assert.ok(!/cash_ledger|opening_balances|invoices/.test(api));
 assert.match(modules,/FROM manual_total_sales/);
 assert.match(modules,/const salesC=manualSalesC==null\?0:manualSalesC/);
 const sheet=modules.slice(modules.indexOf('async function daySheetData'),
  modules.indexOf('// Day Open Cash Entry'));
 assert.ok(!/'sale'|'exchange_payment'|advance_bookings/.test(sheet),
  'auto sales must never reach the day sheet');});
