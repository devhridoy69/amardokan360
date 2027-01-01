'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const modules=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
const perms=require('../src/permissions');

test('Day Open Cash Entry permission: tick only, no preset, no Super Admin force',()=>{
 assert.strictEqual(perms.PAGES.accounts.dayopencash,'v');
 assert.ok(!('dayopencash'in perms.preset('view')));
 assert.ok(!('dayopencash'in perms.preset('manager')));
 assert.ok(!('dayopencash'in perms.preset('staff')));
 const ticked={role:'staff',permissions:{dayopencash:['view']}};
 const unticked={role:'staff',permissions:{}};
 const adminTicked={role:'admin',permissions:{dayopencash:['view']}};
 const boss={role:'superadmin',permissions:perms.preset('all')};
 assert.strictEqual(perms.canDayOpenCash(ticked),true);
 assert.strictEqual(perms.canDayOpenCash(adminTicked),true);
 assert.strictEqual(perms.canDayOpenCash(unticked),false);
 assert.strictEqual(perms.canDayOpenCash(boss),false);
 assert.deepStrictEqual(
  perms.sanitizePerms({dayopencash:['view','delete']},'staff'),
  {dayopencash:['view']});
 assert.match(html,/\["dayopencash","Day Open Cash Entry","v"\]/);
 assert.match(html,/dayopencash:1\}/);
 assert.match(html,/openingbalance:\["dayopencash"\]/);});

test('backend status/save strict: explicit tick, server date, 0 allowed, counter row',()=>{
 assert.match(modules,/app\.get\('\/day-open-cash\/status',\{preHandler:requireDayOpen\}/);
 assert.match(modules,/app\.post\('\/day-open-cash',\{preHandler:requireDayOpen\}/);
 assert.match(modules,/if\(!canDayOpenCash\(req\.user\)\)return reply\.code\(403\)/);
 const post=modules.slice(modules.indexOf("app.post('/day-open-cash'"),
  modules.indexOf("app.get('/opening-day-sheet',"));
 assert.match(post,/b\.amount===''.*amountC<0/);
 assert.match(post,/Enter your opening cash \(0 is allowed\)/);
 assert.match(post,/today\(\)/);
 assert.ok(!/b\.date|b\.entry_date/.test(post));
 assert.match(post,/INSERT INTO opening_balances/);
 assert.match(post,/applied,\s*\n?\s*salesman_user_id/);
 assert.match(post,/req\.user\.id,shiftName/);
 assert.match(post,/already:true/);
 assert.ok(!/cash_ledger/.test(post));});

test('frontend popup blocks until saved, refresh re-checks, unticked none',()=>{
 assert.strictEqual(html,appHtml);
 assert.match(html,/hasTick\("dayopencash","view",u\)/);
 assert.match(html,/u\.role!=="Super Admin"/);
 assert.match(html,/Enter Your Opening Cash/);
 assert.match(html,/0 is allowed/);
 assert.match(html,/\/api\/day-open-cash\/status\?branch_id=/);
 assert.match(html,/AD360\.api\("\/api\/day-open-cash",\{method:"POST"/);
 assert.match(html,/querySelector\("#modalBox \.x"\);if\(x\)x\.remove\(\)/);
 assert.match(html,/setTimeout\(dayOpenCashCheck,0\)/);
 assert.ok(!/dayOpenShow[\s\S]{0,600}closeModal\(\)/.test(html));});
