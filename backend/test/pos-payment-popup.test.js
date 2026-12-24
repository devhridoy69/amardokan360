'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const sales=fs.readFileSync(path.join(root,'backend/src/routes/sales.js'),'utf8');

test('overpayment shows accurate popup with amounts before save',()=>{
 assert.match(html,/t\.enteredPayment>t\.bill\+t\.prevDue\+0\.004/);
 assert.match(html,/posValidationPopup\("Payment is too much"/);
 assert.match(html,/\["Total Bill","৳"\+money\(t\.bill\)\]/);
 assert.match(html,/\["Previous Due","৳"\+money\(t\.prevDue\)\]/);
 assert.match(html,/\["Maximum Payment","৳"\+money\(t\.bill\+t\.prevDue\)\]/);
 assert.match(html,/\["Extra Amount","৳"\+money\(t\.enteredPayment-t\.bill-t\.prevDue\)\]/);
 assert.doesNotMatch(html,/toast\("Payment cannot exceed Total Bill/);
});

test('popup is Esc-dismissible and returns focus to payment for correction',()=>{
 assert.match(html,/function posValidationPopup\(title,lines,focusId,msg\)/);
 assert.match(html,/false,\{dismissible:true\}\)/);
 assert.match(html,/Press <b>Esc<\/b> to close this message/);
 assert.match(html,/MODAL_FOCUS_ID=focusId\|\|"inv-payment"/);
 assert.match(html,/if\(e\.key==="Escape"&&overlay&&overlay\.classList\.contains\("open"\)\)\{if\(MODAL_DISMISSIBLE\)closeModal\(\)/);
 assert.match(html,/The sale was not saved\. Correct the amount and save again\./);
});

test('invalid price/payment also popup, backend reason carries amounts',()=>{
 assert.match(html,/posValidationPopup\("Price is too low"/);
 assert.match(html,/posValidationPopup\("Discount is too high"/);
 assert.match(html,/posValidationPopup\("Receive amount is less"/);
 assert.match(sales,/Payment is too much: entered/);
 assert.match(sales,/Correct the payment and save again/);
 assert.doesNotMatch(sales,/throw bad\('Payment cannot exceed Total Bill \+ Previous Due'\)/);
 assert.equal(html,appHtml);
});
