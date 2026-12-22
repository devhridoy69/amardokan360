'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');
test('product purchase form spec + discount floor + history/print',()=>{
 assert.strictEqual(html,appHtml);
 for(const label of ['Challan Number','Invoice Number','Search supplier',
  'App.addSupplierModal()','>Barcode</label>','>Product Search</label>',
  '"Qty","Buy Price","Sell Price","Total Buy Price","Total Sell Price","Discount","Note"',
  'aria-label="Remove item"','Payment Method','Expense Category','Payment Amount',
  'Product Purchase + A4 Print','Product Purchase + POS Print',
  '"Challan No"','Total Buy: ','Total Sell: '])
  assert.ok(html.includes(label),label);
 assert.ok(html.includes('Discount cannot take Sell Price below Purchase Price'));
 assert.ok(accounts.includes('Discount cannot take Sell Price below Purchase Price'));
 assert.ok(accounts.includes('discount=VALUES(discount)'));
 assert.ok(api.includes('note: i.note || i.desc || undefined'));
 assert.ok(fs.existsSync(path.join(root,
  'database/migrations/2026-12-23-product-purchase.sql')));
});
