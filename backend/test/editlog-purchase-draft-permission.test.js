'use strict';
/* Invoice Edit List + Purchase Draft database-backed; seed loan leak
   removed; only Super Admin changes user permission, never own. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const html=read('index.html'),appHtml=read('frontend/public/app.html');
const api=read('frontend/public/api-client.js');
const accounts=read('backend/src/routes/accounts.js');
const bootstrap=read('backend/src/routes/bootstrap.js');
const users=read('backend/src/routes/users.js');
const schema=read('database/schema.sql');
const migration=read('database/migrations/2026-12-28-editlog-purchase-draft.sql');

test('tables in schema + migration',()=>{
 assert.equal(html,appHtml);
 for(const s of[schema,migration]){
  assert.match(s,/CREATE TABLE IF NOT EXISTS invoice_edit_log/);
  assert.match(s,/CREATE TABLE IF NOT EXISTS purchase_drafts/);}});

test('purchase edit writes edit log; bootstrap + frontend read it',()=>{
 assert.match(accounts,/INSERT INTO invoice_edit_log/);
 assert.match(accounts,/logInvoiceEdit\(conn,req,'purchase',pid,pur\.purchase_no,branchId\)/);
 assert.match(bootstrap,/invoice_edit_log:invoiceEditLog/);
 assert.match(bootstrap,/view\('invoiceeditlist'\)/);
 assert.match(api,/b\.invoice_edit_log/);
 assert.match(api,/S\.editLog =/);});

test('purchase draft CRUD database + resume/delete/complete',()=>{
 assert.match(accounts,/app\.post\('\/purchase-drafts'/);
 assert.match(accounts,/app\.put\('\/purchase-drafts\/:id'/);
 assert.match(accounts,/app\.delete\('\/purchase-drafts\/:id'/);
 assert.match(accounts,/DELETE FROM purchase_drafts WHERE id=\? AND branch_id=\?/);
 assert.match(bootstrap,/purchase_drafts:purchaseDrafts/);
 assert.match(api,/b\.purchase_drafts/);
 assert.match(api,/kind === "purchase" && d && \(d\.items \|\| \[\]\)\.length/);
 assert.match(api,/\/api\/purchase-drafts\//);
 assert.match(api,/purchase_draft_id:/);});

test('seed loan leak removed',()=>{
 assert.doesNotMatch(html,/loansReceive\.push/);
 assert.doesNotMatch(html,/loansReturn\.push/);
 assert.doesNotMatch(html,/"Loan Receive"/);
 assert.doesNotMatch(html,/"Loan Return"/);
 assert.match(api,/S\.loansReceive = \[\]; S\.loansReturn = \[\];/);});

test('hierarchy: only Super Admin changes Admin permission, never own',()=>{
 assert.match(users,/Only Super Admin can change an Admin user permission/);
 assert.match(users,/Super Admin cannot change their own permission/);
 assert.match(users,/permChanging&&uid===Number\(req\.user\.id\)/);
 assert.match(users,/target\.role==='admin'&&!isSuper\(req\)/);});
