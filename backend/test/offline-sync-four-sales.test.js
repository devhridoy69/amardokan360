'use strict';
/* Critical regression (2026-12-27 user test): 4 identical offline
   sales, PC restart, internet back -> "synced" message but no
   invoice / sales amount / qty / cash change.
   Root cause: api() attempt signature excluded idempotency_key and
   a 1.5s success tombstone returned the first identical sale's
   result for the next queued sales without calling the server;
   syncQueue then removed every queue row as synced. Also, any 2xx
   (even empty) removed the queue row.
   This runs the real api-client.js in a vm: queue persisted in
   localStorage fallback across a fresh context (= PC restart),
   then reconnect syncs against a mock server. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 9000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return; await sleep(25); }
  throw new Error('timeout waiting for ' + label);
}
const resp = (status, data) => ({ ok: status < 300, status,
  json: async () => data });
const fakeEl = () => ({ style: {}, innerHTML: '', textContent: '',
  children: [], lastChild: { textContent: '' },
  appendChild() {}, addEventListener() {}, querySelectorAll: () => [],
  setAttribute() {}, focus() {} });
function storeFrom(map) { return {
  getItem: k => (map.has(k) ? map.get(k) : null),
  setItem: (k, v) => map.set(k, String(v)),
  removeItem: k => map.delete(k) }; }

function saleEntry(n) {
  const key = 'ad360-offline-test-' + n;
  // Byte-identical sale body every time except the idempotency key:
  // same product, qty, payment, customer, branch, date.
  const body = { branch_id: 1, customer_id: null, walking_customer: true,
    customer_name: 'Walk-in Customer', account_id: 1, status: 'completed',
    sale_date: '2026-12-27', discount_value: 0, discount_unit: 'tk',
    transport_value: 0, transport_unit: 'tk', vat: 0, payment: 20,
    receive: 20, items: [{ product_id: 1, qty: 1, discount: 0,
      buy_price: 9.5, sell_price: 20 }],
    idempotency_key: key, client_uuid: key };
  return { id: key, kind: 'sale', label: 'Sale', method: 'POST',
    path: '/api/sales', body, amount: 20, party: 'Walk-in Customer',
    branchId: '1', branchName: 'Main Branch', username: 'admin',
    userName: 'Admin', createdAt: '2026-12-27 22:0' + n,
    status: 'pending', attempts: 0, reason: '',
    local: { store: 'invoices', record: { id: 'local-' + n,
      no: 'TMP-' + n, shopId: '1', date: '2026-12-27',
      customer: 'Walk-in Customer', totalBill: 20, payment: 20, due: 0,
      items: [{ productId: '1', name: 'Water', qty: 1, price: 20 }] } } };
}

function bootContext({ lsMap, fetchMock, toasts }) {
  const S = { shops: [{ id: '1', name: 'Main Branch' }],
    users: [{ id: 'admin', userId: 'admin', name: 'Admin',
      role: 'Admin', shopIds: ['all'], permissions: {} }],
    products: [], customers: [], suppliers: [], accounts: [],
    collections: [], expenses: [], supplierPayments: [], transfers: [],
    prodGroups: [], units: [], groups: [], supplierGroups: [],
    incomeCats: [], expenseCats: [], expenseSubCats: [], damages: [],
    invoices: [], purchases: [], business: {}, activeShopId: '1',
    currentUserId: 'admin' };
  const sandbox = {
    console,
    setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref(); return t; },
    clearTimeout,
    setInterval: (fn, ms, ...a) => { const t = setInterval(fn, ms, ...a); t.unref(); return t; },
    clearInterval,
    AbortController, fetch: fetchMock, S, App: {},
    localStorage: storeFrom(lsMap), sessionStorage: storeFrom(new Map()),
    location: { protocol: 'https:', hostname: 'localhost',
      hash: '#/syncfailed' },
    document: { cookie: 'ad360_csrf=testcsrf', hidden: false,
      body: fakeEl(), createElement: fakeEl,
      getElementById: () => fakeEl(), querySelector: () => null,
      querySelectorAll: () => [], addEventListener() {} },
    toast(m) { toasts.push(String(m)); },
    render() {}, closeModal() {}, markLoggedOut() {},
    addEventListener() {}, confirmModal(msg, cb) { cb(); },
    can: () => true,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname,
    '../../frontend/public/api-client.js'), 'utf8'), sandbox);
  return { sandbox, S };
}

test('4 identical offline sales survive restart and each creates a server invoice', async () => {
  const lsMap = new Map();
  lsMap.set('ad360-sync-queue-v1',
    JSON.stringify([1, 2, 3, 4].map(saleEntry)));

  // PC restart while still offline: fresh JS context, queue intact.
  const offlineToasts = [];
  const first = bootContext({ lsMap, toasts: offlineToasts,
    fetchMock: async () => { throw new Error('network down'); } });
  await waitFor(() => first.sandbox.AD360 &&
    first.sandbox.AD360.syncFailed.count() === 4, 'queue after restart');
  assert.equal(first.sandbox.AD360.syncFailed.count(), 4);

  // Internet back: fresh context (= reopened browser), mock server
  // creates one invoice per POST, dedupes only on same key.
  const posts = [], serverInvoices = [], seenKeys = new Map();
  let stock = 200, cash = 0;
  const fetchMock = async (url, opts) => {
    const p = String(url).split('?')[0];
    if (p.endsWith('/api/health')) return resp(200, { ok: true, db: true });
    if (p.endsWith('/api/auth/refresh'))
      return resp(200, { token: 't', csrf: 'testcsrf',
        session_expires_in: 3600 });
    if (p.endsWith('/api/sales') && opts && opts.method === 'POST') {
      const body = JSON.parse(opts.body); posts.push(body);
      if (seenKeys.has(body.idempotency_key))
        return resp(201, { invoice: seenKeys.get(body.idempotency_key),
          idempotent_replay: true });
      const id = 2000 + serverInvoices.length + 1;
      const inv = { id, invoice_no: 'INV-' + (1000 + id), branch_id: 1,
        customer_name: 'Walk-in Customer', sale_date: body.sale_date,
        subtotal: 20, total_bill: 20, payment: 20, due: 0,
        status: 'completed', account_id: 1, account_name: 'Cash',
        items: [{ product_id: 1, product_name: 'Water', qty: 1,
          rate: 20, price: 20, buy_price: 9.5, discount: 0 }] };
      seenKeys.set(body.idempotency_key, inv);
      serverInvoices.push(inv); stock -= 1; cash += 20;
      return resp(201, { invoice: inv });
    }
    if (p.endsWith('/api/bootstrap')) return resp(200, {
      user: { username: 'admin', role: 'admin', branches: [{ id: 1 }] },
      current_branch_id: 1,
      branches: [{ id: 1, name: 'Main Branch', status: 'active' }],
      users: [{ id: 1, username: 'admin', full_name: 'Admin',
        role: 'admin', status: 'active', branch_ids: [1],
        permissions: {} }],
      accounts: [{ id: 1, name: 'Cash', branch_id: 1, balance: cash,
        opening_balance: 0 }],
      products: [{ id: 1, name: 'Water', barcode: '1213',
        group_name: 'General', unit: 'Pcs', buy_price: 9.5,
        sell_price: 20, alert_qty: 0,
        stock: [{ branch_id: 1, qty: stock, discount: 0 }] }],
      invoices: serverInvoices.map(i => ({ ...i })),
      settings: {}, dashboard: null });
    return resp(404, { error: { message: 'not found ' + p } });
  };
  const toasts = [];
  const second = bootContext({ lsMap, fetchMock, toasts });
  await waitFor(() => posts.length === 4 &&
    second.sandbox.AD360.syncFailed.count() === 0 &&
    second.S.invoices.length === 4, '4 sales synced + bootstrap');
  assert.equal(posts.length, 4, 'every queued sale reached the server');
  assert.equal(new Set(posts.map(b => b.idempotency_key)).size, 4,
    'distinct keys, no merged identical sales');
  assert.equal(serverInvoices.length, 4);
  assert.equal(second.S.invoices.length, 4,
    'Invoice List shows all 4 synced invoices');
  assert.equal(second.S.invoices.reduce((a, i) => a + i.totalBill, 0), 80);
  assert.equal(second.S.invoices.reduce((a, i) => a + i.payment, 0), 80);
  assert.equal(stock, 196, 'stock minused 4');
  assert.equal(cash, 80, 'cash plus 80');
  assert.ok(toasts.some(m => /Offline saves synced/.test(m)));
  assert.equal(JSON.parse(lsMap.get('ad360-sync-queue-v1') || '[]').length, 0,
    'durable queue empty only after server confirmation');
});

test('empty 2xx response is NOT synced: row stays failed with cause', async () => {
  const lsMap = new Map();
  lsMap.set('ad360-sync-queue-v1', JSON.stringify([saleEntry(1)]));
  let posts = 0;
  const fetchMock = async (url, opts) => {
    const p = String(url).split('?')[0];
    if (p.endsWith('/api/health')) return resp(200, { ok: true, db: true });
    if (p.endsWith('/api/auth/refresh'))
      return resp(200, { token: 't', csrf: 'testcsrf',
        session_expires_in: 3600 });
    if (p.endsWith('/api/sales')) { posts++; return resp(200, {}); }
    if (p.endsWith('/api/bootstrap')) return resp(200, {
      user: { username: 'admin', role: 'admin', branches: [{ id: 1 }] },
      current_branch_id: 1,
      branches: [{ id: 1, name: 'Main Branch', status: 'active' }],
      users: [{ id: 1, username: 'admin', full_name: 'Admin',
        role: 'admin', status: 'active', branch_ids: [1],
        permissions: {} }],
      invoices: [], settings: {}, dashboard: null });
    return resp(404, { error: { message: 'not found ' + p } });
  };
  const toasts = [];
  const { sandbox } = bootContext({ lsMap, fetchMock, toasts });
  await waitFor(() => posts === 1 &&
    sandbox.AD360.syncFailed.list().length === 1 &&
    sandbox.AD360.syncFailed.list()[0].status === 'failed',
    'unconfirmed sale stays failed');
  const row = sandbox.AD360.syncFailed.list()[0];
  assert.match(row.reason, /did not confirm this sale|empty response/);
  assert.ok(!toasts.some(m => m === 'Offline saves synced'),
    'no fake synced toast');
  assert.equal(JSON.parse(lsMap.get('ad360-sync-queue-v1')).length, 1,
    'durable queue keeps the unconfirmed sale');
});
