'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const html=read('index.html'),appHtml=read('frontend/public/app.html');
const modules=read('backend/src/routes/modules.js');
const sales=read('backend/src/routes/sales.js');
const products=read('backend/src/routes/products.js');
const boot=read('backend/src/routes/bootstrap.js');
const api=read('frontend/public/api-client.js');
const reserve=read('backend/src/reserve.js');
const mig=read('database/migrations/2026-12-25-advance-reserve.sql');

test('advance reserve: booked qty unavailable to sale/transfer/damage',()=>{
 assert.strictEqual(html,appHtml);
 assert.ok(reserve.includes("ab.status='booked'"));
 assert.ok(reserve.includes('ab.reserve_stock=1'));
 // create always reserves, stock-out booking still allowed
 assert.ok(modules.includes('1,req.user.id],conn); // always reserve'));
 const create=modules.slice(modules.indexOf("app.post('/advance-bookings'"),
  modules.indexOf("app.post('/advance-bookings/:id/convert'"));
 assert.ok(!/OUT_OF_STOCK|Not enough stock/.test(create));
 // POS/draft/exchange share buildLines; transfer + damage subtract too
 assert.ok(sales.includes('const reserved=await reservedQty(conn,branchId,it.product_id)'));
 assert.ok(sales.includes('physical-reserved<it.qty'));
 assert.ok(modules.includes('-await reservedQty(conn,t.from_branch_id,it.product_id)'));
 assert.ok(products.includes('await reservedQty(conn,branchId,pid)<qty'));
 // convert excludes own reserve, cancel releases by status
 assert.ok(modules.includes('reservedQty(conn,bk.branch_id,it.product_id,bid)'));
 assert.ok(mig.includes("SET reserve_stock=1 WHERE status='booked'"));
 // frontend availability (server reserved + local bookings)
 assert.ok(boot.includes('reserved_qty'));
 assert.ok(api.includes('reserved: num(s.reserved_qty)'));
 assert.ok(html.includes('function branchAvailableQty(p,shopId)'));
 assert.ok(html.includes('stock=entry?Math.max(0,branchAvailableQty(p,shopId)):0'));
});

test('advance overpayment blocked with popup, never silent cap',()=>{
 assert.ok(modules.includes('Advance payment is too much: entered'));
 assert.ok(modules.includes('Payment is too much: advance'));
 assert.ok(!modules.includes('const paymentC=Math.min(totalC,advanceC+extraInC)'));
 assert.ok(html.includes('posValidationPopup("Advance Payment Is Too Much"'));
 assert.ok(html.includes('posValidationPopup("Payment Is Too Much"'));
 assert.ok(html.includes('"Maximum Extra"'));
 assert.ok(!html.includes('var payment=Math.min(b.total,b.advance+extra)'));
 assert.ok(html.includes('Payment Is Too Much'));
});

test('deleted product convert graceful, delete guard while booked',()=>{
 assert.ok(modules.includes("if(!row||row.status!=='active')throw bad("));
 assert.ok(modules.includes('was deleted, so this booking cannot be converted'));
 assert.ok(modules.includes('The booking is still open'));
 assert.ok(products.includes('open advance booking'));
 assert.ok(html.includes('posValidationPopup("Product Deleted"'));
});
