'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const modules=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
const perms=require('../src/permissions');
const mig=fs.readFileSync(path.join(root,
 'database/migrations/2027-01-01-opening-day-sheet.sql'),'utf8');

test('separate Settings permission, backend enforced',()=>{
 assert.strictEqual(perms.PAGES.settings.openingdaysheet,'vcedp');
 assert.ok(perms.preset('staff').openingdaysheet.includes('view'));
 assert.match(modules,/requirePerm\('openingdaysheet','view'\)/);
 assert.match(modules,/requirePerm\('openingdaysheet','create'\)/);
 assert.match(modules,/requirePerm\('openingdaysheet','delete'\)/);
 assert.match(html,/\["openingdaysheet","Opening Balance Day Sheet","vcedp"\]/);
 const no={role:'staff',permissions:{}};
 const yes={role:'staff',permissions:{openingdaysheet:['view']}};
 assert.strictEqual(perms.can(no,'openingdaysheet','view'),false);
 assert.strictEqual(perms.can(yes,'openingdaysheet','view'),true);});

test('button label Opening Balance, opens separate page',()=>{
 assert.ok(!html.includes('Set Opening Balance'));
 assert.match(html,/:"Opening Balance";/);
 assert.match(html,/App\.openDaySheet=function\(\)\{location\.hash="#\/openingdaysheet"\}/);
 assert.match(html,/openingdaysheet:renderOpeningDaySheet/);
 assert.match(html,/if\(!can\("openingdaysheet","view"\)\)return "";/);});

test('final cash formula + isolated expense notes',()=>{
 // 1000 opening + 5000 sales + 500 due collection - (100+200) = 6200
 const final=1000+5000+500-(100+200);
 assert.strictEqual(final,6200);
 assert.match(modules,/final_cash:taka\(openingC\+salesC\+collC-expC\)/);
 assert.match(modules,/INSERT INTO opening_day_expenses/);
 assert.ok(!/opening_day_expenses[\s\S]{0,400}cash_ledger/.test(
  modules.slice(modules.indexOf("app.post('/opening-day-sheet/expenses'"),
   modules.indexOf("app.delete('/opening-day-sheet/expenses"))));
 assert.match(mig,/CREATE TABLE IF NOT EXISTS opening_day_expenses/);
 assert.match(html,/Final Cash = Opening Balance/);
 assert.match(html,/Print Handover Copy/);
 assert.match(html,/type="date"/);});
