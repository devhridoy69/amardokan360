'use strict';
/* Diff-sync delete/duplicate regression (the Shakil x8 bug):
   a bootstrap refresh landing between the 60ms and 1200ms diff passes
   replaced the local uid row with the server-id row, and diff-sync
   POSTed it again as a brand-new record. Also: a rejected delete
   (customer due) must be retryable right after the due is paid.
   Runs the real frontend/public/api-client.js in a vm with a stub DOM
   and a mock API. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return; await sleep(50); }
  throw new Error('timeout waiting for ' + label);
}

test('diff-sync: create once, due delete blocked + retry, delete permanent', async () => {
  let serverCustomers = [], posts = 0, deletes = 0, deleteRejectDue = true;
  const resp = (status, data) => ({ ok: status < 300, status,
    json: async () => data });
  const fetchMock = async (url) => {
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
      customers: serverCustomers.map(c => ({ ...c })),
      settings: {}, dashboard: null });
    if (p.endsWith('/api/customers')) { // POST create
      posts++;
      const row = { id: 10 + posts, name: 'Shakil', mobile: null,
        address: 'Bfh', group_name: 'Okok', opening_due: 500,
        previous_due: 500, points: 0, status: 'active' };
      serverCustomers.push(row);
      return resp(201, { customer: { id: row.id } });
    }
    if (/\/api\/customers\/\d+$/.test(p)) { // DELETE
      deletes++;
      if (deleteRejectDue) return resp(400, { error: { code: 'BAD_REQUEST',
        message: 'Customer has due ৳500.00 — collect the due first, then delete' } });
      serverCustomers = [];
      return resp(200, { ok: true });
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
    business: {}, activeShopId: '1', currentUserId: 'admin' };
  const App = {
    submitCrud() { // local create, uid id like the real UI
      S.customers.push({ id: 'r-abc123', name: 'Shakil', mobile: '',
        address: 'Bfh', group: 'Okok', opening: 500, previousDue: 500 });
      return false; },
    delRow(route, id) { // local delete after confirm
      S.customers = S.customers.filter(r => String(r.id) !== String(id)); },
    doConfirm() {},
  };
  const sandbox = {
    console,
    setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref(); return t; },
    clearTimeout,
    setInterval: (fn, ms, ...a) => { const t = setInterval(fn, ms, ...a); t.unref(); return t; },
    clearInterval,
    AbortController, fetch: fetchMock, S, App,
    FormData: class { get(k) { return k === 'username' ? 'admin' : 'x'; } },
    localStorage: store(), sessionStorage: store(),
    location: { protocol: 'https:', hostname: 'localhost', hash: '#/home' },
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
  const src = fs.readFileSync(path.join(__dirname,
    '../../frontend/public/api-client.js'), 'utf8');
  vm.runInContext(src, sandbox);
  await sleep(100); // boot health + failed refresh -> login screen

  await App.login({ preventDefault() {}, target: {} });
  await waitFor(() => sandbox.AD360 && sandbox.AD360.online, 'online');

  await sleep(2000); // real use: create happens well after login refresh
  // Create: local uid row -> POST -> bootstrap replaces with server id
  // between the two diff passes. Must POST exactly once.
  App.submitCrud();
  await waitFor(() => posts === 1 && S.customers.length === 1 &&
    String(S.customers[0].id) === '11', 'server row after bootstrap');
  await sleep(2500); // past 1200ms second pass + refresh
  assert.strictEqual(posts, 1, 'customer POSTed exactly once, no duplicate');
  assert.strictEqual(S.customers.length, 1, 'one Shakil only');
  assert.strictEqual(serverCustomers.length, 1);

  // Delete with due: server rejects, row returns via bootstrap, and no
  // duplicate POST fires from the returning server-id row.
  App.delRow('newcustomer', '11');
  await waitFor(() => deletes === 1 && S.customers.length === 1,
    'due delete rejected, row back');
  await sleep(2000);
  assert.strictEqual(posts, 1, 'returning row not re-POSTed');
  assert.strictEqual(S.customers.length, 1);

  // Due paid -> retry delete immediately (tombstone must not block):
  deleteRejectDue = false;
  App.delRow('newcustomer', '11');
  await waitFor(() => deletes === 2 && S.customers.length === 0 &&
    serverCustomers.length === 0, 'delete after due paid');
  await sleep(2000); // refresh/bootstrap must not resurrect it
  assert.strictEqual(S.customers.length, 0, 'deleted customer stays deleted');
  assert.strictEqual(posts, 1);
});
