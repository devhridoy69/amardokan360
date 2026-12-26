'use strict';
/* Critical #1 (200-record limit) + #2 (cash double / wrong date).
   Totals must come from SQL SUM/COUNT over ALL rows (bootstrap
   `totals`, grouped, no LIMIT), never from the LIMIT 200 detail
   lists. Collection / supplier payment money counts ONCE, on the
   actual payment date (cash_ledger entry_date), across receive,
   supplier payment, cash flow, statement and day closing. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const apiClient=fs.readFileSync(
 path.join(root,'frontend/public/api-client.js'),'utf8');
const bootstrap=fs.readFileSync(
 path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const {totalsQueries}=require('../src/totals');

test('totals queries: SUM/COUNT over all rows, grouped, no LIMIT',()=>{
 const sc=col=>({sql:`${col} IN (?,?)`,params:[1,2]});
 const tq=totalsQueries(sc);
 for(const key of['sales','returns','purchases','collections','expenses',
  'supplier_payments','damages','cash','sale_items','return_items',
  'purchase_items','customer_due','supplier_due','advance_bookings',
  'employees','attendance','salary_payments','payrolls','payroll_items',
  'employee_advances']){
  assert.ok(tq[key],`totals section ${key}`);
  const[sql,params]=tq[key];
  assert.doesNotMatch(sql,/LIMIT/i,`${key} must not limit totals`);
  assert.match(sql,/SUM\(|COUNT\(/,`${key} aggregates in SQL`);
  assert.match(sql,/GROUP BY/,`${key} grouped for UI filters`);
  assert.match(sql,/IN \(\?,\?\)/,`${key} branch-scoped`);
  assert.deepEqual(params,['customer_due','supplier_due'].includes(key)?[1,2,1,2]:[1,2],`${key} scope params`);}
 // actual-date dimensions
 assert.match(tq.collections[0],/collection_date/);
 assert.match(tq.supplier_payments[0],/payment_date/);
 assert.match(tq.cash[0],/cash_ledger/);
 assert.match(tq.cash[0],/entry_date/);
 assert.match(tq.cash[0],/l\.type/);
 // initial payment excludes later collection allocation (no double)
 assert.match(tq.sales[0],/initial_payment/);
 assert.match(tq.sales[0],/invoice_payments/);
 assert.match(tq.purchases[0],/initial_payment/);
 // bootstrap exposes totals, permission-gated per section
 assert.match(bootstrap,/totalsQueries\(sc\)/);
 assert.match(bootstrap,/OPT\('totals_'\+k/);
 assert.match(bootstrap,/dashboard,totals,/);
 assert.match(apiClient,/window\.AD360_TOTALS = b\.totals/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');});

/* Run the real frontend aggregate helpers extracted from app.html. */
function loadHelpers(totals){
 const start=html.indexOf('function sum(rows,k)');
 const end=html.indexOf('/* invoice-list shell */');
 assert.ok(start>0&&end>start,'helper block found');
 const ctx={window:{AD360_TOTALS:totals},
  r2:n=>Math.round((+n||0)*100)/100,
  userAllowedShops:()=>[{id:'1'},{id:'2'}],
  currentUser:()=>({role:'Admin'}),
  activeShopId:()=>'all',
  monthStart:()=>'2026-12-01',today:()=>'2026-12-24'};
 vm.createContext(ctx);
 vm.runInContext(html.slice(start,end),ctx);
 return ctx;}

test('>200 records: dashboard/report totals sum every aggregate row',()=>{
 // 250 invoices on one day, grouped by customer: detail list would
 // keep only latest 200, aggregate count/total must keep all 250.
 const sales=[];
 for(let i=0;i<250;i++)sales.push({date:'2026-12-24',branch_id:1,
  customer:'C'+i,user:'Admin',count:1,total_bill:100,payment:40,due:60,
  line_total:100,profit:30,qty:2,initial_payment:40});
 const ctx=loadHelpers({sales,
  collections:[{date:'2026-12-24',branch_id:1,customer:'C0',amount:5000,count:80}],
  customer_due:[{customer:'C0',branch_id:1,due:15000,count:250}],
  employees:[{branch_id:1,status:'active',count:260,salary:260000}],
  payrolls:[{branch_id:1,month:'2026-12',cycle:'Monthly',status:'draft',
   count:1,net:300000,paid:100000}]});
 assert.equal(ctx.aggSum('sales','total_bill',
  {start:'2026-12-24',end:'2026-12-24'}),25000);
 assert.equal(ctx.aggSum('sales','count',
  {start:'2026-12-24',end:'2026-12-24'}),250);
 assert.equal(ctx.aggSum('sales','due',{}),15000);
 assert.equal(ctx.aggSum('collections','amount',{}),5000);
 assert.equal(ctx.aggSum('customer_due','due',{branch:'1'}),15000);
 assert.equal(ctx.aggSum('customer_due','due',{branch:'2'}),0);
 assert.equal(ctx.aggSum('employees','count',{}),260);
 assert.equal(ctx.aggSum('payrolls','net',{}),300000);});

