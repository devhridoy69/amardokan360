'use strict';
/* Purchase Requisition save -> below history -> refresh/relogin.
   Root cause was bootstrap never sending purchase_requisitions, while
   reqSave assumed the post-save refresh would bring the saved row back. */
const test=require('node:test');const assert=require('node:assert');
const fs=require('fs');const path=require('path');
const read=p=>fs.readFileSync(path.join(__dirname,'../..',p),'utf8');

test('bootstrap sends requisitions + items, permission/branch scoped',()=>{
 const b=read('backend/src/routes/bootstrap.js');
 assert.match(b,/OPT\('purchase_requisitions',view\('purchaserequisition'\)/);
 assert.match(b,/FROM purchase_requisitions r JOIN branches b/);
 assert.match(b,/OPT\('purchase_requisition_items'/);
 assert.match(b,/FROM purchase_requisition_items pri/);
 assert.match(b,/attach\(purchaseRequisitions,purchaseRequisitionItems,'requisition_id'\)/);
 assert.match(b,/purchase_requisitions:purchaseRequisitions/);
 // Dhaka business date, so a just-saved row is inside Today's filter
 assert.match(b,/COALESCE\(r\.requisition_date,DATE\(r\.created_at\)\)/);
});

test('save stores Dhaka date + exact manual amount, isolated money',()=>{
 const m=read('backend/src/routes/modules.js');
 const sec=m.slice(m.indexOf('Purchase Requisition (totally separate)'),
  m.indexOf('Quotation Bill (More Features'));
 assert.match(sec,/const requisitionDate=today\(\)/);
 assert.match(sec,/requisition_date,note,total_estimated,created_by/);
 assert.match(sec,/const rawAmount=it\.amount\?\?it\.line_total/);
 assert.match(sec,/cur\.line_total_cents\+=lineC/);
 assert.ok(!sec.includes('cash_ledger'),'no cash ledger');
 assert.ok(!sec.includes('branch_stock'),'no stock movement');
 assert.ok(!sec.includes('supplier_payments'),'no supplier due/payment');
 const mig=read('database/migrations/2026-12-28-purchase-requisition.sql');
 assert.match(mig,/CREATE TABLE IF NOT EXISTS purchase_requisitions/);
 assert.match(mig,/CREATE TABLE IF NOT EXISTS purchase_requisition_items/);
 assert.match(mig,/ADD COLUMN IF NOT EXISTS requisition_date DATE NULL/);
});

test('frontend: saved row enters history at once, print/reprint kept',()=>{
 const h=read('index.html');
 assert.equal(h,read('frontend/public/app.html'),'index = app.html');
 assert.match(h,/amount:\+i\.amount\|\|0,line_total:\+i\.amount\|\|0/);
 assert.match(h,/S\.purchaseRequisitions\.unshift\(saved\)/);
 assert.match(h,/hu\.start=today\(\);hu\.end=today\(\)/);
 assert.match(h,/Requisition History/);
 assert.match(h,/App\.reqPrint=function\(id,pos\)/);
 assert.match(h,/printHtml\(reqPrintHtml\(saved,printMode==="pos"\),true\)/);
 const api=read('frontend/public/api-client.js');
 assert.match(api,/b\.purchase_requisitions \|\| b\.purchaseRequisitions/);
});
