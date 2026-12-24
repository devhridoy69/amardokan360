'use strict';
/* Customer Due Pay regression: doCustPay must POST /api/collections
   (it was local-only: "pay korleo pay hocche na"), and a bootstrap
   collection must not be subtracted twice (server already allocated
   it to invoice payment/due) — that hid remaining due + Pay button
   after a partial payment. Runs real api-client.js in a vm. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 9000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return; await sleep(50); }
  throw new Error('timeout waiting for ' + label);
}

test('customer due pay: POST syncs, partial due stays, full Paid, new due returns', async () => {
  // Server truth: invoice 1000 due, collections allocate server-side.
  let inv = { id: 5, branch_id: 1, invoice_no: 'INV-5', customer_id: 7, customer_name: 'Karim',
    sale_date: '2026-12-23', subtotal: 1000, total_bill: 1000, payment: 0,
    due: 1000, status: 'completed', account_name: 'Cash', items: [] };
  let serverCollections = [], posts = [];
  const resp = (status, data) => ({ ok: status < 300, status,
    json: async () => data });
  const fetchMock = async (url, opts) => {
    const p = String(url).split('?')[0];
    if (p.endsWith('/api/health')) return resp(200, { ok: true, db: true });
    if (p.endsWith('/api/auth/refresh')) return resp(401, {});
    if (p.endsWith('/api/auth/login'))
      return resp(200, { token: 't', user: { username: 'admin', full_name: 'Admin' } });
    if (p.endsWith('/api/bootstrap')) return resp(200, {
      user: { username: 'admin', role: 'admin', branches: [{ id: 1 }] },
      current_branch_id: 1,
      branches: [{ id: 1, name: 'Branch 1', status: 'active' }],
      users: [{ id: 1, username: 'admin', full_name: 'Admin', role: 'admin',
        status: 'active', branch_ids: [1], permissions: {} }],
      customers: [{ id: 7, name: 'Karim', mobile: '01', group_name: 'General',
        opening_due: 0, previous_due: inv.due, points: 0 }],
      accounts: [{ id: 1, name: 'Cash', branch_id: 1, balance: 0, opening_balance: 0 }],
      invoices: [{ ...inv }],
      collections: serverCollections.map(c => ({ ...c })),
      settings: {}, dashboard: null });
    if (p.endsWith('/api/collections') && opts && opts.method === 'POST') {
      const body = JSON.parse(opts.body); posts.push(body);
      const prev = inv.due;
      inv = { ...inv, payment: inv.payment + body.amount, due: inv.due - body.amount };
      const row = { id: 20 + posts.length, customer_id: 7, branch_id: 1,
        account_id: 1, amount: body.amount, category: 'Due Collection',
        collection_date: body.date || '2026-12-23', note: body.note || 'Due payment',
        customer_name: 'Karim', account_name: 'Cash',
        previous_due: prev, remaining_due: inv.due };
      serverCollections.push(row);
      return resp(201, { id: row.id, amount: body.amount, current_due: inv.due });
    }
    return resp(404, { error: { message: 'not found ' + p } });
  };

  const fakeEl = () => ({ style: {}, innerHTML: '', textContent: '',
    children: [], lastChild: { textContent: '' },
    appendChild() {}, addEventListener() {}, querySelectorAll: () => [],
    setAttribute() {}, focus() {} });
  const store = () => { const m = new Map(); return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };

  const S = { shops: [], users: [], products: [], customers: [], suppliers: [],
    accounts: [], collections: [], expenses: [], supplierPayments: [],
    transfers: [], prodGroups: [], units: [], groups: [], supplierGroups: [],
    incomeCats: [], expenseCats: [], expenseSubCats: [], damages: [],
    invoices: [], business: {}, activeShopId: '1', currentUserId: 'admin' };
  let payAmount = 600;
  const App = {
    // Mirrors index.html doCustPay local effect: collection row +
    // allocateCollection raises invoice payment / lowers due.
    doCustPay(e, name, customerId) {
      const row = { id: 'col-' + Math.random(), shopId: '1', customer: 'Karim',
        customerId: String(customerId || 7), accountId: '1',
        date: '2026-12-23', category: 'Due Collection', account: 'Cash',
        amount: payAmount, desc: 'Due payment',
        _appliedParts: [{ invoiceId: 'INV-5', amount: payAmount }] };
      S.collections.unshift(row);
      const i = S.invoices[0];
      i.payment += payAmount; i.due -= payAmount;
      return false;
    },
  };
  const sandbox = {
    console,
    setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref(); return t; },
    clearTimeout,
    setInterval: (fn, ms, ...a) => { const t = setInterval(fn, ms, ...a); t.unref(); return t; },
    clearInterval,
    AbortController, fetch: fetchMock, S, App,
    FormData: class { get(k) { return k === 'username' ? 'admin' : k === 'amount' ? String(payAmount) : k === 'account' ? 'Cash' : k === 'date' ? '2026-12-23' : 'x'; } },
    localStorage: store(), sessionStorage: store(),
    location: { protocol: 'https:', hostname: 'localhost', hash: '#/customerdue' },
    document: { cookie: '', hidden: false, body: fakeEl(),
      createElement: fakeEl, getElementById: () => fakeEl(),
      querySelector: () => null,
      querySelectorAll: () => [], addEventListener() {} },
    toast() {}, render() {}, closeModal() {}, markLoggedOut() {},
    addEventListener() {},
    confirmModal(msg, cb) { cb(); },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname,
    '../../frontend/public/api-client.js'), 'utf8'), sandbox);
  await sleep(100);
  await App.login({ preventDefault() {}, target: {} });
  await waitFor(() => sandbox.AD360 && sandbox.AD360.online
    && S.invoices.length === 1 && S.invoices[0].due === 1000, 'bootstrap due 1000');
  const dueOf = () => { // index.html customerDue() formula
    const unalloc = S.collections.reduce((a, c) => a + Math.max(0,
      c.amount - (c._appliedParts || []).reduce((x, p) => x + p.amount, 0)), 0);
    return (S.customers[0].opening || 0)
      + S.invoices.reduce((a, r) => a + r.totalBill - r.payment, 0) - unalloc;
  };
  assert.strictEqual(dueOf(), 1000);

  await sleep(2000);
  App.doCustPay({target:{}}, 'Karim', '7'); // partial 600 of 1000
  await waitFor(() => posts.length === 1 && S.collections.length === 1
    && String(S.collections[0].id) === '21', 'partial pay POST + bootstrap');
  assert.strictEqual(posts[0].customer_id, 7);
  assert.strictEqual(posts[0].account_id, 1);
  assert.strictEqual(posts[0].amount, 600);
  await sleep(2500); // second diff pass must not double-POST
  assert.strictEqual(posts.length, 1, 'partial pay POSTed exactly once');
  assert.strictEqual(dueOf(), 400, 'remaining due 400 after refresh (Pay stays)');

  payAmount = 400;
  App.doCustPay({target:{}}, 'Karim', '7'); // full remaining
  await waitFor(() => posts.length === 2 && dueOf() === 0, 'full pay clears due');
  await sleep(2000);
  assert.strictEqual(posts.length, 2);
  assert.strictEqual(dueOf(), 0, 'Paid: due 0, history rows remain');
  assert.strictEqual(S.collections.length, 2, 'payment history preserved');

  // New due sale on server -> refresh -> Pay must come back.
  inv = { ...inv, total_bill: 1500, due: 500 };
  await sandbox.AD360.refresh(true, true);
  await waitFor(() => dueOf() === 500, 'new due 500 after refresh');
  assert.strictEqual(dueOf(), 500);
});
