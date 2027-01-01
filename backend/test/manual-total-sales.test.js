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

test('Manual Total Sales separate permission + menu + route',()=>{
 assert.strictEqual(perms.PAGES.accounts.manualtotalsales,'vcedp');
 assert.match(html,/\["manualtotalsales","Manual Total Sales","vcedp"\]/);
 assert.match(html,/\["Manual Total Sales","manualtotalsales"\]/);
 assert.match(html,/manualtotalsales:renderManualTotalSales/);
 const no={role:'staff',permissions:{}};
 const yes={role:'staff',permissions:{manualtotalsales:['view']}};
 assert.strictEqual(perms.can(no,'manualtotalsales','view'),false);
 assert.strictEqual(perms.can(yes,'manualtotalsales','view'),true);});

test('isolated: manual table, no ledger/dashboard posting',()=>{
 assert.match(mig,/CREATE TABLE IF NOT EXISTS manual_total_sales/);
 const api=modules.slice(modules.indexOf("app.get('/manual-total-sales'"),
  modules.indexOf("app.post('/opening-balances'"));
 assert.match(api,/INSERT INTO manual_total_sales/);
 assert.ok(!/cash_ledger|opening_balances|invoices/.test(
  api.replace(/never posts to cash_ledger[^.]*\./,'')));
 // day sheet reads manual amount for Final Cash only
 assert.match(modules,/FROM manual_total_sales/);
 assert.match(modules,/const salesC=manualSalesC==null\?0:manualSalesC/);
 const sheet=modules.slice(modules.indexOf('async function daySheetData'),
  modules.indexOf('// Day Open Cash Entry'));
 assert.ok(!/'sale'|'exchange_payment'|advance_bookings/.test(sheet),
  'auto sales must never reach the day sheet');
 assert.match(html,/Manual entry only/);});
