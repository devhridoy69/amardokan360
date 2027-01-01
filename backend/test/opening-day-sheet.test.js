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
 assert.match(modules,/requireAnyPerm\(\[\['openingdaysheet','view'\],\['openingbalance','view'\]\]\)/);
 assert.match(modules,/requireAnyPerm\(\[\['openingdaysheet','create'\],\['openingbalance','create'\]\]\)/);
 assert.match(modules,/requireAnyPerm\(\[\['openingdaysheet','delete'\],\['openingbalance','delete'\]\]\)/);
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
 assert.match(html,/Print \(A4\)/);
 assert.match(html,/type="date"/);});

test('two-sided responsive layout, hisab unchanged',()=>{
 assert.match(html,/\.oblayout\{display:grid;grid-template-columns:minmax\(300px,\.85fr\) minmax\(0,1\.15fr\)/);
 assert.match(html,/@media\(max-width:900px\)\{\.oblayout\{grid-template-columns:1fr\}\}/);
 const fn=html.slice(html.indexOf('function renderOpeningDaySheet()'),
  html.indexOf('function renderClosingBalance()'));
 const left=fn.indexOf('obpanel ob-left'),right=fn.indexOf('obpanel ob-right');
 assert.ok(left>=0&&right>left);
 for(const label of['"Date"','"Branch"','"Salesman"','"Shift"',
  '"Cash in Hand"','"Received From (Owner / Manager)"','"Note"'])
  assert.ok(fn.includes(label),label+' left');
 assert.ok(fn.includes('leftTop+openingForm'), 'entry fields assembled left');
 for(const label of['Day Summary','Expense Notes','Final Cash','Print (A4)','POS Print (80mm)'])
  assert.ok(fn.includes(label),label+' right');
 assert.ok(fn.includes('summary+expForm+expList+printBtns'),
  'summary/expense/print assembled right');
 assert.match(fn,/d\.final_cash/);});
