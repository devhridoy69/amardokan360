'use strict';
/* Transfer dispatch/cancel allocation + short/damage + challan
   before/after; supplier opening preserve; inactive/negative purchase
   blocks; barcode history reprint/branch scope; custom barcode POS. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('transfer snapshots, short record, rack restore on cancel', () => {
  const mod = read('backend/src/routes/modules.js');
  const loc = read('backend/src/stock-location.js');
  const mig = read('database/migrations/2026-12-25-transfer-challan-short.sql');
  assert.match(mig, /short_qty/);
  assert.match(mig, /source_before/);
  assert.match(mig, /rack_restore/);
  assert.match(loc, /restoreRackAssignments/);
  assert.match(loc, /cuts\.push/);
  assert.match(mod, /rack_restore=\?/);
  assert.match(mod, /restoreRackAssignments\(conn,cuts\)/);
  assert.match(mod, /short_qty=\?,dest_before=\?,dest_after=\?/);
  assert.match(mod, /Discrepancy note is required for short\/damage/);
});

test('challan before/after is status/snapshot aware with short/damage', () => {
  const html = read('index.html');
  assert.match(html, /function stPrintData\(t\)/);
  assert.match(html, /i\.sourceBefore!=null/);
  assert.match(html, /st==="in_transit"\|\|st==="received"/);
  assert.match(html, /<th>Sent Qty<\/th><th>Received<\/th><th>Damage<\/th><th>Short<\/th>/);
  assert.strictEqual(html, read('frontend/public/app.html'));
});

test('supplier opening due cannot be wiped by plain edit', () => {
  const api = read('frontend/public/api-client.js');
  assert.match(api, /opening_due: \(!\/\^\\d\+\$\/\.test\(String\(r\.id/);
  assert.match(api, /r\._dueAdjustmentCause\)\s*\n?\s*\? num\(r\.opening\) : undefined/);
});

test('purchase blocks inactive supplier/product and negative money', () => {
  const acc = read('backend/src/routes/accounts.js');
  assert.match(acc, /Selected supplier is inactive/);
  assert.match(acc, /Product is inactive:/);
  assert.match(acc, /function purchaseMoneyC/);
  assert.match(acc, /cannot be negative — enter 0 or a positive amount/);
  assert.doesNotMatch(acc, /discountC=Math\.min\(cents\(b\.discount/);
  assert.match(acc, /Discount cannot be more than the purchase total/);
});

test('barcode history branch-scoped, reprint labels rebuilt', () => {
  const prod = read('backend/src/routes/products.js');
  const boot = read('backend/src/routes/bootstrap.js');
  const api = read('frontend/public/api-client.js');
  const html = read('index.html');
  const mig = read('database/migrations/2026-12-25-barcode-history-custom-pos.sql');
  assert.match(mig, /barcode_history[\s\S]*branch_id/);
  assert.match(prod, /branchScope\(req,'bh\.branch_id'\)/);
  assert.match(prod, /original_price/);
  assert.match(boot, /sc\('bh\.branch_id'\)/);
  assert.match(api, /labels: Array\.from\(\{ length: qty \}/);
  assert.doesNotMatch(api, /labels: \[\] \}; \}\);/);
  assert.match(html, /var labels=h\.labels&&h\.labels\.length\?h\.labels:null/);
});

test('custom barcode scans into POS as server-priced no-stock line', () => {
  const html = read('index.html');
  const api = read('frontend/public/api-client.js');
  const sales = read('backend/src/routes/sales.js');
  assert.match(html, /function findCustomBarcode/);
  assert.match(html, /customBarcodeId:cb\.id/);
  assert.match(api, /custom_barcode_id: Number\(i\.customBarcodeId\)/);
  assert.match(sales, /custom_barcode_products WHERE id=\?/);
  assert.match(sales, /belongs to another branch — it cannot be sold/);
  assert.match(sales, /if\(!l\.product_id\)continue; \/\/ custom barcode: no stock/);
  assert.match(read('backend/src/routes/bootstrap.js'),
    /custom_barcodes',view\('barcodecustom'\)\|\|view\('newinvoice'\)/);
});
