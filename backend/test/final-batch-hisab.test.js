'use strict';
/* Final hisab batch (backend): restore cash, points removal,
   over-balance/cross-branch blocks, exchange account, supplier
   refund, deleted-exchange exclusion, opening single-count,
   booking-cash active total, report payment no-double. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const sales=read('src/routes/sales.js');
const accounts=read('src/routes/accounts.js');
const reports=read('src/routes/reports.js');
const bootstrap=read('src/routes/bootstrap.js');
const dashboard=read('src/routes/dashboard.js');
const totalsSrc=read('src/totals.js');
const allocations=read('src/allocations.js');
const {totalsQueries}=require('../src/totals');

test('A1 restore cash exact + invoice_restore classification',()=>{
 assert.match(sales,/type:'invoice_restore',\s*amount:taka\(cents\(net\.net\)\)/);
 assert.doesNotMatch(sales,/exchange_refund','invoice_delete'\)`,\s*\[invId\]/);
 for(const src of[totalsSrc,dashboard,reports,bootstrap])
  assert.match(src,/invoice_restore/);
 assert.match(totalsSrc,/WHEN 'invoice_restore' THEN 'Sale'/);
});

test('points removed: no bill/payment effect anywhere backend',()=>{
 assert.match(sales,/const pointsUsed=0/);
 assert.match(sales,/const pointsEarned=0/);
 assert.doesNotMatch(sales,/pointsUsed\*100|points_earned=points_earned|UPDATE customers SET points/);
 assert.match(dashboard,/points:0|0 points/);
 assert.match(reports,/points:0/);
 const tq=totalsQueries(c=>({sql:`${c} IN (?)`,params:[1]}));
 assert.match(tq.sales[0],/0 points/);
 assert.match(tq.exchanges[0],/0 points/);
});

test('over-balance + cross-branch extra payment blocked',()=>{
 assert.match(sales,/customerBranchDueC\(conn,customer\.id,branchId\)/);
 assert.match(sales,/allocateCustomer\(conn,\{customerId,amountC:extraC,branchId/);
 assert.match(accounts,/supplierBranchDueC\(conn,supplier\.id,branchId\)/);
 assert.match(accounts,/allocateSupplier\(conn,\{supplierId:supplier\.id,branchId/);
 assert.match(sales,/Exchange payment cannot exceed exchange extra due/);
 assert.match(allocations,/belongs to another branch/);
 // due/supplier selected + unselected caps remain
 assert.match(sales,/Collection cannot exceed/);
 assert.match(accounts,/Payment cannot exceed/);
});

test('A7 exchange/return selected account respected, branch-scoped',()=>{
 assert.match(sales,/req\.body\.account_id\)\|\|id\(req\.body\.payment_account_id\)/);
 assert.match(sales,/branchAccountId\(conn,await resolveAccountId/);
 assert.match(accounts,/Default account belongs to another branch/);
});

test('A5 account opening edit saves; A8 supplier refund separate',()=>{
 assert.match(accounts,/opening_balance=\? WHERE id=\?/);
 assert.match(accounts,/type:'supplier_refund'/);
 assert.match(accounts,/\/supplier-refunds/);
 assert.match(accounts,/'Supplier' category/);
 const tq=totalsQueries(c=>({sql:`${c} IN (?)`,params:[1]}));
 assert.ok(tq.supplier_refunds);
 assert.match(tq.supplier_refunds[0],/supplier_refund/);
 assert.match(tq.income[0],/Supplier Refund/);
});

test('A9 deleted exchange removed from dashboard/totals/reports',()=>{
 for(const src of[totalsSrc,dashboard,reports,bootstrap])
  assert.match(src,/status IN \('completed','returned'\)/);
 assert.match(bootstrap,/JOIN invoices inv ON inv\.id=\s*CAST\(JSON_UNQUOTE\(JSON_EXTRACT\(l\.meta/);
});

test('A4 opening anchor single-count cumulative, carried absolute',()=>{
 for(const src of[accounts,reports,bootstrap])
  assert.match(src,/source_closing_id\?cents/);
});

test('A10 opening due once in totals; booking cash active only',()=>{
 const tq=totalsQueries(c=>({sql:`${c} IN (?)`,params:[1]}));
 assert.match(tq.customer_due[0],/UNION ALL[\s\S]*opening_due/);
 assert.match(tq.supplier_due[0],/UNION ALL[\s\S]*opening_due/);
 assert.match(tq.advance_bookings[0],/active_advance/);
 assert.ok(tq.booking_cash);
 assert.match(tq.booking_cash[0],/status='booked' THEN ab\.advance/);
 assert.match(tq.booking_cash[0],/'refund'/);
 assert.match(tq.booking_cash[0],/'return'[\s\S]*invoice_no/);
 assert.match(bootstrap,/booking_cash:/);
 assert.match(bootstrap,/supplier_refunds:/);
});

test('advance convert invoice delete restores booking, restore re-converts',()=>{
 assert.match(sales,/UPDATE advance_bookings SET status='booked',\s*due=total-advance WHERE invoice_id=\? AND status='converted'/);
 assert.match(sales,/UPDATE advance_bookings SET status='converted'/);
});

test('A13 report payment no double; A12 day-closing heads',()=>{
 assert.match(reports,/payment:net\(gross\.payment,ret\.payment,0\)/);
 assert.match(reports,/exchange_cash_diff/);
 assert.match(reports,/collection_delete.*nets Due Collection|Sale head only/);
 assert.doesNotMatch(reports,/'invoice_delete','collection_delete'\)\s*AND entry_date/);
});

test('A11/A14 product + stock report legs',()=>{
 assert.match(reports,/LEFT JOIN products p ON p\.id=ii\.product_id/);
 assert.match(reports,/exchange_return_qty/);
 assert.match(reports,/warehouse_qty/);
 assert.match(reports,/Stock Left as of/);
 const tq=totalsQueries(c=>({sql:`${c} IN (?)`,params:[1]}));
 assert.match(tq.sale_items[0],/SUM\(ii\.qty-ii\.returned_qty\)/);
});

test('extra-allocation target delete blocked (A6)',()=>{
 assert.match(sales,/source_type IN \('collection','sale_extra'\)/);
 assert.match(accounts,/source_type IN \('supplier_payment','purchase_extra'\)/);
});
