'use strict';
/* Audit fixes 14/15/19/20 (modules.js): Opening Balance Previous Due
   gate, payroll payment delete sync, advance convert counter/shift
   double-count, joined counter opening/closing list.
   Behaviour against real MariaDB belongs in test/integration.js;
   here: pure helper checks + route/SQL markers in existing style. */
process.env.JWT_SECRET=process.env.JWT_SECRET
 ||'audit-modules-2-test-secret-0123456789abcdef';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const modules=fs.readFileSync(
 path.join(root,'backend/src/routes/modules.js'),'utf8');
const {openingDueChange}=require('../src/due-adjustment');
const {pool}=require('../src/db');
test.after(async()=>{await pool.end();});
const slice=(from,to)=>{const a=modules.indexOf(from);
 assert.ok(a>=0,'marker: '+from);
 const b=to?modules.indexOf(to,a+from.length):modules.length;
 assert.ok(b>a,'end marker: '+to);return modules.slice(a,b);};

test('14 helper: Previous Due change is Admin + written cause only',()=>{
 const mgr={user:{role:'manager'},body:{adjustment_cause:'fix'}};
 assert.throws(()=>openingDueChange(mgr,100,50,'Customer'),
  e=>e.status===403&&/ask Admin for an adjustment with cause/.test(e.message));
 assert.throws(()=>openingDueChange(
  {user:{role:'admin',permissions:{openingdue:['view','edit']}},body:{}},100,50,'Supplier'),
  e=>e.status===400&&/Adjustment Cause is required/.test(e.message));
 assert.deepEqual(openingDueChange(
  {user:{role:'admin',permissions:{openingdue:['view','edit']}},body:{adjustment_cause:'old entry fix'}},
  100,50,'Customer'),
  {oldC:10000,newC:5000,oldDue:100,newDue:50,cause:'old entry fix'});
 // No movement = no gate (note-only edit, same amount re-save).
 assert.equal(openingDueChange(mgr,100,100,'Customer'),null);
 assert.equal(openingDueChange(mgr,100,undefined,'Customer'),null);
});

test('14 opening due entries gated + audited on create/edit/delete',()=>{
 assert.ok(modules.includes(
  "const {openingDueChange,recordDueAdjustment}=require('../due-adjustment');"));
 const gate=slice('async function obDueAdjustments','async function obValidate');
 // Net delta per party, party row locked, audit row in same tx.
 assert.ok(gate.includes('agg.deltaC+=deltaC'));
 assert.ok(gate.includes("can(req.user,'openingdue','edit')"));
 assert.ok(gate.includes('Opening Due permission is required'));
 assert.ok(gate.includes('FROM ${table} WHERE id=? FOR UPDATE'));
 assert.ok(gate.includes('openingDueChange('));
 assert.ok(gate.includes('await recordDueAdjustment(conn,req,'));
 assert.ok(gate.includes('adjustment_cause'));
 // Non-moving entries stay untouched.
 assert.ok(gate.includes('if(!moving.length)return[];'));
 // Body schema accepts adjustment_cause (+ delete cause).
 assert.ok(modules.includes(
  "adjustment_cause:{type:['string','null'],maxLength:500}"));
 const create=slice("app.post('/opening-balances'",
  "app.put('/opening-balances/:id'");
 assert.ok(create.includes('schema:{body:obBody}'));
 assert.ok(create.includes('obDueAdjustments(conn,req,[{v,sign:1}])'));
 assert.ok(create.indexOf('obDueAdjustments')
  <create.indexOf('await obApply(conn,v,1)'),'gate before apply');
 const edit=slice("app.put('/opening-balances/:id'",
  "app.delete('/opening-balances/:id'");
 assert.ok(edit.includes('schema:{body:obBody}'));
 assert.ok(edit.includes('[{v:cur,sign:-1},{v,sign:1}]'),
  'edit gates reverse-old + apply-new net');
 assert.ok(edit.indexOf('obDueAdjustments')
  <edit.indexOf('await obApply(conn,cur,-1)'),'gate before reverse');
 const del=slice("app.delete('/opening-balances/:id'",
  'function closePeriod');
 assert.ok(del.includes('schema:{body:obBody}'));
 assert.ok(del.includes('obDueAdjustments(conn,req,[{v:cur,sign:-1}],cause)'),
  'delete gates reversal, adjustment_cause with cause fallback');
 assert.ok(del.indexOf('obDueAdjustments')
  <del.indexOf('await obApply(conn,cur,-1)'),'gate before reverse');
});

