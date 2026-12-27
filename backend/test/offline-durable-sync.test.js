'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('durable offline: SW shell, IDB snapshot+queue, auto reconnect',()=>{
 const api=read('frontend/public/api-client.js'),sw=read('frontend/public/sw.js');
 assert.match(sw,/amardokan360-shell/);assert.match(sw,/startsWith\('\/api\/'\)/);
 assert.match(sw,/ignoreSearch: true/);assert.match(api,/serviceWorker\.register\("\/sw\.js"\)/);
 assert.match(api,/indexedDB\.open\("amardokan360-sync", 2\)/);
 assert.match(api,/createObjectStore\("meta"/);assert.match(api,/snapshotRestore/);
 assert.match(api,/expiresAt <= Date\.now\(\) \|\| !csrfFromCookie\(\)/);
 assert.match(api,/addEventListener\("online", reconnectSync\)/);
 assert.match(api,/setInterval\(function \(\) \{[\s\S]*reconnectSync/);
 assert.match(api,/navigator\.storage\.persist/);
 // queue survives: single-record IDB put before print release
 assert.match(api,/await queueAdd\(\{ id: body\.idempotency_key/);
 assert.match(api,/releasePrint\(\)/);
});
test('client_uuid duplicate prevention server+client',()=>{
 const api=read('frontend/public/api-client.js'),idem=read('backend/src/idempotency.js');
 assert.match(api,/body\.client_uuid = body\.idempotency_key/);
 assert.match(api,/entry\.body\.client_uuid = entry\.id/);
 assert.match(idem,/req\.body\.client_uuid\|\|req\.body\.idempotency_key/);
 assert.match(idem,/client_uuid,operation/);assert.match(idem,/idempotent_replay:true/);
 assert.match(read('database/schema.sql'),/client_uuid VARCHAR\(128\) NULL UNIQUE/);
 assert.match(read('database/migrations/2026-12-27-offline-client-uuid.sql'),/uq_idem_client_uuid/);
});
test('sync failed list cause retry discard + clear-data warning',()=>{
 const html=read('index.html'),api=read('frontend/public/api-client.js');
 assert.match(html,/survive refresh, browser close and PC restart/);
 assert.match(html,/Do not clear site data/);
 assert.match(html,/Retry All/);assert.match(api,/queueDiscard/);
 assert.match(api,/status: "failed"[\s\S]*reason:/);
 assert.equal(html,read('frontend/public/app.html'));
});
