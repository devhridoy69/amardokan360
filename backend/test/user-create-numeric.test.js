'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');

test('numeric User ID 1234 is a local create, not a server row',()=>{
 // users: server identity is apiId only; username "1234" must POST
 assert.match(api,/isApi = k === "users" \? !!r\.apiId/);
 assert.doesNotMatch(api,/isApi = \/\^\\\\d\+\$\/\.test\(idKey\) \|\| \(k === "users"/);
});

test('user create failure shows English popup and restores form',()=>{
 assert.match(api,/openModal\("User was not created"/);
 assert.match(api,/The user was not saved\. Check the details and try again\./);
 assert.match(api,/Edit and Try Again/);
 assert.match(api,/set\("uf-userid", userCopy\.userId\)/);
 assert.match(api,/set\("uf-password", pw\)/);
});

test('User ID length validated before submit, easy password kept',()=>{
 assert.match(html,/User ID must be 3 to 60 characters/);
 assert.match(html,/Use any password you like/);
 assert.equal(html,appHtml);
});

test('global save failures popup, never silent toast-only',()=>{
 assert.match(api,/function saveErrorPopup\(label, e\)/);
 assert.match(api,/was not saved/);
 assert.match(api,/Nothing was saved to the database/);
 assert.match(api,/saveErrorPopup\(label, e\)/);
 assert.match(api,/saveErrorPopup\("Sale", e\)/);
 assert.match(api,/saveErrorPopup\("Role", err\)/);
 assert.doesNotMatch(api,/sync failed: /);
});
