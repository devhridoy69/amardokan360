'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('purchase top row columns top-align on same label/input baseline',()=>{
 assert.equal(html,appHtml,'index.html and app.html identical');
 // supplier meta below input must not push other columns down (was align-items:end)
 assert.match(html,/\.pur-toprow\{align-items:start!important\}/);
 assert.match(html,/\.pur-toprow \.inv-col\{min-width:0;display:flex;flex-direction:column\}/);
 assert.match(html,/\.pur-toprow \.inv-col>label\.fl\{display:block;min-height:20px;line-height:20px;margin:0 0 6px;white-space:nowrap/);
 assert.match(html,/\.pur-toprow \.inv-col \.in\{height:48px!important;min-height:48px!important;width:100%;box-sizing:border-box\}/);
 assert.match(html,/\.pur-toprow \.withplus \.plusbtn\{flex:0 0 48px;width:48px;height:48px!important/);
 // phone/due warning stays below supplier input
 assert.match(html,/\.pur-toprow \.meta\{margin-top:6px;display:flex;flex-wrap:wrap/);
 // all six columns present in order
 assert.match(html,/'<div class="pur-toprow">'\+challanCol\+invoiceCol\+dateCol\+partyCol\+barcodeCol\+productCol/);
});
