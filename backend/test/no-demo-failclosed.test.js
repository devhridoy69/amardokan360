'use strict';
/* No demo data/code: empty initial state, no local login, bootstrap
   validation, deploy injection checks actual script tags. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
let JSDOM = null;
try { ({ JSDOM } = require('jsdom')); } catch (e) { /* optional */ }

test('shipped code has no demo seed/login/preview', () => {
  const html = read('index.html');
  assert.equal(html, read('frontend/public/app.html'));
  for (const bad of ['Shop A', 'Shop B', 'Demo T-Shirt', 'Demo Customer',
    'Demo Supplier', 'Demo Manager', 'Demo Staff', 'manager001',
    'user001', 'demo@example.com', '(function seed()'])
    assert.ok(!html.includes(bad), bad);
  assert.match(html, /shops:\[\]/);
  assert.match(html, /users:\[\]/);
  assert.match(html, /products:\[\]/);
  assert.match(html, /var SESSION_AUTH=false/);
  assert.match(html, /API DOWN — no server connection\."\);return false\}/);
  assert.ok(html.includes('localStorage.removeItem(OLD_DEMO_KEY)'));
  const api = read('frontend/public/api-client.js');
  assert.match(api, /function validateBootstrap/);
  assert.match(api, /var bootOk = await refresh\(true, true\);\s+if \(!bootOk\) return false;/);
  assert.match(api, /if \(!isRealState\(row\.state\)\) \{ snapshotClear\(\); return false; \}/);
  assert.equal(fs.existsSync(path.join(ROOT, 'database/seed.sql')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'backend/scripts/seed-users.js')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'frontend/src/preview.js')), false);
  assert.ok(read('frontend/public/config.js').includes('AD360_CONFIG'));
});

test('deploy injection checks actual script tags, config kept', () => {
  const sh = read('deploy/cpanel-deploy.sh');
  assert.match(sh, /grep -Eq '<script\[\^>\]\+src="\/config\\\.js'/);
  assert.match(sh, /grep -Eq '<script\[\^>\]\+src="\/api-client\\\.js'/);
  assert.ok(!sh.includes("grep -q 'api-client.js' \"$DEST/public/index.html\""));
  assert.match(sh, /DEPLOY FAILED: public\/config\.js missing\/empty/);
  assert.match(read('frontend/public/sw.js'), /amardokan360-shell-v2/);
});

test('no api-client: login page only, empty state, login API DOWN',
  { skip: !JSDOM && 'jsdom not installed' }, async () => {
    const dom = new JSDOM(read('index.html'), {
      url: 'https://lokmansupershop.com/', runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(w) {
        w.localStorage.setItem('amardokan360-demo-v3',
          JSON.stringify({ shops: [{ id: 'shop-a', name: 'Shop A' }] }));
        w.matchMedia = w.matchMedia ||
          (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
        w.scrollTo = () => {};
      } });
    try {
      const w = dom.window;
      await new Promise(r => setTimeout(r, 300));
      assert.equal(w.S.shops.length, 0);
      assert.equal(w.S.users.length, 0);
      assert.equal(w.S.products.length, 0);
      assert.equal(w.S.invoices.length, 0);
      assert.equal(w.localStorage.getItem('amardokan360-demo-v3'), null);
      assert.ok(w.document.getElementById('loginPassword'));
      assert.ok(!(w.document.body.textContent || '').includes('Shop A'));
      const form = w.document.querySelector('form[data-auth-form]');
      form.querySelector('#loginUsername').value = 'admin';
      form.querySelector('#loginPassword').value = 'anything';
      w.App.login({ preventDefault() {}, target: form });
      assert.match(w.document.getElementById('loginError').textContent,
        /API DOWN — no server connection\./);
      assert.equal(w.S.currentUserId, '');
    } finally { dom.window.close(); }
  });

test('invalid bootstrap: API DOWN overlay, no dashboard/session',
  { skip: !JSDOM && 'jsdom not installed' }, async () => {
    const dom = new JSDOM(read('index.html'), {
      url: 'https://lokmansupershop.com/', runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(w) {
        w.fetch = async u => {
          const url = String(u);
          const json = (o, st) => ({ ok: (st || 200) < 300, status: st || 200,
            headers: { get: () => null }, json: async () => o });
          if (url.includes('/api/health')) return json({ ok: true, db: true });
          if (url.includes('/api/auth/refresh')) return json({ token: 't' });
          if (url.includes('/api/bootstrap')) return json({ user: null });
          return json({ ok: true });
        };
        w.matchMedia = w.matchMedia ||
          (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
        w.scrollTo = () => {};
        if (!w.BroadcastChannel)
          w.BroadcastChannel = class { postMessage() {} close() {} };
      } });
    try {
      const s = dom.window.document.createElement('script');
      s.textContent = read('frontend/public/api-client.js');
      dom.window.document.body.appendChild(s);
      await new Promise(r => setTimeout(r, 2500));
      const w = dom.window;
      assert.match(w.document.getElementById('ad360-boot').textContent,
        /API DOWN/);
      assert.equal(w.S.shops.length, 0);
      assert.equal(w.S.users.length, 0);
      assert.ok(!(w.document.getElementById('content').textContent || '').includes('Shop A'));
    } finally { dom.window.close(); }
  });
