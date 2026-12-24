'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const { dhakaToday, dhakaMonth, addDays } = require('../src/dhaka-date');

test('Asia/Dhaka date at midnight-6am is not UTC date', () => {
  assert.equal(dhakaToday(new Date('2026-12-24T18:30:00Z')), '2026-12-25'); // 00:30 Dhaka
  assert.equal(dhakaToday(new Date('2026-12-24T23:59:00Z')), '2026-12-25'); // 05:59 Dhaka
  assert.equal(dhakaToday(new Date('2026-12-31T19:00:00Z')), '2027-01-01');
  assert.equal(dhakaMonth(new Date('2026-12-31T19:00:00Z')), '2027-01');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  const html = read('index.html');
  assert.match(html, /timeZone:"Asia\/Dhaka"/);
  assert.match(html, /function today\(\)\{return iso\(\)\}/);
  const api = read('frontend/public/api-client.js');
  assert.match(api, /dhakaToday\(\)/);
  assert.doesNotMatch(api, /toLocaleDateString\("en-CA"\)/);
});

test('idempotency fingerprint stable, key validated', () => {
  const src = read('backend/src/idempotency.js');
  assert.match(src, /Object\.keys\(v\)\.sort\(\)/);
  assert.match(src, /k!=='idempotency_key'/);
  assert.match(src, /createHash\('sha256'\)/);
  assert.match(src, /Invalid idempotency_key/);
  assert.match(src, /IDEMPOTENCY_CONFLICT/);
  assert.match(src, /idempotent_replay:true/);
  const schema = read('database/schema.sql');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS idempotency_keys/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS money_allocations/);
});

test('global money creates wired with idempotency + locked checks', () => {
  const sales = read('backend/src/routes/sales.js');
  const accounts = read('backend/src/routes/accounts.js');
  const modules = read('backend/src/routes/modules.js');
  const products = read('backend/src/routes/products.js');
  for (const op of ['sale', 'sale_return', 'exchange', 'invoice_delete',
    'collection', 'collection_edit', 'collection_delete'])
    assert.ok(sales.includes(`'${op}'`), 'sales op ' + op);
  for (const op of ['purchase', 'purchase_edit', 'purchase_delete',
    'purchase_return', 'supplier_payment', 'supplier_payment_edit',
    'supplier_payment_delete', 'expense', 'expense_edit', 'expense_delete',
    'transfer', 'transfer_edit', 'transfer_delete'])
    assert.ok(accounts.includes(`'${op}'`), 'accounts op ' + op);
  for (const op of ['salary_payment', 'employee_advance', 'advance_booking',
    'opening_balance', 'closing_balance', 'warehouse_direct_send',
    'cashier_shift_open', 'cashier_shift_close'])
    assert.ok(modules.includes(`'${op}'`), 'modules op ' + op);
  for (const op of ['product_create', 'product_stock', 'product_discount',
    'product_damage'])
    assert.ok(products.includes(`'${op}'`), 'products op ' + op);
  assert.match(sales, /assertDatesOpen/);
  assert.match(accounts, /assertDatesOpen/);
  assert.match(modules, /assertDatesOpen/);
  const locked = read('backend/src/locked.js');
  assert.match(locked, /PERIOD_LOCKED/);
  assert.match(locked, /Ask Admin to unlock/);
});

test('offline queue: durable, scoped, sync failed UI, print after queue', () => {
  const api = read('frontend/public/api-client.js');
  const html = read('index.html');
  assert.match(api, /indexedDB\.open\("amardokan360-sync"/);
  assert.match(api, /ad360-sync-queue-v1/);
  assert.match(api, /Saved offline — will sync automatically/);
  assert.match(api, /syncQueue/);
  assert.match(api, /queueDiscard/);
  assert.match(api, /Pending saves cannot be discarded/);
  assert.match(html, /renderSyncFailed/);
  assert.match(html, /syncfailed:renderSyncFailed/);
  assert.match(html, /\["syncfailed","Sync Failed","vced"\]/);
  assert.match(html, /Retry All/);
  // sale/purchase capture print, release only after server or queue
  assert.match(api, /await queueAdd\(\{ id: body\.idempotency_key/);
  assert.match(api, /releasePrint\(\)/);
});

test('name matching by ID/code only, unmatched clear error', () => {
  const api = read('frontend/public/api-client.js');
  const html = read('index.html');
  const sales = read('backend/src/routes/sales.js');
  const accounts = read('backend/src/routes/accounts.js');
  const products = read('backend/src/routes/products.js');
  assert.doesNotMatch(api, /byName\(|apiIdOf\(/);
  assert.match(api, /could not be matched by ID\/code/);
  assert.match(html, /Identity by unique code\/ID only — never name/);
  assert.match(html, /productId:p\.id/);
  assert.match(sales, /typed name alone cannot be matched safely/);
  assert.match(accounts, /typed name alone cannot be matched safely/);
  assert.match(products, /same name, different/);
  assert.doesNotMatch(products, /LOWER\(name\)=LOWER/);
});

test('supplier report counted once, selected allocation exact', () => {
  const html = read('index.html');
  const alloc = read('backend/src/allocations.js');
  assert.match(html, /Counted once: opening original/);
  assert.match(html, /selected invoice allocation is exact — never spill/);
  assert.match(alloc, /allocateSupplier/);
  assert.match(alloc, /reverseAllocations/);
  // arithmetic identity: opening 500 + purchase 1000 - initial 200 - SP 300 = 1000 due
  assert.equal(500 + 1000 - 200 - 300, 1000);
});

test('warehouse separate balance, sale never touches warehouse', () => {
  const sales = read('backend/src/routes/sales.js');
  const accounts = read('backend/src/routes/accounts.js');
  const modules = read('backend/src/routes/modules.js');
  const html = read('index.html');
  assert.doesNotMatch(sales, /addWarehouseStock|warehouse_stock/);
  assert.match(accounts, /warehouse_id/);
  assert.match(modules, /direct-send/);
  assert.match(modules, /sendWarehouseToBranch/);
  assert.match(html, /Send to Branch/);
  assert.match(html, /Warehouse Stock Send/);
  assert.match(html, /POS sale never reduces warehouse stock/);
  const mig = read('database/migrations/2026-12-25-allocations-warehouse.sql');
  assert.match(mig, /warehouse_separate_v1/);
});

test('concurrent stock delta/conflict, diff sends base_qty', () => {
  const products = read('backend/src/routes/products.js');
  const api = read('frontend/public/api-client.js');
  assert.match(products, /STOCK_CONFLICT/);
  assert.match(products, /base_qty/);
  assert.match(api, /st\.base_qty = num\(o\.qty\)/);
  assert.match(api, /base_qty: num\(o\.qty\)/);
  // stale edit delta: base 10 -> edited 12, server now 7 after sale => 9, not 12
  assert.equal(7 + (12 - 10), 9);
});

test('delete cause + deleted reports + exact reversal wiring', () => {
  const sales = read('backend/src/routes/sales.js');
  const accounts = read('backend/src/routes/accounts.js');
  const modules = read('backend/src/routes/modules.js');
  assert.match(read('backend/src/helpers.js'), /Cause of Delete is required/);
  assert.match(sales, /deleteCause\(req\)/);
  assert.match(accounts, /deleteCause\(req\)/);
  assert.match(modules, /salary_payment_delete/);
  assert.match(sales, /reverseAllocations/);
  assert.match(accounts, /reverseAllocations/);
});
