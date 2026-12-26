'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const modules=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
const dash=fs.readFileSync(path.join(root,'backend/src/routes/dashboard.js'),'utf8');
const boot=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const perms=require('../src/permissions');

test('advance booking: scan, stock-out allowed, rate amount follows qty',()=>{
 assert.strictEqual(html,appHtml);
 assert.ok(html.includes('id="bk-scan"'));
 assert.ok(html.includes('App.bkScan=function()'));
 assert.ok(html.includes('stock out, booking allowed'));
 assert.ok(html.includes('oninput="App.bkProductChange(1)"'));
 assert.ok(html.includes('rateEl.value=Math.max(0,rate-disc)*qty'));
 assert.ok(html.includes('modField("Delivery Date"'));
 assert.ok(html.includes('>Create Booking</button>'));
 // backend create has no stock check (only convert checks stock)
 const create=modules.slice(modules.indexOf("app.post('/advance-bookings'"),
  modules.indexOf("app.post('/advance-bookings/:id/convert'"));
 assert.ok(!/OUT_OF_STOCK|Not enough stock/.test(create));
 assert.ok(create.includes('Discount for ${row.name} cannot take price below Purchase Price'));
});

test('advance isolation: no ledger until convert, dashboard card only',()=>{
 assert.ok(!modules.includes("type:'advance_booking',\n     amount:"));
 assert.ok(!modules.includes("type:'advance_refund'"));
 assert.ok(modules.includes('amount:taka(paymentC),refType:\'invoice\''));
 for(const src of [dash,boot])
  assert.ok(src.includes("type NOT IN ('advance_booking','advance_refund')"));
 assert.ok(dash.includes("advance_payment:dc('advance')?Number(advancePay.total):0"));
 assert.ok(html.includes('[pre+" ADVANCE PAYMENT","৳ "+money(advancePayment),"c-teal","preorderpayment"'));
 assert.ok(!html.includes('category:"Advance Booking",\n  account:modAcctName(acct),amount:advance'));
 assert.ok(!html.includes('category:"Advance Refund"'));
});

test('pre order payment list, search, print creator username',()=>{
 assert.ok(html.includes('["Pre Order Payment","preorderpayment"]'));
 assert.ok(html.includes('function renderPreOrderPayment()'));
 assert.ok(html.includes('id="bk-search"')&&html.includes('id="po-search"'));
 assert.ok(html.includes('App.bkSearch=function'));
 assert.ok(html.includes('function bkPrintHtml(b,pos)'));
 assert.ok(html.includes("Created By: <b>'+esc(bkCreator(b))"));
 assert.ok(html.includes('POS Print</button>'));
 assert.ok(boot.includes('u.username created_by_username,i.invoice_no FROM advance_bookings'));
 assert.ok(api.includes('createdByUsername: x.created_by_username'));
 assert.deepStrictEqual(perms.preset('staff').preorderpayment,['view','print']);
});
