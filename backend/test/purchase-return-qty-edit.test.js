'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('purchase return qty is editable within purchased-returned and branch stock',()=>{
 assert.equal(html,appHtml,'index.html and app.html identical');
 // max = min(purchased - already returned, branch stock), shown to user
 assert.match(html,/var maxAllowed=Math\.max\(0,Math\.min\(left,stock\)\)/);
 assert.match(html,/Max return '\+num\(maxAllowed\)/);
 // clearly editable: label, select-on-focus/click, decimal inputmode, no readonly/disabled
 assert.match(html,/Return Qty<\/label><input class="in pur-ret-qty"/);
 assert.match(html,/inputmode="decimal" autocomplete="off" min="0" max="'\+maxAllowed\+'"/);
 assert.match(html,/onfocus="this\.select\(\)" onclick="this\.select\(\)" oninput="App\.purReturnQtyInput\(this\)"/);
 assert.doesNotMatch(html,/pur-ret-qty[^>]*\b(readonly|disabled)\b/);
 // inline English validation while typing and on save
 assert.match(html,/Return quantity cannot be negative for /);
 assert.match(html,/Return quantity cannot exceed "\+num\(max\)\+" for /);
 assert.match(html,/limited by branch stock/);
 assert.match(html,/Please fix the return quantity for /);
 assert.match(html,/Return quantity cannot exceed purchased minus already returned/);
 assert.match(html,/Return quantity cannot exceed branch stock/);
});

test('opening/closing cards hidden only in dashboard Today view, modules remain',()=>{
 assert.match(html,/Opening\/Closing Balance cards hidden in Dashboard Today view only/);
 assert.match(html,/if\(_preset!=="today"\)cards\.push\(\["OPENING BALANCE"/);
 assert.match(html,/\["CLOSING BALANCE","৳ "\+money\(dashBalances\(_pStart,_pEnd\)\.closing\)/);
 // modules/routes still present
 assert.match(html,/\["Opening Balance","openingbalance"\]/);
 assert.match(html,/\["Closing Balance","closingbalance"\]/);
 assert.match(html,/return card\("Opening Balance","wallet"/);
 assert.match(html,/return card\("Closing Balance","wallet"/);
});