test('15 payroll pay records advance allocations per advance',()=>{
 const pay=slice("app.post('/payroll-items/:id/pay'",
  "app.get('/hrm/summary'");
 assert.ok(pay.includes('INSERT INTO payroll_advance_allocations'));
 assert.ok(pay.includes(
  '(salary_payment_id,payroll_item_id,employee_advance_id,amount)'));
 assert.ok(pay.includes('[r.insertId,iid,a.id,taka(takeC)]'));
 // Breakdown recovered only grows by what was actually recovered.
 assert.ok(pay.includes('recoveredC+=takeC'));
 assert.ok(pay.includes(
  'bd.advance_recovered=taka(cents(bd.advance_recovered||0)+recoveredC)'));
});

test('15 salary payment delete resyncs item/payroll/advances in one tx',()=>{
 const del=slice("app.delete('/salary-payments/:id'",
  '// ---------- Cashier shifts ----------');
 // Item + payroll locked, amount validated against paid_amount.
 assert.ok(del.includes('FROM payroll_items i JOIN payrolls p'));
 assert.ok(del.includes('WHERE i.id=? FOR UPDATE'));
 assert.ok(del.includes('if(amountC>paidC)throw bad('));
 assert.ok(del.includes('const newPaidC=paidC-amountC;'));
 // Status pending/partial/paid from remaining paid vs net.
 assert.ok(del.includes("const itemStatus=newPaidC<=0?'pending'"));
 assert.ok(del.includes("newPaidC>=cents(it.net)?'paid':'partial'"));
 // Method/ref/date restored from latest remaining payment or null.
 assert.ok(del.includes('ORDER BY payment_date DESC,id DESC LIMIT 1'));
 assert.ok(del.includes('latest?latest.payment_method:null'));
 assert.ok(del.includes('latest?latest.transaction_ref:null'));
 assert.ok(del.includes(
  "latest?String(latest.payment_date).slice(0,10):null"));
 // Totals recalculated; paid payroll reopens to locked.
 assert.ok(del.includes('await payrollTotals(conn,it.payroll_id);'));
 assert.ok(del.includes("UPDATE payrolls SET status='locked'"));
 // Exact allocation reversal, then allocation rows removed.
 assert.ok(del.includes('FROM payroll_advance_allocations'));
 assert.ok(del.includes('WHERE salary_payment_id=? ORDER BY id FOR UPDATE'));
 assert.ok(del.includes('DELETE FROM payroll_advance_allocations'));
 assert.ok(del.includes("advPaidC>=cents(adv.amount)?'closed':'active'"));
 // Legacy fallback: recovered vs min(remaining paid, installment),
 // capped by recovered and by this payment amount.
 assert.ok(del.includes('cents(bd.advance_installment||0)'));
 assert.ok(del.includes(
  'recoveredC-Math.min(newPaidC,installmentC)'));
 assert.ok(del.includes('Math.min(recoveredC,amountC,'));
 assert.ok(del.includes('bd.advance_recovered=taka(Math.max(0,'));
 // HRM isolation: no supershop ledger/expense/account movement.
 assert.ok(!del.includes('cash_ledger'));
 assert.ok(!del.includes('INSERT INTO expenses'));
 assert.ok(!/ledger\(conn/.test(del));
});

test('19 advance booking_date + counter/shift prior-advance exclusion',()=>{
 const create=slice("app.post('/advance-bookings'",
  "app.post('/advance-bookings/:id/convert'");
 assert.ok(create.includes('const bookingDate=today();'));
 assert.ok(create.includes('delivery_date,booking_date,status'));
 assert.ok(create.includes('booking_date:bookingDate'));
 // Convert still posts the full payment to the sale ledger.
 const convert=slice("app.post('/advance-bookings/:id/convert'",
  "app.post('/advance-bookings/:id/cancel'");
 assert.ok(convert.includes("type:'sale'"));
 assert.ok(convert.includes('amount:taka(paymentC)'));
 // Counter closing excludes prior-day / other-user advance portion.
 const counter=slice('async function counterCompute',
  'async function closeValidate');
 assert.ok(counter.includes('JOIN advance_bookings ab ON ab.invoice_id=l.ref_id'));
 assert.ok(counter.includes(
  'COALESCE(ab.booking_date,DATE(ab.created_at))<l.entry_date'));
 assert.ok(counter.includes('ab.created_by IS NULL OR ab.created_by<>?'));
 assert.ok(counter.includes('SUM(LEAST(ab.advance,l.amount))'));
 assert.ok(counter.includes('Math.min(cents(advRow&&advRow.amt),'));
 assert.ok(counter.includes('Math.max(0,salesC)'),'capped >= 0');
 assert.ok(counter.includes('salesC-=priorAdvanceExcludedC;'));
 assert.ok(counter.includes(
  'prior_advance_excluded:taka(priorAdvanceExcludedC)'));
 // Cashier shift list sums + shift close exclude the same portion.
 const shifts=slice('// ---------- Cashier shifts ----------',
  '// ---------- HRM:');
 assert.ok(shifts.includes('prior_advance_excluded'));
 assert.ok(shifts.includes(
  'COALESCE(ab.booking_date,DATE(ab.created_at))<l.entry_date'));
 assert.ok(shifts.includes('ab.created_by<>s.user_id'));
 assert.ok(shifts.includes('GREATEST(0,${shiftSalesSum})'),
  'shift exclusion capped at sales');
 assert.ok(shifts.includes('const excludedC=Math.min('));
 assert.ok(shifts.includes('const ledgerC=cents(sum.total)-excludedC;'));
 assert.ok(shifts.includes('prior_advance_excluded:taka(excludedC)'));
});

test('20 counter-list: joined opening/closing, boss all, salesman own',()=>{
 const list=slice("app.get('/opening-balances/counter-list'",
  "app.post('/opening-balances'");
 assert.ok(list.includes("requirePerm('openingbalance','view')"));
 assert.ok(list.includes("branchScope(req,'o.branch_id')"));
 assert.ok(list.includes("counterOpeningSql('o')"));
 // Salesman forced to own rows server-side; boss may filter.
 assert.ok(list.includes(
  "if(!isBoss(req)){where.push('o.salesman_user_id=?');args.push(req.user.id);}"));
 // Closing joined on salesman + branch + date + shift (latest one).
 assert.ok(list.includes('x2.salesman_user_id=o.salesman_user_id'));
 assert.ok(list.includes('x2.branch_id=o.branch_id'));
 assert.ok(list.includes('x2.period_date=o.entry_date'));
 assert.ok(list.includes('x2.shift_name<=>o.shift_name'));
 assert.ok(list.includes("x2.period_type='shift'"));
 // Response shape for frontend.
 for(const k of['opening_id','entry_date','branch_name','shift_name',
  'salesman_user_id','salesman_name','salesman_username',
  'opening_amount','received_from','account_id','account_name',
  'expected_closing','physical_cash','difference','sales_amount',
  'collection_amount','expense_amount','closing_status',
  'handover_status','submitted_to','counter_list','counter_balances'])
  assert.ok(list.includes(k),'field: '+k);
 assert.ok(list.includes("r.status='open'"),'no closing yet = open');
});

test('cost hidden: canSeeCost rule + masking on warehouse/transfer/rack',()=>{
 const rule=slice('const canSeeCost','const maskCost').split('\n').slice(0,2).join('\n');
 assert.ok(rule.includes("req.user.role==='superadmin'"));
 assert.ok(rule.includes("can(req.user,'costprice','view')"));
 assert.ok(!rule.includes("'admin'"),'Admin role alone must not grant cost');
 assert.ok(!rule.includes("'manager'"),'manager role alone must not grant cost');
 for(const perm of["'purchase'","'purchaseinvoicelist'","'newproduct'","'salesprofit'"])
  assert.ok(!rule.includes(perm),perm+' must not grant cost');
 const mask=slice('const maskCost','// Merge duplicate');
 assert.ok(mask.includes("'buy_price','total_buy','stock_value'"));
 assert.ok(mask.includes('v[k]=0'));
 // Applied to every cost-bearing warehouse/transfer/rack response,
 // including direct-send print details and idempotent replays.
 for(const marker of[
  'return{data:maskCost(req,rows),warehouses:rows};});',
  'return{data:maskCost(req,rows),warehouse_stock:rows};});',
  'return{data:maskCost(req,rows),stock_transfers:rows,transfers:rows};});',
  'return{data:maskCost(req,rows),racks:rows};});',
  'return{data:maskCost(req,rows),product_racks:rows};});'])
  assert.ok(modules.includes(marker),'masked: '+marker);
 // Transfer create + direct-send (print details) masked on return.
 assert.equal(modules.split('reply.code(201);return maskCost(req,out);});')
  .length-1,2,'transfer create + direct-send masked');
 // Transfer actions return through the same mask.
 assert.ok(modules.includes('return maskCost(req,out);}'));
 // No backend print endpoint exists in modules: print is gated in
 // the frontend by exact stocktransfer/warehouses/rackmanagement
 // print permission; direct-send data above is cost-masked here.
 assert.ok(!/app\.(get|post)\('[^']*print/.test(modules),
  'no backend print endpoint');
});
