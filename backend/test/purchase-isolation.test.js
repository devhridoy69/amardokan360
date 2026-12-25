'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const dash=fs.readFileSync(path.join(root,'backend/src/routes/dashboard.js'),'utf8');
const boot=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');

test('purchase header: no user-add / Default Account controls',()=>{
 assert.strictEqual(html,appHtml);
 // controls render only on POS sale, never on Product Purchase
 assert.ok(html.includes('(sale?\'<button type="button" class="iconbtn" title="Default Customer"'));
 assert.ok(html.includes('Default Account</button>\':"")'));
});

test('purchase isolation: income/profit/expense/cash-flow exclude purchase',()=>{
 // dashboard profit = invoice profit - damage only; expense = expenses only
 assert.ok(html.includes('var profit=r2(set.reduce(function(a,r){return a+invoiceProfit(r)}'));
 assert.ok(html.includes('var expense=sum(expSet,"amount")'));
 // purchase amount only in PURCHASE card (+ Product Purchase Report)
 assert.ok(html.includes('[pre+" PURCHASE","৳ "+money(totalPurchase)'));
 assert.ok(html.includes('Product Purchase Report'));
 // supplier-payment card + cash flow exclude Purchase Payment events
 assert.ok(html.includes('r.type.indexOf("Supplier Payment")===0}).reduce(function(a,r){return a+r.debit}'));
 assert.ok(html.includes('var cashFlow=r2(_cash.events.filter(function(r){return r.type.indexOf("Purchase Payment")!==0'));
 assert.ok(html.includes('[pre+" CASH FLOW","৳ "+money(cashFlow)'));
 assert.ok(!html.includes('[pre+" CASH FLOW","৳ "+money(_cash.net)'));
 // backend cash_flow excludes purchase ledger types; balance keeps full ledger
 for(const src of [dash,boot]){
  assert.ok(src.includes("type NOT IN ('purchase','purchase_delete','purchase_return','supplier_payment','supplier_payment_delete','supplier_refund')"));
  assert.ok(src.includes('flow_net'));
 }
 assert.ok(dash.includes('cash_flow:Number(cash.flow_net),balance:Number(cash.net)'));
 assert.ok(boot.includes('cash_flow:Number(dCash.flow_net),balance:Number(dCash.net)'));
 // stock + supplier due + account ledger still sync on purchase
 assert.ok(accounts.includes("type:'purchase',amount:-taka(paymentC)"));
 assert.ok(html.includes('adjustBranchStock(p,_rem,d.shopId)'));assert.ok(html.includes('adjustWarehouseStock(p,_rem,d.warehouseId,d.shopId)'));
});
