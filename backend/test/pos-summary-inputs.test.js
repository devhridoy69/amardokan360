'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
test('POS summary inputs wider, no spin arrows, alignment kept',()=>{
 assert.equal(html,app);
 assert.match(html,/input#inv-discount,\.summary \.sumrow input#inv-payment\{flex:1 1 96px;width:auto;min-width:88px/);
 assert.match(html,/-moz-appearance:textfield;appearance:textfield/);
 assert.match(html,/::-webkit-inner-spin-button[^{]*\{-webkit-appearance:none/);
 assert.match(html,/\.summary \.sumrow \.v\{flex:0 0 auto;min-width:64px;text-align:right\}/);
 assert.match(html,/@media\(max-width:480px\)\{\.summary \.sumrow\{flex-wrap:wrap\}/);
});
test('POS Discount/Payment default blank not 0',()=>{
 assert.match(html,/id="inv-discount" type="number" value="'\+\(d\.discount\?d\.discount:""\)\+'"/);
 assert.match(html,/id="inv-payment"[^>]*value="'\+\(d\.payment\?d\.payment:""\)\+'"/);
 assert.match(html,/pay\.value=t\.enteredPayment\?Math\.round\(t\.enteredPayment\*100\)\/100:""/);
});
