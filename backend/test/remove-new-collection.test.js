'use strict';
// New Collection page removed from Account; customer due Pay remains.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const sales=fs.readFileSync(path.join(root,'backend/src/routes/sales.js'),'utf8');
const bootstrap=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const {PAGES,ALL,preset,sanitizePerms}=require('../src/permissions');

test('New Collection absent from menus, permissions and routing',()=>{
 assert.doesNotMatch(html,/New Collection/);
 assert.doesNotMatch(html,/CRUD\.collection=|renderCrud\("collection"\)/);
 assert.doesNotMatch(html,/\["collection","/);
 assert.equal(PAGES.accounts.collection,undefined);
 assert.equal(ALL.collection,undefined);
 assert.equal(preset('staff').collection,undefined);
 assert.deepEqual(sanitizePerms({collection:['view','create']},'staff'),{});
 assert.equal(html,appHtml);
});

test('customer due pay remains via Customer Due / Customer List',()=>{
 assert.match(html,/function canPayDue\(\)\{return can\("customerdue","create"\)\|\|can\("customerlist","create"\)\}/);
 assert.match(html,/App\.custPayModal/);
 assert.match(sales,/app\.post\('\/collections',\{preHandler:requireAnyPerm\(\[\['customerdue','create'\],\['customerlist','create'\]\]\)\}/);
 assert.match(sales,/app\.delete\('\/collections\/:id',\{preHandler:requirePerm\('customerdue','delete'\)\}/);
 assert.match(sales,/app\.get\('\/collections',\{preHandler:requireAnyPerm\(\[\['customerdue','view'\],\['todaysdue','view'\],\['customerlist','view'\]\]\)\}/);
 assert.match(bootstrap,/view\('customerdue'\)\|\|view\('todaysdue'\)\|\|view\('customerlist'\)/);
 assert.doesNotMatch(api,/can\("collection"/);
 assert.ok(ALL.customerdue.includes('delete'));
});
