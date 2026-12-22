'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
function extract(name){
 const i=html.indexOf('function '+name+'(');
 assert.ok(i>=0,name+' exists');
 let depth=0,j=html.indexOf('{',i);
 for(let k=j;k<html.length;k++){
  if(html[k]==='{')depth++;
  else if(html[k]==='}'&&--depth===0)return html.slice(i,k+1);}
 throw new Error('unbalanced '+name);}
const r2=v=>Math.round(v*100)/100;
const activeShopId=()=>'all';
const cashEvents=()=>[];
const S={accounts:[]};
global.window={AD360_DASHBOARD:{
 account_opening:[{account_id:1,branch_id:1,opening:0}],
 opening_records:[{account_id:1,branch_id:1,date:'2026-12-10',delta:5000}],
 ledger_daily:[{account_id:1,branch_id:1,date:'2026-12-09',net:-1172}]}};
eval(extract('anchoredBalance')+';global.anchoredBalance=anchoredBalance');
eval(extract('dashBalances')+';global.dashBalances=dashBalances');
test('opening 5000 anchor: dashboard not 3828',()=>{
 assert.deepEqual(dashBalances('2026-12-10','2026-12-10'),
  {opening:5000,closing:5000});});
test('ledger after opening date adds on',()=>{
 window.AD360_DASHBOARD.ledger_daily.push(
  {account_id:1,branch_id:1,date:'2026-12-10',net:500},
  {account_id:1,branch_id:1,date:'2026-12-10',net:-200});
 assert.deepEqual(dashBalances('2026-12-10','2026-12-10'),
  {opening:5000,closing:5300});
 assert.deepEqual(dashBalances('2026-12-11','2026-12-11'),
  {opening:5300,closing:5300});});
test('no opening entry: base plus ledger as before',()=>{
 window.AD360_DASHBOARD.opening_records=[];
 window.AD360_DASHBOARD.account_opening[0].opening=1000;
 assert.deepEqual(dashBalances('2026-12-10','2026-12-10'),
  {opening:-172,closing:128});});
