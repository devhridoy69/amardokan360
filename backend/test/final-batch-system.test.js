'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const h = require('../src/helpers');
const { demoSeedAllowed } = require('../src/migrate');
const system = require('../src/routes/system')._test;
test.after(async () => { await require('../src/db').pool.end().catch(() => {}); });

test('B4 demo seed: explicit opt-in only, never production, no credential in log', () => {
  assert.equal(demoSeedAllowed({ SEED_DEMO: '1' }), true);
  assert.equal(demoSeedAllowed({ SEED_DEMO: '1', NODE_ENV: 'development' }), true);
  assert.equal(demoSeedAllowed({ SEED_DEMO: '1', NODE_ENV: 'production' }), false);
  assert.equal(demoSeedAllowed({ NODE_ENV: 'production' }), false);
  assert.equal(demoSeedAllowed({}), false);
  const mig = read('backend/src/migrate.js');
  assert.match(mig, /SEED_DEMO=1 ignored in production/);
  assert.doesNotMatch(mig, /log\.(warn|info|error)\([^)]*(admin123|manager123|staff123)/);
  // stale demo dist (with demo credential + ?api= override) removed
  assert.equal(fs.existsSync(path.join(root, 'frontend/dist')), false);
});

test('numeric/date/array validation helpers reject coercion traps', () => {
  assert.equal(h.id(5), 5);
  assert.equal(h.id('5'), 5);
  for (const bad of [true, [], {}, '1e3', '1.5', -1, 0, 1.5, '  ', null])
    assert.equal(h.id(bad), null, JSON.stringify(bad));
  assert.equal(h.clean({ x: 1 }), null);
  assert.equal(h.clean(['a']), null);
  assert.equal(h.clean(true), null);
  assert.throws(() => h.reqStr({ x: 1 }, 'Name'), /Name is required/);
  assert.equal(h.validDate('2026-02-28'), '2026-02-28');
  assert.equal(h.validDate('2026-02-31'), null);
  assert.equal(h.validDate('2026-13-01'), null);
  assert.equal(h.validDate('28-02-2026'), null);
  assert.throws(() => h.dateRange({ from: '2026-02-31', to: '2026-03-01' }),
    /Invalid from date/);
  assert.equal(h.reqNum('12.50', 'Amount', { min: 0 }), 12.5);
  assert.throws(() => h.reqNum('12abc', 'Amount'), /valid number/);
  assert.throws(() => h.reqNum(NaN, 'Amount'), /valid number/);
  assert.throws(() => h.reqNum(Infinity, 'Amount'), /valid number/);
  assert.throws(() => h.reqNum(true, 'Amount'), /valid number/);
  assert.throws(() => h.reqAmount(-5, 'Payment'), /valid number/);
  assert.equal(h.optAmount('', 'Payment'), null);
  assert.equal(h.reqInt('3', 'Qty', { min: 1 }), 3);
  assert.throws(() => h.reqInt(2.5, 'Qty'), /valid number/);
  assert.deepEqual(h.idArray([1, '2', 2, 3], 'Branches'), [1, 2, 3]);
  assert.throws(() => h.idArray([1, 'x'], 'Branches'), /invalid id/);
  assert.throws(() => h.reqArray('1,2', 'Items'), /must be a list/);
  assert.throws(() => h.reqArray([], 'Items', { min: 1 }), /is required/);
  assert.deepEqual(h.strArray([' Cash ', 'Bank'], 'Accounts'), ['Cash', 'Bank']);
  assert.throws(() => h.strArray([{ x: 1 }], 'Accounts'), /invalid value/);
  assert.equal(h.reqBool('true', 'Active'), true);
  assert.throws(() => h.reqBool('yes', 'Active'), /true or false/);
  assert.deepEqual(h.paging({ page: '2.9', limit: '9999' }),
    { page: 2, limit: 200, offset: 200 });
  const mw = read('backend/src/middleware.js');
  assert.match(mw, /id\(payload&&payload\.sub\)/);
  assert.match(mw, /\.map\(id\)\.filter\(Boolean\)/);
});

