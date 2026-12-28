'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const boot=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const dash=fs.readFileSync(path.join(root,'backend/src/routes/dashboard.js'),'utf8');
const P=require('../src/permissions');

test('dashboard cards: catalog, presets, explicit selection wins',()=>{
 assert.strictEqual(P.DASH_CARDS.length,19);
 for(const k of P.DASH_CARDS){
  assert.deepStrictEqual(P.ALL['dashcard_'+k],['view'],k);
  assert.ok(html.includes('"dashcard_'+k+'"'),'frontend tick '+k);}
 // Super Admin: every card. Admin title alone: no card without ticks.
 for(const k of P.DASH_CARDS){
  assert.ok(P.dashCard({role:'superadmin',permissions:{}},k),'superadmin '+k);
  assert.ok(!P.dashCard({role:'admin',permissions:{}},k),'admin title only '+k);}
 // Explicit selection: only ticked cards, unticked hidden
 const sel={role:'staff',permissions:{home:['view'],
  dashcard_sales:['view'],dashcard_profit:[],dashcard_purchase:[]}};
 assert.ok(P.dashCard(sel,'sales'));
 assert.ok(!P.dashCard(sel,'profit'));
 assert.ok(!P.dashCard(sel,'purchase'));
 assert.ok(!P.dashCard(sel,'expense'));
 assert.ok(P.can(sel,'dashcard_sales','view'));
 assert.ok(!P.can(sel,'dashcard_profit','view'));
 // Explicit empty survives sanitize (saved hidden marker)
 assert.deepStrictEqual(
  P.sanitizePerms({dashcard_sales:['view'],dashcard_profit:[]},'staff'),
  {dashcard_sales:['view'],dashcard_profit:[]});
 // Staff preset: sensible salesman cards, no profit/purchase/cashflow
 const staff=P.preset('staff');
 for(const k of ['sales','receive','invoice','soldqty','duecollection',
  'advance','stockqty','stockwarning'])
  assert.deepStrictEqual(staff['dashcard_'+k],['view'],k);
 for(const k of ['profit','purchase','cashflow','supplierpayment','deleted'])
  assert.ok(!staff['dashcard_'+k],k);
 // Manager preset (all minus delete/admin) gets every card
 const mgr=P.preset('manager');
 for(const k of P.DASH_CARDS)assert.deepStrictEqual(mgr['dashcard_'+k],['view'],k);
});

test('dashboard cards: legacy user keeps module-derived cards',()=>{
 // No dashcard entry yet: derived from existing module ticks
 const legacy={role:'staff',permissions:{home:['view'],
  invoicelist:['view'],customerdue:['view'],stock:['view']}};
 assert.ok(P.dashCard(legacy,'sales'));
 assert.ok(P.dashCard(legacy,'duecollection'));
 assert.ok(P.dashCard(legacy,'stockqty'));
 assert.ok(!P.dashCard(legacy,'profit'));
 assert.ok(!P.dashCard(legacy,'purchase'));
 assert.ok(!P.dashCard(legacy,'deleted'));
 // Frontend mirrors the same legacy + explicit logic
 assert.ok(html.includes('function dashCard(key,user)'));
 assert.ok(html.includes('cards=cards.filter(function(c){return !c[5]||dashCard(c[5])})'));
 // Save makes selection explicit (unticked saved empty)
 assert.ok(html.includes('if(!permissions["dashcard_"+k])permissions["dashcard_"+k]=[]'));
 // Dashcards never become menu modules
 assert.ok(html.includes('if(p[0].indexOf("dashcard_")===0)return'));
});

test('dashboard cards: backend masks unselected card data',()=>{
 // /dashboard endpoint
 for(const s of ["sales:dc('sales')?Number(sales.sales):0",
  "profit:dc('profit')?profit:0",
  "purchase:dc('purchase')?Number(purchase.total):0",
  "expenses:dc('expense')?Number(expense.total):0",
  "cash_flow:dc('cashflow')?Number(cash.flow_net):0",
  "advance_payment:dc('advance')?Number(advancePay.total):0",
  "supplier_payment:dc('supplierpayment')?Number(supplierPay.total):0"])
  assert.ok(dash.includes(s),s);
 // bootstrap dashboard.today + totals gates need the card tick
 for(const s of ["sales:dc('sales')?Number(dSales.sales):0",
  "profit:dc('profit')&&canSeeCost",
  "purchases:(dash&&dashCard(u,'purchase'))",
  "deleted_invoices:(dash&&dashCard(u,'deleted'))",
  "advance_bookings:(dash&&dashCard(u,'advance'))",
  "expenses:(dash&&dashCard(u,'expense'))"])
  assert.ok(boot.includes(s),s);
 assert.ok(!boot.includes('sales:dash||'));
 assert.ok(!boot.includes('purchases:dash||'));
});
