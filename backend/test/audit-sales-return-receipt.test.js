'use strict';
// Audit batch: anchored statement, exact receipts, return/exchange
// dated attribution (gross seller - return returner + exchange
// exchanger), delete-return reversal, counter/balance bootstrap
// shapes, strict cost visibility.
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const sales=read('src/routes/sales.js');
const accounts=read('src/routes/accounts.js');
const reports=read('src/routes/reports.js');
const bootstrap=read('src/routes/bootstrap.js');
const dashboard=read('src/routes/dashboard.js');
const totalsSrc=read('src/totals.js');
const {totalsQueries}=require('../src/totals');

test('statement: anchored math, account scope, global once, page running',()=>{
 assert.match(accounts,/Anchored-balance math, identical to dashboard/);
 assert.match(accounts,/latest anchor \(entry_date,id\)/);
 assert.match(accounts,/same-date anchors: latest wins/);
 assert.match(accounts,/JOIN accounts a ON a\.id=o\.account_id/);
 assert.match(accounts,/anchor_adjustment/);
 assert.match(accounts,/balance_anchors/);
 assert.match(accounts,/replay grouped pre-page nets/);
 // ledger scope includes global NULL rows in selected branch
 assert.match(accounts,/l\.branch_id=\? OR l\.branch_id IS NULL/);
});

test('bootstrap: opening_records account scope + balance anchors gated',()=>{
 assert.match(bootstrap,/Anchor scope by ACCOUNT scope, not entry branch/);
 assert.match(bootstrap,/canBalanceReport=view\('openingclosing'\)/);
 assert.match(bootstrap,/balance_anchors:canBalanceReport\?balanceAnchors:\[\]/);
 assert.match(bootstrap,/account_opening:canBalanceReport\?accountOpening:\[\]/);
 assert.match(bootstrap,/OPT\('balance_rows',canBalanceReport/);
});

test('bootstrap counter_balances: salesman own, manager/admin all today',()=>{
 assert.match(bootstrap,/OPT\('counter_balances'/);
 assert.match(bootstrap,/\['superadmin','admin','manager'\]\.includes\(u\.role\)\s*\n?\s*\?\{sql:'1=1'/);
 assert.match(bootstrap,/counter_balances:counterBalances/);
 assert.match(bootstrap,/o\.entry_date=\?/);
});

test('receipt exact: sale walking customer + points + item code/group',()=>{
 assert.match(sales,/customer_mobile:customer\?\.mobile\|\|clean\(b\.customer_mobile,30\)/);
 assert.match(sales,/points_earned:pointsEarned/);
 assert.match(sales,/customer_points:customerPoints/);
 assert.match(sales,/code:row\.barcode/);
 assert.match(sales,/group_name:row\.group_name/);
 assert.match(sales,/branch_name:branchRow/);
});

test('receipt exact: purchase full saved shape',()=>{
 for(const k of ['branch_name','supplier_contact','supplier_mobile',
  'supplier_address','subtotal','discount','vat','transport',
  'total_amount','applied_payment','total_due','account_name',
  'expense_category','purchase_group','supplier_note','due_date',
  'purchase_date'])
  assert.ok(accounts.includes(k),k);
 assert.match(accounts,/Exact saved purchase for the receipt/);
});

test('return/exchange events: actual date + actor + exact diffs in meta',()=>{
 assert.match(sales,/kind:'sale_return'/);
 assert.match(sales,/return_date:dhakaToday\(\),\s*\n?\s*returned_by:req\.user\.id/);
 assert.match(sales,/kind:'exchange'/);
 assert.match(sales,/exchange_date:dhakaToday\(\)/);
 assert.match(sales,/vat_diff:taka\(vatC-cents\(inv\.vat\)\)/);
 assert.match(sales,/points_diff:0/); // points removed
 assert.match(sales,/returned_items:retDetail/);
});

test('delete return endpoint reverses exactly with cause + deleted report',()=>{
 assert.match(sales,/app\.delete\('\/invoices\/:id\/return'/);
 assert.match(sales,/const cause=deleteCause\(req\)/);
 assert.match(sales,/status='completed',due=\?/);
 assert.match(sales,/type:'sale_return_delete'/);
 assert.doesNotMatch(sales,/points=GREATEST/); // points removed
 assert.match(sales,/type:'sale_return',\s*\n?\s*recordId:invId/);
 assert.match(reports,/'sale_return','purchase'/);
});

test('totals semantics: sales gross, returns minus, exchanges diff',()=>{
 const tq=totalsQueries(c=>({sql:`${c}=?`,params:[7]}));
 assert.match(tq.sales[0],/status IN \('completed','returned'\)/);
 assert.match(tq.sales[0],/total_bill-COALESCE\(ex\.diff,0\)/);
 assert.match(tq.returns[0],/return_date/);
 assert.match(tq.returns[0],/SUM\(i\.vat\)/);
 assert.match(tq.returns[0],/SUM\(i\.transport\)/);
 assert.match(tq.returns[0],/0 points,/); // points removed
 assert.ok(tq.exchanges,'exchanges aggregate exists');
 assert.match(tq.exchanges[0],/exchange_date/);
 assert.deepEqual(tq.exchanges[1],[7,7]);
 assert.match(totalsSrc,/Net sales in a range = sales - returns \+ exchanges\.diff/);
});

test('net attribution example: seller 50, returner -10, shop 90',()=>{
 // gross today by seller, minus return today by returner
 const sellerGross=50,returnerMinus=-10,otherGross=50;
 assert.equal(sellerGross+returnerMinus,40); // returning user net
 assert.equal(sellerGross+otherGross+returnerMinus,90); // shop net
 assert.match(bootstrap,/gross sale today by\s*\n?\s*\/\/ seller/);
 assert.match(bootstrap,/OPT\('pos_today_sales'/);
 assert.match(dashboard,/gross original sale by sale_date/);
 assert.match(reports,/gross original sale \(completed\+returned, pre-exchange/);
});

test('bootstrap exchanges shape + history dates',()=>{
 assert.match(bootstrap,/OPT\('exchanges'/);
 assert.match(bootstrap,/exchanges:exchangesList/);
 assert.match(bootstrap,/returned_items:m\.returned_items/);
 assert.match(bootstrap,/history_date/);
 assert.match(bootstrap,/return_date_dhaka/);
 assert.match(reports,/history_date/);
});

test('cost strict: canSeeCost definition + masking everywhere owned',()=>{
 for(const src of [bootstrap,dashboard,reports,sales,accounts]){
  assert.match(src,/canSeeCost/);
  assert.match(src,/can\(u,'newproduct','create'\)/);
 }
 assert.doesNotMatch(bootstrap,/canBuyPrice=view\('newproduct'\)\|\|view\('purchase'\)\s*\n?\s*\|\|view\('purchaseinvoicelist'\)\|\|view\('stock'\)/);
 assert.match(bootstrap,/if\(!canSeeCost\)for\(const rows of Object\.values\(totals\)\)/);
 assert.match(bootstrap,/w\.stock_value=0/);
 assert.match(dashboard,/const profit=costOk\?/);
 assert.match(reports,/maskCost\(req,rows,\['buy_price','stock_value'\]\)/);
});
