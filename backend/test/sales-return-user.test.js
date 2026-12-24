'use strict';
// Sales Return Report: Returned By column + user filter, stored actor.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const html=read('index.html'),appHtml=read('frontend/public/app.html');
const api=read('frontend/public/api-client.js');
const sales=read('backend/src/routes/sales.js');
const reports=read('backend/src/routes/reports.js');
const bootstrap=read('backend/src/routes/bootstrap.js');
const schema=read('database/schema.sql');
const migration=read('database/migrations/2026-12-24-sales-return-user.sql');

test('returned_by stored on return + exchange, migration backfills old rows',()=>{
 assert.match(schema,/returned_by BIGINT UNSIGNED NULL/);
 assert.match(schema,/fk_inv_returned_by/);
 assert.match(migration,/ADD COLUMN IF NOT EXISTS returned_by/);
 assert.match(migration,/activity_logs l/);
 assert.match(migration,/cash_ledger l/);
 assert.match(sales,/status='returned',return_date=CURDATE\(\),returned_by=\?/);
 assert.match(sales,/returned_amount=returned_amount\+\?,return_date=CURDATE\(\),returned_by=\?/);
});

test('bootstrap + api-client carry returned-by name/id, real return date',()=>{
 assert.match(bootstrap,/returned_by_name,ru\.username returned_by_username/);
 assert.match(bootstrap,/view\('salesreturnreport'\)/);
 assert.match(api,/returnUser: r\.returned_by_name/);
 assert.match(api,/returnedById: r\.returned_by_resolved/);
 assert.match(api,/if \(!m\.returnDate\) m\.returnDate = m\.date/);
});

test('reports endpoint: returned_by fields + user_id filter + fallback',()=>{
 assert.match(reports,/returnedByExpr/);
 assert.match(reports,/ru\.full_name returned_by_name/);
 assert.match(reports,/id\(req\.query\.user_id\)/);
 assert.match(reports,/i\.created_by\)`;/);
});

test('report UI: Returned By column, user filter, search, raw/footer',()=>{
 assert.equal(html,appHtml);
 assert.match(html,/function returnedByName\(r\)/);
 assert.match(html,/function returnUserOpts\(\)/);
 assert.match(html,/\{k:"returnUser",label:"Returned By",type:"select",ph:"All Users",options:returnUserOpts\}/);
 assert.match(html,/"Customer","Returned By","Product"/);
 assert.equal((html.match(/f\.returnUser&&returnedByName\(r\)!==f\.returnUser/g)||[]).length,2);
 assert.equal((html.match(/esc\(returnedByName\(r\)\|\|"—"\)/g)||[]).length,2);
 assert.match(html,/footer:\["","","","","","","Total","","",num\(tQty\)/);
 // local actions record the actor immediately
 assert.match(html,/r\.returnUser=currentUser\(\)\.name/);
 assert.match(html,/returnUser:currentUser\(\)\.name,returnedBy:currentUser\(\)\.name/);
});
