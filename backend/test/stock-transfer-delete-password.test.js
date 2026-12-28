'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const mods=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
const idem=fs.readFileSync(path.join(root,'backend/src/idempotency.js'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
test('Stock Transfer Delete button + password modal (rename only, same reverse)',()=>{
 assert.equal(html,app);
 // Action button renamed Cancel -> Delete, other actions unchanged
 assert.match(html,/App\.stCancel\('\+jsArg\(t\.id\)\+'\)">Delete<\/button>/);
 const stHtml=html.slice(html.indexOf('function renderStockTransfer()'),
  html.indexOf('function renderStockTransferReport()'));
 assert.doesNotMatch(stHtml,/>Cancel<\/button>/);
 assert.match(stHtml,/>Print<\/button>/);
 assert.match(stHtml,/>POS Print<\/button>/);
 assert.match(stHtml,/>Preview<\/button>/);
 // English-only helper (no Roman Bengali in transfer UI)
 assert.match(html,/Create Transfer moves stock automatically: source branch minus, destination branch plus\./);
 assert.doesNotMatch(html,/Create Transfer dilei|Cancel korle stock/);
 // Password modal: current-password field, Enter submits, focused
 assert.match(html,/openModal\("Delete Stock Transfer — "/);
 assert.match(html,/id="st-del-password" type="password" required maxlength="128" placeholder="Password" autocomplete="current-password"/);
 assert.match(html,/event\.key===\\'Enter\\'\)\{event\.preventDefault\(\);App\.stCancelConfirm\(/);
 assert.match(html,/getElementById\("st-del-password"\);if\(el\)el\.focus\(\)/);
 assert.match(html,/>Delete Transfer<\/button>/);
 // Confirm: empty password blocked client-side; password sent to API;
 // wrong password (blocked) keeps modal open, clears field, no local change
 assert.match(html,/if\(!pw\)\{toast\("Enter your password to delete this stock transfer"\)/);
 assert.match(html,/modApi\("\/api\/stock-transfers\/"\+id\+"\/cancel",\{password:pw\}\)/);
 assert.match(html,/if\(r==="blocked"\)\{if\(pwEl\)\{pwEl\.value="";pwEl\.focus\(\)\}return\}/);
 assert.match(html,/toast\("Transfer deleted — stock reversed"\)/);
 assert.match(html,/modDone\("Transfer deleted — stock reversed"\)/);
});
test('Backend verifies current user password before any stock change',()=>{
 assert.match(mods,/const \{checkPassword\}=require\('\.\.\/auth'\);/);
 // verification runs at the top of transferAction, before tx/stock work
 const fn=mods.slice(mods.indexOf('async function transferAction'),
  mods.indexOf("const out=await tx(async conn=>{",mods.indexOf('async function transferAction')));
 assert.match(fn,/if\(action==='cancel'\)\{/);
 assert.match(fn,/Password is required to delete this stock transfer/);
 assert.match(fn,/SELECT password_hash FROM users WHERE id=\?/);
 assert.match(fn,/await checkPassword\(pw,u\.password_hash\)/);
 assert.match(fn,/Incorrect password — stock transfer was not deleted, stock unchanged/);
 // reverse exactly once stays: row lock + status flip + already-cancelled guard
 assert.match(mods,/SELECT \* FROM stock_transfers WHERE id=\? FOR UPDATE/);
 assert.match(mods,/cannot be cancelled again/);
 assert.match(mods,/addBranchStock\(conn,t\.to_branch_id,it\.product_id,-qty\)/);
 assert.match(mods,/addBranchStock\(conn,t\.from_branch_id,it\.product_id,qty\)/);
 assert.match(mods,/UPDATE stock_transfers SET status='cancelled' WHERE id=\?/);
 // password endpoint rate-limited like branch delete / change-password
 assert.match(mods,/action==='cancel'\s*\?\{config:\{rateLimit:\{max:10,timeWindow:'15 minutes'\}\}\}/);
 // passwords never enter idempotency hash or client attempt signature
 assert.match(idem,/k!=='password'&&k!=='current_password'/);
 assert.match(api,/k !== "password" && k !== "current_password"/);
});
