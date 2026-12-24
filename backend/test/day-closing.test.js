'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
const appHtml=fs.readFileSync(
 path.join(__dirname,'../../frontend/public/app.html'),'utf8');
function extractFn(name){
 const i=html.indexOf('function '+name+'(');
 assert.ok(i>=0,name+' exists');
 let depth=0;const j=html.indexOf('{',i);
 for(let k=j;k<html.length;k++){
  if(html[k]==='{')depth++;
  else if(html[k]==='}'&&--depth===0)return html.slice(i,k+1);}
 throw new Error('unbalanced '+name);}
const r2=v=>Math.round((+v||0)*100)/100;
const sum=(rows,k)=>rows.reduce((a,r)=>a+(+r[k]||0),0);
const money=v=>Number(v||0).toFixed(2);
const esc=v=>String(v==null?'':v);
const today=()=>'2026-12-10';
const fmtDate=d=>d;
const activeShopId=()=>'all';
const operatingShopId=()=>'1';
const shopName=id=>String(id)==='1'?'Branch 1':'Branch '+id;
const userAllowedShops=()=>[{id:'1',name:'Branch 1'},{id:'2',name:'Branch 2'}];
const payHist=r=>r.payments||[];
const customerDue=()=>300;
const supplierDue=()=>400;
const dashBalances=()=>({opening:0,closing:0});
// No server totals in this extracted harness: aggregate helpers
// return null so day closing falls back to local rows.
const aggRows=()=>null;const aggSum=()=>null;const cashAgg=()=>null;
const CASH_PURCHASE_TYPES=[];
const S={
 invoices:[{shopId:'1',date:'2026-12-10',totalBill:1000,payment:700,due:300,
   payments:[{date:'2026-12-10',amount:700}]},
  {shopId:'2',date:'2026-12-10',totalBill:9999,payment:9999,due:0,
   payments:[{date:'2026-12-10',amount:9999}]}],
 returns:[],collections:[{shopId:'1',date:'2026-12-10',amount:100}],
 purchases:[{shopId:'1',date:'2026-12-10',
   payments:[{date:'2026-12-10',amount:100}]}],
 supplierPayments:[],expenses:[{shopId:'1',date:'2026-12-10',amount:200}],
 staffPayments:[{shopId:'1',date:'2026-12-10',amount:999}],
 customers:[{shopId:'1',name:'Cust'}],suppliers:[{shopId:'1',name:'Sup'}],
 closingBalances:[{shopId:'1',date:'2026-12-10',periodType:'day',
   physical:5450,status:'locked',reason:'Cash short'}]};
const modArr=k=>S[k]||[];
global.window={AD360_DASHBOARD:{
 account_opening:[{account_id:1,branch_id:1,opening:0}],
 opening_records:[{account_id:1,branch_id:1,date:'2026-12-10',delta:5000}],
 ledger_daily:[{account_id:1,branch_id:1,date:'2026-12-09',net:-1172},
  {account_id:1,branch_id:1,date:'2026-12-10',net:500}]}};
eval(extractFn('anchoredBalance')+';global.anchoredBalance=anchoredBalance');
const start=html.indexOf('REPORTS.dailyclosing=');
const end=html.indexOf('\nfunction stockReportShops',start);
assert.ok(start>=0&&end>start,'dailyclosing block exists');
const REPORTS={};
eval(html.slice(start,end));
const cfg=REPORTS.dailyclosing;
test('day closing report: print options + date/branch filters',()=>{
 assert.equal(cfg.title,'Day Closing Report');
 assert.equal(cfg.printOpts,true);
 assert.deepEqual(cfg.filters.map(f=>f.k),['__start','branch']);
 assert.match(cfg.subHead({__start:'2026-12-10',branch:'1'}),
  /Branch: Branch 1/);});
test('opening 5000 anchor, closing 5500, salary HRM-only excluded',()=>{
 const out=cfg.rows({__start:'2026-12-10',branch:'1'});
 const m=Object.fromEntries(out.raw);
 assert.equal(m['Opening Balance'],5000);
 assert.equal(m['Gross Sales'],1000);
 assert.equal(m['Sales Receive'],700);
 assert.equal(m['Due Collection'],100);
 assert.equal(m['Total Receive'],800);
 assert.equal(m['Purchase / Supplier Payment'],100);
 assert.equal(m['Total Expense'],200);
 assert.equal(m['Total Payment'],300);
 assert.equal(m['Other In/Out (net)'],0);
 assert.equal(m['Salary Paid (HRM only)'],999);
 assert.equal(m['New Due (today)'],300);
 assert.equal(m['Total Customer Due'],300);
 assert.equal(m['Total Supplier Due'],400);
 assert.equal(m['Closing Balance'],5500);
 assert.equal(m['Opening Balance']+m['Total Receive']
  -m['Total Payment']+m['Other In/Out (net)'],m['Closing Balance']);
 assert.equal(m['Physical Cash (counted)'],5450);
 assert.equal(m['Difference'],-50);
 assert.equal(m['Closing Status'],'Locked');
 assert.equal(m['Difference Reason'],'Cash short');
 assert.ok(out.rows.some(r=>String(r.cells[1]).includes('Short')));});
test('index.html and app.html identical',()=>{
 assert.equal(html,appHtml);});