test('cash: yesterday due sale, today collection counted once today',()=>{
 // Sale yesterday 1000 due (no cash), collection today 1000.
 // Ledger: only collection row today. Receive yesterday 0, today
 // 1000 once — not 1000 yesterday (synthetic payment) + 1000 today.
 const ctx=loadHelpers({cash:[
  {date:'2026-12-24',branch_id:1,account:'Cash',type:'collection',
   count:1,credit:1000,debit:0,net:1000}]});
 assert.equal(ctx.cashAgg('2026-12-23','2026-12-23',undefined,
  ctx.CASH_RECEIVE_TYPES),0);
 assert.equal(ctx.cashAgg('2026-12-24','2026-12-24',undefined,
  ctx.CASH_RECEIVE_TYPES),1000);
 assert.equal(ctx.cashAgg('2026-12-23','2026-12-24',undefined,
  ctx.CASH_RECEIVE_TYPES),1000);
 assert.equal(ctx.cashFlowAgg('2026-12-23','2026-12-23'),0);
 assert.equal(ctx.cashFlowAgg('2026-12-24','2026-12-24'),1000);
 // frontend cash events come from ledger groups in server mode
 assert.match(html,/var cash=aggRows\("cash"\)/);
 assert.match(html,/collection:"Collection"/);});

test('cash: yesterday purchase due, today supplier pay counted once today',()=>{
 const ctx=loadHelpers({cash:[
  {date:'2026-12-24',branch_id:1,account:'Cash',type:'supplier_payment',
   count:1,credit:0,debit:700,net:-700}]});
 const sup=(a,b)=>-ctx.cashAgg(a,b,undefined,ctx.CASH_SUPPLIER_TYPES)+0; const _supOld=(a,b)=>-ctx.cashAgg(a,b,undefined,ctx.CASH_SUPPLIER_TYPES);
 assert.equal(sup('2026-12-23','2026-12-23'),0);
 assert.equal(sup('2026-12-24','2026-12-24'),700);
 assert.equal(sup('2026-12-23','2026-12-24'),700);
 // purchase isolation: supplier payment never in cash flow
 assert.equal(ctx.cashFlowAgg('2026-12-24','2026-12-24'),0);
 // demo-mode events: supplier allocation excluded from purchase
 // payment, full supplier payment event on its own date
 assert.match(html,/if\(h\.spId\)return;/);
 assert.match(html,/"Supplier Payment",r\.supplier,r\.account,r\.shopId,r\.amount,0/);});

test('backend dashboard/day-closing received+paid from ledger actual date',()=>{
 const dash=fs.readFileSync(path.join(root,'backend/src/routes/dashboard.js'),'utf8');
 const reports=fs.readFileSync(path.join(root,'backend/src/routes/reports.js'),'utf8');
 for(const src of[dash,reports]){
  assert.match(src,/type IN \('sale','collection','exchange_payment'/);
  assert.match(src,/entry_date/);}
 assert.match(bootstrap,/\['sale','collection',/);
 assert.match(bootstrap,/cashReceive/);
 assert.match(dash,/received:dc\('receive'\)\?Number\(cashRecv\.total\):0/);
 assert.match(reports,/sales\.received=Number\(cashRecv\.total\)/);
 assert.match(reports,/purchase\.paid=Number\(cashPaid\.total\)/);});

test('frontend totals consume aggregates, not limited lists',()=>{
 for(const pat of[/aggSum\("sales","total_bill"/,/aggSum\("purchases","total_bill"/,
  /aggSum\("collections","amount"/,/aggSum\("supplier_payments","amount"/,
  /aggSum\("expenses","amount"/,/aggSum\("customer_due","due"/,
  /aggSum\("supplier_due","due"/,/aggSum\("employees","count"/,
  /aggSum\("attendance","count"/,/aggSum\("payrolls","net"/,
  /aggSum\("salary_payments","amount"/,/cashAgg\(/])
  assert.match(html,pat,String(pat));
 // customer/supplier due: full server due + local delta
 assert.match(html,/cust\.previousDue!=null&&baseVal!=null/);
 assert.match(html,/sup\.previousDue!=null&&baseVal!=null/);
 assert.match(apiClient,/window\.AD360_DUE_BASE = dueBase/);});
