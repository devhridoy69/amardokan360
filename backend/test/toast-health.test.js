'use strict';
/* Toast loop regression: Server Info tick called metrics (no DB,
   success flipped status online + "online" toast) then health
   (db:false flipped down + "API DOWN" toast) every 10s.
   Fix: metrics is status-neutral, down/online toasts fire once per
   transition with a 60s flap cooldown, and a database write failure
   surfaces exactly "API DOWN — no server connection."
   Runs the real frontend/public/api-client.js in a vm. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const DOWN = 'API DOWN — no server connection.';
const UP = 'API and database are online';

test('health/metrics flap: one down toast, one recovery toast, exact DB error', async () => {
  let db = true;
  const toasts = [];
  const resp = (status, data) => ({ ok: status < 300, status,
    json: async () => data });
  const fetchMock = async (url) => {
    const p = String(url).split('?')[0];
    if (p.endsWith('/api/health')) return resp(200, { ok: true, db });
    if (p.endsWith('/api/auth/refresh')) return resp(401, {});
    if (p.endsWith('/api/system/metrics')) return resp(200, { ok: true });
    if (p.endsWith('/api/customers')) return resp(503,
      { error: { code: 'DATABASE', message: 'Database unavailable' } });
    return resp(404, { error: { message: 'not found ' + p } });
  };
  const fakeEl = () => ({ style: {}, innerHTML: '', textContent: '',
    children: [], lastChild: { textContent: '' },
    appendChild() {}, addEventListener() {}, querySelectorAll: () => [],
    setAttribute() {}, focus() {} });
  const store = () => { const m = new Map(); return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const S = { shops: [], users: [], products: [], customers: [],
    suppliers: [], accounts: [], collections: [], expenses: [],
    supplierPayments: [], transfers: [], prodGroups: [], units: [],
    groups: [], supplierGroups: [], incomeCats: [], expenseCats: [],
    expenseSubCats: [], damages: [], business: {}, activeShopId: '1',
    currentUserId: 'admin' };
  const sandbox = {
    console,
    setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref(); return t; },
    clearTimeout,
    setInterval: (fn, ms, ...a) => { const t = setInterval(fn, ms, ...a); t.unref(); return t; },
    clearInterval,
    AbortController, fetch: fetchMock, S, App: {},
    localStorage: store(), sessionStorage: store(),
    location: { protocol: 'https:', hostname: 'localhost', hash: '#/home' },
    document: { cookie: '', hidden: false, body: fakeEl(),
      createElement: fakeEl, getElementById: () => fakeEl(),
      querySelector: () => null, querySelectorAll: () => [],
      addEventListener() {} },
    toast: m => toasts.push(m), render() {}, closeModal() {},
    markLoggedOut() {}, addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname,
    '../../frontend/public/api-client.js'), 'utf8'), sandbox);
  await sleep(100); // boot health db:true -> online, no toast
  const AD360 = sandbox.AD360;
  assert.strictEqual(AD360.online, true);
  assert.deepStrictEqual(toasts, [], 'no toast on normal boot');

  // Database write failure: exact error text, status down, one toast.
  await assert.rejects(
    AD360.api('/api/customers', { method: 'POST', body: { name: 'x' } }),
    e => e.message === DOWN && e.isDown === true);
  assert.strictEqual(AD360.online, false);
  assert.deepStrictEqual(toasts, [DOWN]);

  // The old loop: metrics success + health db:false, repeated.
  db = false;
  for (let i = 0; i < 5; i++) {
    await AD360.api('/api/system/metrics',
      { timeout: 6000, statusNeutral: true });
    assert.strictEqual(AD360.online, false,
      'metrics success must not flip DB status online');
    await AD360.checkHealth(false);
  }
  assert.deepStrictEqual(toasts, [DOWN], 'still exactly one down toast');

  // Recovery: online toast exactly once, repeats stay silent.
  db = true;
  for (let i = 0; i < 3; i++) await AD360.checkHealth(false);
  assert.strictEqual(AD360.online, true);
  assert.deepStrictEqual(toasts, [DOWN, UP]);

  // Immediate flap back down inside cooldown: no toast spam.
  db = false;
  await AD360.checkHealth(false);
  assert.strictEqual(AD360.online, false);
  assert.deepStrictEqual(toasts, [DOWN, UP], 'cooldown blocks flap toast');
});
