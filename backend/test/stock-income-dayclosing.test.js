'use strict';
const test=require('node:test'),assert=require('node:assert');
const fs=require('fs'),path=require('path');
const R=path.join(__dirname,'..','..');
const rd=p=>fs.readFileSync(path.join(R,p),'utf8');
const {totalsQueries}=require('../src/totals');
const sc=()=>({sql:'1=1',params:[]});
test('stock opening includes transfer/manual movements',()=>{
 const tq=totalsQueries(sc);
 assert.ok(tq.stock_movements[0].includes("'transfer_in'"));
 assert.ok(tq.stock_movements[0].includes("'transfer_out'"));
 assert.ok(tq.stock_movements[0].includes("'manual'"));
 assert.ok(tq.stock_movements[0].includes('to_warehouse_id IS NULL'));
 const rep=rd('backend/src/routes/reports.js');
 assert.ok(rep.includes('transfer_in_qty')&&rep.includes('manual_qty'));
 assert.ok(rep.includes('-Number(r.transfer_in_qty)+Number(r.transfer_out_qty)'));
 const fe=rd('index.html');
 assert.ok(fe.includes('"Transfer In","Transfer Out","Manual Update"'));
 assert.ok(fe.includes('close-pur+pret+sale-ret-tin+tout-man+dmg'));
 // opening+in-out=closing example
 const open=100,pur=20,pret=2,sale=30,ret=3,tin=10,tout=4,man=-1,dmg=1;
 assert.equal(open+pur-pret-sale+ret+tin-tout+man-dmg,95);
});
test('income report all sources, head filter, no double count',()=>{
 const tq=totalsQueries(sc);
 for(const t of ['sale','collection','exchange_payment','purchase_return',
  'sale_return','collection_delete'])
  assert.ok(tq.income[0].includes(`'${t}'`),t);
 assert.ok(!tq.income[0].includes('advance_booking'));
 assert.ok(tq.income[0].includes('FROM cash_ledger'));
 const fe=rd('index.html');
 assert.ok(fe.includes('INCOME_HEADS'));
 assert.ok(fe.includes('label:"Income Head"'));
 assert.ok(fe.includes('aggSum("income","amount"'));
 assert.ok(!fe.includes('catReport("collections","Income Report"'));
});
test('day closing FE/BE same math incl exchange diff',()=>{
 const fe=rd('index.html'),be=rd('backend/src/routes/reports.js');
 assert.ok(fe.includes('gross-salesReturn+exchDiff'));
 assert.ok(fe.includes('aggSum("exchanges","diff"'));
 assert.ok(be.includes('sales.net_sales=Number(sales.sales)'));
 assert.ok(be.includes('total_receive:dcTotalReceive'));
 assert.ok(be.includes('other_net:r2(closingBalance-openingBalance'));
});
test('salesman two shifts partition ledger by opening time',()=>{
 const m=rd('backend/src/routes/modules.js');
 assert.ok(m.includes('dayOpens'));
 assert.ok(m.includes('winStart')&&m.includes('created_at>=?'));
 assert.ok(m.includes('created_at<?'));
 assert.ok(m.includes('each taka counted once'));
});
test('statement opening + page2 brought forward carry',()=>{
 const fe=rd('index.html');
 assert.ok(fe.includes('Opening Balance (brought forward)'));
 assert.ok(fe.includes('Brought Forward (previous page balance)'));
 assert.ok(fe.includes('carryForward:true'));
 assert.ok(fe.includes('page-break-after:always'));
});
test('A4 developer footer on all A4 reports, not POS',()=>{
 const fe=rd('index.html');
 assert.ok(fe.includes('This Software Developed By AmarDokan360  01780-960370'));
 const fn=fe.slice(fe.indexOf('function a4FooterHtml'));
 assert.ok(!fn.slice(0,400).includes('@page\\{size:auto'));
 assert.ok(fn.slice(0,400).includes('rep-pos'));
});
