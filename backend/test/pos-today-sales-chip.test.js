'use strict';
// POS header Today Sales chip: own sales today in branch only.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const bootstrap=fs.readFileSync(
 path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const apiClient=fs.readFileSync(
 path.join(root,'frontend/public/api-client.js'),'utf8');

test('chip beside Opening Balance, sale form only',()=>{
 assert.equal(html,appHtml,'index.html and app.html identical');
 assert.match(html,
  /sale\?posOpeningChipHtml\(d\.shopId\)\+posSalesChipHtml\(d\.shopId\):""/);
 assert.match(html,/id="pos-sales-chip"/);
 assert.match(html,/Today Sales: ৳'\+money\(posOwnTodaySales\(shopId\)\)/);
 assert.match(html,/Your total sales today in this branch/);
});

test('own today branch net: sale, return, exchange; others excluded',()=>{
 const start=html.indexOf('function posMineRow');
 const end=html.indexOf('function renderInvForm');
 assert.ok(start>0&&end>start);
 const code=html.slice(start,end);
 const me={id:'u1',userId:'1234',apiId:7,name:'Sales Man'};
 const ctx={
  window:{},
  currentUser:()=>me,
  today:()=>'2026-12-24',
  r2:n=>Math.round(n*100)/100,
  money:n=>String(n),ic:()=>'',esc:s=>s,
  S:{
   invoices:[
    {date:'2026-12-24',shopId:'1',userId:'1234',totalBill:1000},
    {date:'2026-12-24',shopId:'1',userId:'9999',totalBill:5000},
    {date:'2026-12-24',shopId:'2',userId:'1234',totalBill:700},
    {date:'2026-12-23',shopId:'1',userId:'1234',totalBill:300},
    {date:'2026-12-24',shopId:'1',createdById:7,totalBill:200}],
   returns:[
    {date:'2026-12-20',returnDate:'2026-12-24',shopId:'1',
     returnedById:7,totalBill:150},
    {date:'2026-12-20',returnDate:'2026-12-24',shopId:'1',
     returnedById:8,totalBill:999}],
   exchanges:[
    {date:'2026-12-24',invoiceDate:'2026-12-20',shopId:'1',
     userId:'1234',diff:50},
    {date:'2026-12-24',invoiceDate:'2026-12-24',shopId:'1',
     userId:'1234',diff:999}]}};
 vm.createContext(ctx);
 vm.runInContext(code,ctx);
 // 1000+200 own today branch1 -150 old return +50 old exchange diff
 assert.equal(ctx.posOwnTodaySales('1'),1100);
 assert.equal(ctx.posOwnTodaySales('2'),700);
 // POS-only server aggregate fallback
 ctx.window.AD360_POS_TODAY_SALES=[
  {branchId:'1',total:4321,date:'2026-12-24'}];
 ctx.window.AD360_INVOICES_LOADED=false;
 assert.equal(ctx.posOwnTodaySales('1'),4321);
});

test('bootstrap aggregate own only, POS permission enough',()=>{
 assert.match(bootstrap,
  /OPT\('pos_today_sales',view\('newinvoice'\)/);
 assert.match(bootstrap,/i\.created_by=\?/);
 assert.match(bootstrap,/i\.returned_by=\?/);
 assert.match(bootstrap,/pos_today_sales:posTodaySales/);
 assert.match(apiClient,/AD360_POS_TODAY_SALES/);
 assert.match(apiClient,/\/api\/bootstrap\?today=/);
});
