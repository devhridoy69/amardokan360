'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const products=fs.readFileSync(path.join(root,'backend/src/routes/products.js'),'utf8');
const {openingAllocation}=require('../src/opening-purchase');

test('opening allocation: supplier due, no-supplier no fake due/cash, zero no invoice',()=>{
 // 10 pcs Main + 5 pcs Konabar @ buy 100 = 1500, pay 600, supplier
 const a=openingAllocation([{branch_id:1,qty:10},{branch_id:2,qty:5},{branch_id:3,qty:0}],100,true,600);
 assert.strictEqual(a.rows.length,2);
 assert.strictEqual(a.total,1500);assert.strictEqual(a.cash,600);
 assert.strictEqual(a.rows[0].payment,600);assert.strictEqual(a.rows[0].due,400);
 assert.strictEqual(a.rows[1].payment,0);assert.strictEqual(a.rows[1].due,500);
 // no supplier, no payment: due 0, cash 0 (no fake cash/due)
 const b=openingAllocation([{branch_id:1,qty:10}],100,false,0);
 assert.strictEqual(b.rows[0].due,0);assert.strictEqual(b.rows[0].cash,0);
 assert.strictEqual(b.rows[0].payment,1000);
 // no supplier, partial cash entered: only entered cash moves
 const c=openingAllocation([{branch_id:1,qty:10}],100,false,250);
 assert.strictEqual(c.rows[0].cash,250);assert.strictEqual(c.rows[0].due,0);
 // opening 0 -> no purchase rows
 assert.strictEqual(openingAllocation([{branch_id:1,qty:0}],100,true,0).rows.length,0);
 assert.throws(()=>openingAllocation([{branch_id:1,qty:1}],100,true,101),
  /cannot exceed/);
});

test('backend creates labelled Opening Purchase connected to purchase history',()=>{
 for(const x of ["'Opening Purchase','Opening Purchase'",
  "'Opening Stock — New Product'","supplier?supplier.company_name:'Opening Stock'",
  'INSERT INTO purchase_items','createOpeningPurchases',
  'opening_purchases:openingPurchases','label:\'Opening Purchase\''])
  assert.ok(products.includes(x),x);
 // opening qty must not also write stock_updates (Manual double count)
 assert.ok(!products.includes(
  "if(Number(s.qty||0))await q(`INSERT INTO stock_updates"));
});

test('new product form optional opening/buy/sale/payment + badge everywhere',()=>{
 assert.strictEqual(html,appHtml);
 for(const x of ['Opening Stock (Optional)','Buy Price (Optional)',
  'Sale Price (Optional)','Opening Payment (Optional)',
  'Payment Account (Optional)','isOpeningPurchase','openingPurchaseBadge',
  'OPENING PURCHASE','>Opening Purchase</b>',
  'S.purchases.unshift','group:"Opening Purchase"'])
  assert.ok(html.includes(x),x);
 assert.ok(!html.includes('vals.qty=0;vals.buy=0;vals.sell=0'));
 for(const x of ['opening_supplier_id','opening_payment','opening_account_id'])
  assert.ok(api.includes(x),x);
});

test('product purchase branch only: no Receive into/warehouse UI',()=>{
 const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');
 assert.ok(!html.includes('Receive into:'));
 assert.ok(!html.includes('inv-warehouse'));
 assert.ok(html.includes('Purchase Branch'));
 assert.ok(html.includes('Stock goes to the selected branch only'));
 assert.ok(accounts.includes('const warehouse=null; // purchase stock goes to selected branch only'));
 assert.ok(api.includes('New purchase stock goes to the selected branch only'));
 // warehouse transfer module remains separate
 assert.ok(html.includes('Stock Transfer'));
});
