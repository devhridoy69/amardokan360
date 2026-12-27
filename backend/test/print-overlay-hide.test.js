'use strict';
/* Regression: "API is offline · Sync pending: N · Retry" badge is a
   fixed body-level overlay; it was not in the @media print hide list,
   so it printed on POS receipts / PDF. All screen overlays must be
   hidden in print, and offline browser-close/reopen must restore the
   snapshot (POS + Sync Failed) after one online load. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('print/PDF/POS hides offline badge, boot overlay, toasts, menus', () => {
  const html = read('index.html');
  const m = html.match(/@media print\{\s*\n([^\n]*display:none!important[^\n]*)\n/);
  assert.ok(m, 'main @media print hide rule exists');
  for (const sel of ['#ad360-mode', '#ad360-boot', '#toasts', '.toast',
    '.overlay', '#scrim', '.drop', '.userdrop', '.topdrop', '.gsdrop',
    '.bsw-drop', '.ddlist', '.searchdrop', '.stickybar', '.no-print',
    'header.top', 'aside.side', '.calcbtn'])
    assert.ok(m[1].includes(sel), sel + ' hidden in print');
  assert.equal(html, read('frontend/public/app.html'));
});

test('api-client badge/boot are no-print + injected print style', () => {
  const api = read('frontend/public/api-client.js');
  assert.match(api, /el\.id = "ad360-mode"; el\.className = "no-print"/);
  assert.match(api, /el\.id="ad360-boot";el\.className="no-print"/);
  assert.match(api, /@media print\{#ad360-mode,#ad360-boot,#toasts/);
});

test('offline close/reopen: SW shell + snapshot + queue restore', () => {
  const api = read('frontend/public/api-client.js');
  const sw = read('frontend/public/sw.js');
  const session = read('backend/src/session.js');
  // Shell cached after first online load; API never cached.
  assert.match(sw, /SHELL = \['\/', '\/index\.html', '\/config\.js', '\/api-client\.js'\]/);
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(api, /serviceWorker\.register\("\/sw\.js"\)/);
  // Boot offline -> snapshot restore (POS + queue), else boot error.
  assert.match(api, /else if \(!up && await snapshotRestore\(\)\)/);
  assert.match(api, /offlineMode = true/);
  assert.match(api, /await queueLoad\(\);\s*\n\s*reinjectQueue\(\);/);
  // Session cookies persist across browser close (Max-Age, 12h cap),
  // which snapshotRestore requires via csrfFromCookie().
  assert.match(session, /Max-Age=\$\{maxAge\}/);
  assert.match(session, /SESSION_MAX_SECONDS=12\*3600/);
  assert.match(api, /row\.expiresAt <= Date\.now\(\) \|\| !csrfFromCookie\(\)/);
});