test('B5 backup permission split: download view/create, restore edit/delete', () => {
  assert.equal(system.backupActionsAllowed(['view'], 'download'), true);
  assert.equal(system.backupActionsAllowed(['create'], 'download'), true);
  assert.equal(system.backupActionsAllowed(['view'], 'restore'), false);
  assert.equal(system.backupActionsAllowed(['edit'], 'restore'), true);
  assert.equal(system.backupActionsAllowed(['delete'], 'restore'), true);
  assert.equal(system.backupActionsAllowed([], 'download'), false);
  assert.equal(system.backupActionsAllowed(null, 'restore'), false);
  const src = read('backend/src/routes/system.js');
  assert.match(src, /requireBackup\('download'\)/);
  assert.match(src, /requireBackup\('restore'\)/);
  assert.match(src, /page='backup'/);
  assert.match(src, /audit\(req,'Database Backup'/);
  assert.match(src, /audit\(req,'Database Restore'/);
  assert.match(src, /x-restore-confirm/);
  assert.match(src, /checkPassword/);
  assert.match(src, /MYSQL_PWD:cfg\.db\.password/);
});

test('B5 backup filename/args safe, password never on command line', () => {
  const name = system.backupFilename(new Date(2026, 11, 25, 9, 5, 3));
  assert.equal(name, 'amardokan360-backup-20261225-090503.sql');
  assert.match(name, /^[A-Za-z0-9._-]+$/);
  const args = system.dumpArgs();
  assert.ok(args.includes('--single-transaction'));
  assert.ok(args.includes('--no-tablespaces'));
  assert.ok(!args.includes('--databases'));
  assert.ok(!args.some(a => /password/i.test(a)));
  assert.equal(args[args.length - 1], 'amardokan360');
  assert.ok(!system.mysqlArgs().some(a => /password/i.test(a)));
  const app = read('backend/src/app.js');
  assert.match(app, /application\/sql/);
  assert.match(app, /x-restore-password/);
  const cfg = read('backend/src/config.js');
  assert.match(cfg, /MYSQLDUMP_BIN/);
  assert.match(cfg, /BACKUP_MAX_RESTORE_BYTES/);
});

test('B5 restore SQL gate: own backup passes, hostile file rejected whole', () => {
  const ok = system.validateRestoreSql(
    'CREATE TABLE t (id INT); INSERT INTO t VALUES (1);');
  assert.match(ok, /CREATE TABLE/);
  const stripped = system.validateRestoreSql(
    'CREATE DEFINER=`old`@`%` VIEW v AS SELECT 1; CREATE TABLE t (id INT);');
  assert.doesNotMatch(stripped, /DEFINER=/);
  for (const hostile of [
    'DROP DATABASE amardokan360; CREATE TABLE t (id INT);',
    'CREATE DATABASE other; CREATE TABLE t (id INT);',
    'USE other_db; CREATE TABLE t (id INT);',
    'GRANT ALL ON *.* TO x; CREATE TABLE t (id INT);',
    'CREATE USER x; CREATE TABLE t (id INT);',
    "SELECT LOAD_FILE('/etc/passwd'); CREATE TABLE t (id INT);",
    "SELECT 1 INTO OUTFILE '/tmp/x'; CREATE TABLE t (id INT);",
    '', 'hello world'])
    assert.throws(() => system.validateRestoreSql(hostile),
      /Restore blocked|empty|does not look like/, hostile.slice(0, 40));
});

test('offline queue 2-tab: merge by id, single-record writes, lock + signal', () => {
  const api = read('frontend/public/api-client.js');
  assert.doesNotMatch(api, /store\.clear\(\)/);
  assert.doesNotMatch(api, /idbPutAll|queuePersist/);
  assert.match(api, /function mergeQueueById\(stored, local\)/);
  assert.match(api, /_pendingPersist/);
  assert.match(api, /navigator\.locks\.request\("ad360-offline-queue"/);
  assert.match(api, /new BroadcastChannel\("ad360-offline-queue"\)/);
  assert.match(api, /addEventListener\("storage"/);
  assert.match(api, /await queueRefresh\(\); \/\/ merge other tabs' sales first/);
  assert.match(api, /if \(existing\) return existing; \/\/ duplicate id/);
  assert.match(api, /entry\.body\.idempotency_key = entry\.id/);
  assert.match(api, /syncQueueLocked/);
  assert.match(api, /queueRemoveInner\(e\.id\)/);
  assert.match(api, /queueUpdateInner\(e\.id/);
  assert.match(api, /no resurrect/);
  // A2: server-allocated collection marked applied, never minus twice
  assert.match(api, /_appliedParts: \[\{ invoiceId: "", amount: num\(c\.amount\), server: true \}\]/);
});

test('points removed in api-client: nothing surfaced or sent', () => {
  const api = read('frontend/public/api-client.js');
  assert.doesNotMatch(api, /points_earned|points_used|customer_points/);
  assert.doesNotMatch(api, /loyalty_history|settings\/loyalty/);
  assert.match(api, /pointEarned: 0, pointsUsed: 0/);
  assert.match(api, /S\.pointHistory = \[\]/);
  assert.match(api, /loyalty = \{ enabled: false/);
});

test('AD360 backup UI wiring + requisition/return/refund arrays never diff-synced', () => {
  const api = read('frontend/public/api-client.js');
  assert.match(api, /downloadBackup: downloadBackup, restoreBackup: restoreBackup/);
  assert.match(api, /backupFetch\("\/api\/system\/backup\/download"\)/);
  assert.match(api, /backupFetch\("\/api\/system\/backup\/restore"/);
  assert.match(api, /"x-restore-confirm": "RESTORE"/);
  assert.match(api, /"x-restore-password": password/);
  assert.match(api, /Authorization: "Bearer " \+ token/);
  assert.match(api, /content-disposition/);
  // new bootstrap arrays merge by id, local uid rows preserved,
  // and they are absent from diff-sync ENDPOINTS (no POST/DELETE)
  assert.match(api, /b\.purchase_requisitions \|\| b\.purchaseRequisitions/);
  assert.match(api, /b\.purchase_returns \|\| b\.purchaseReturns/);
  assert.match(api, /b\.supplier_refunds \|\| b\.supplierRefunds/);
  assert.doesNotMatch(api, /purchaseRequisitions: "\/api\//);
  assert.doesNotMatch(api, /purchaseReturns: "\/api\//);
  assert.doesNotMatch(api, /supplierRefunds: "\/api\//);
});
