'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const { isFreshCoreTables, demoSeedAllowed } = require('../src/migrate');
test.after(async () => { await require('../src/db').pool.end().catch(() => {}); });

test('production demo login/session fail closed without API layer', () => {
  const html = read('index.html');
  assert.equal(html, read('frontend/public/app.html'));
  assert.match(html, /Production fail-closed: never render the in-memory demo state/);
  assert.match(html, /demo login must never authenticate/);
  assert.match(html, /API DOWN — no server connection\."\);return false/);
});

test('bootstrap validated atomically; login/boot require success', () => {
  const api = read('frontend/public/api-client.js');
  assert.match(api, /function validateBootstrap\(b\)/);
  assert.match(api, /Array\.isArray\(b\.branches\) && b\.branches\.length > 0/);
  assert.match(api, /Array\.isArray\(b\.products\) && Array\.isArray\(b\.customers\)/);
  assert.match(api, /var bootOk = await refresh\(true, true\);\s+if \(!bootOk\)/);
  assert.match(api, /Session\/dashboard only after a validated bootstrap/);
  // demo snapshot rejected, real snapshot only after bootLoaded
  assert.match(api, /s\.id === "shop-a" \|\| s\.id === "shop-b"/);
  assert.match(api, /if \(!bootLoaded \|\| !S\.currentUserId/);
});

test('backend fresh DB only when no core table exists', () => {
  assert.equal(isFreshCoreTables([]), true);
  assert.equal(isFreshCoreTables(['users']), false);
  assert.equal(isFreshCoreTables(['branches']), false);
  assert.equal(demoSeedAllowed({ SEED_DEMO: '1', NODE_ENV: 'production' }), false);
  const mig = read('backend/src/migrate.js');
  assert.match(mig, /coreTables=\['branches','users','products','invoices','settings'\]/);
});

test('deploy verifies API layer and SW cache bumped', () => {
  const dep = read('deploy/cpanel-deploy.sh');
  assert.match(dep, /DEPLOY FAILED: public\/api-client\.js missing\/empty/);
  assert.match(dep, /api-client\.js not injected into public\/index\.html/);
  assert.match(read('frontend/public/sw.js'), /amardokan360-shell-v2/);
});
