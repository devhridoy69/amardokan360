'use strict';
/* Final people/stock/HRM batch: permission catalog match (Self/Branch
   dashboard, booking cash, supplier refund, opening due, purchase
   requisition/return list, backup; no loyalty points), rank ceiling,
   global-record edit/delete block, opening-due permission+cause,
   duplicate-line aggregation, below-reserve guard, payroll prorate /
   advance / leave-overlap / overtime source guards, purchase
   requisition separation + purchase return list. */
process.env.NODE_ENV=process.env.NODE_ENV||'test';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const {PAGES,ALL,preset,sanitizePerms,can,excessPerms,dashboardScope}
 =require('../src/permissions');
const {assertEntityEditable}=require('../src/branch-scope');
const {aggregateQty}=require('../src/reserve');
const {openingDueChange,openingDueCreate}=require('../src/due-adjustment');
const {pool}=require('../src/db');
test.after(async()=>{await pool.end().catch(()=>{});});

test('permission catalog: new pages match frontend, points removed',()=>{
 assert.equal(PAGES.dashboard.selfdashboard,'v');
 assert.equal(PAGES.dashboard.branchdashboard,'v');
 assert.equal(PAGES.invoice.bookingcash,'vp');
 assert.equal(PAGES.crm.supplierrefund,'vp');
 assert.equal(PAGES.crm.openingdue,'e');
 assert.equal(PAGES.purchase.purchaserequisition,'vcedp');
 assert.equal(PAGES.purchase.purchasereturnlist,'vp');
 assert.equal(PAGES.settings.backup,'ve');
 assert.equal(ALL.loyaltypoints,undefined);
 assert.deepEqual(sanitizePerms({loyaltypoints:['view','edit']},'staff'),{});
 assert.deepEqual(sanitizePerms({backup:['view','create','edit','delete']},'staff'),
  {backup:['view','edit']});
 assert.deepEqual(sanitizePerms({openingdue:['view','edit','create']},'staff'),
  {openingdue:['edit']});
});

test('dashboard scope: self / branch / both / legacy home',()=>{
 assert.equal(dashboardScope({role:'staff',permissions:{selfdashboard:['view']}}).mode,'self');
 assert.equal(dashboardScope({role:'staff',permissions:{branchdashboard:['view']}}).mode,'branch');
 assert.equal(dashboardScope({role:'staff',permissions:
  {selfdashboard:['view'],branchdashboard:['view']}}).mode,'both');
 assert.equal(dashboardScope({role:'staff',permissions:{}}).mode,'none');
 // tick only (legacy home derivation is migration-backfilled)
 assert.equal(dashboardScope({role:'staff',permissions:{home:['view']}}).mode,'none');
 assert.equal(dashboardScope({role:'manager',permissions:{home:['view']}}).mode,'none');
 assert.equal(dashboardScope({role:'staff',permissions:
  {home:['view'],branchdashboard:['view']}}).mode,'branch');
 assert.equal(dashboardScope({role:'admin',permissions:{}}).mode,'none');
 assert.equal(dashboardScope({role:'superadmin',permissions:{}}).mode,'both');
 assert.ok(preset('staff').selfdashboard.includes('view'));
 assert.ok(!preset('staff').branchdashboard);
 assert.ok(preset('manager').branchdashboard.includes('view'));
 assert.equal(preset('manager').backup,undefined);
});

test('grant beyond own permissions is excess',()=>{
 assert.deepEqual(excessPerms({openingdue:['edit']},
  {openingdue:['view']}),['openingdue:edit']);
 assert.deepEqual(excessPerms({backup:['view']},{}),['backup:view']);
 assert.deepEqual(excessPerms({home:['view']},{home:['view']}),[]);
});

test('global record: branch user cannot edit/delete, admin can',()=>{
 const staff={user:{role:'staff',branch_ids:[2]}};
 const admin={user:{role:'admin',branch_ids:[]}};
 assert.throws(()=>assertEntityEditable(staff,null,'Customer'),
  /global record — only Admin can edit or delete/);
 assert.throws(()=>assertEntityEditable(staff,9,'Customer'),
  /belongs to another branch/);
 assert.doesNotThrow(()=>assertEntityEditable(staff,2,'Customer'));
 assert.doesNotThrow(()=>assertEntityEditable(admin,null,'Customer'));
 const customers=read('backend/src/routes/customers.js');
 assert.match(customers,/assertEntityEditable\(req,cur\.branch_id,'Customer'\)/);
 assert.match(customers,/assertEntityEditable\(req,cur\.branch_id,'Supplier'\)/);
 assert.match(customers,/customer_code/);
 assert.match(customers,/CUS-/);
});

test('opening due: permission + cause, create and edit',()=>{
 const staff={user:{role:'staff',permissions:{}},body:{adjustment_cause:'old due'}};
 assert.throws(()=>openingDueChange(staff,0,500,'Customer'),
  /Opening Due permission is required/);
 assert.throws(()=>openingDueCreate(staff,500,'Customer'),
  /Opening Due permission is required/);
 const mgr={user:{role:'manager',permissions:{openingdue:['view','edit']}},body:{}};
 assert.throws(()=>openingDueChange(mgr,0,500,'Customer'),
  /Adjustment Cause is required/);
 mgr.body.adjustment_cause='Previous shop due';
 assert.equal(openingDueChange(mgr,0,500,'Customer').newDue,500);
 assert.equal(openingDueCreate(mgr,250,'Supplier').newDue,250);
 assert.equal(openingDueCreate(mgr,0,'Supplier'),null);
 assert.equal(openingDueChange(mgr,500,500,'Customer'),null);
});

test('duplicate lines aggregate by product sum',()=>{
 const agg=aggregateQty([{product_id:1,qty:6,product_name:'A'},
  {product_id:1,qty:6,product_name:'A'},{product_id:2,qty:3}]);
 assert.equal(agg.length,2);
 assert.equal(agg[0].qty,12);
 const modules=read('backend/src/routes/modules.js');
 assert.match(modules,/aggregateQty\(items\)/); // transfer dispatch
 assert.match(modules,/aggregateQty\(items\.map/); // booking convert
 const stock=read('backend/src/stock-location.js');
 assert.match(stock,/Duplicate product lines are judged/);
 assert.match(stock,/stock can never go negative/);
});

test('stock set below reserve blocked; cost masked in products',()=>{
 const products=read('backend/src/routes/products.js');
 assert.match(products,/assertNotBelowReserve\(conn,branchId,pid,newQty/);
 assert.match(products,/assertNotBelowReserve\(conn,s\.branch_id,pid,newQty/);
 assert.match(products,/maskProduct\(req,pr\)/);
 assert.match(products,/canSeeCost/);
 const reserve=read('backend/src/reserve.js');
 assert.match(reserve,/Stock cannot be set below advance-booking reserve/);
 const modules=read('backend/src/routes/modules.js');
 assert.match(modules,/stock_location/);
 assert.match(modules,/branchScope\(req,'w\.branch_id'\)/);
});

test('rank ceiling + role edit preserves user ticks (source)',()=>{
 const users=read('backend/src/routes/users.js');
 assert.match(users,/cannot create or promote a user above your own rank/);
 assert.match(users,/Rename title only for every role/);
 assert.ok(!users.includes(
  "await q(`DELETE FROM user_permissions WHERE user_id=?`,[au.id])"));
 assert.match(users,/existing ticks are\s*\n?\s*\/\/ preserved exactly/);
});

test('payroll: prorate, advance date cap, leave overlap, overtime',()=>{
 const m=read('backend/src/routes/modules.js');
 assert.match(m,/eligWorking/);
 assert.match(m,/exit_date IS NULL OR exit_date>=/);
 assert.match(m,/advance_date<=\?/);
 assert.match(m,/causeLines/);
 assert.match(m,/assertNoLeaveOverlap/);
 assert.match(m,/Leave overlaps an existing/);
 assert.match(m,/Leave reason is required/);
 assert.match(m,/workedOffDay\?work/);
 assert.match(m,/Overnight shift/);
 assert.match(m,/holidaySet/);
 // payroll money stays HRM only
 assert.ok(!m.includes("type:'salary'"));
});

test('shift settings per branch partial merge; warehouse/rack edit',()=>{
 const m=read('backend/src/routes/modules.js');
 assert.match(m,/Per-branch settings: this branch's row only/);
 assert.match(m,/Warehouse branch cannot be changed while it has stock or racks/);
 assert.match(m,/Rack branch cannot be changed while products are assigned/);
 assert.match(m,/app\.put\('\/warehouses\/:id'/);
 assert.match(m,/app\.put\('\/racks\/:id'/);
});

test('purchase requisition separate + history; purchase return list',()=>{
 const m=read('backend/src/routes/modules.js');
 assert.match(m,/app\.get\('\/purchase-requisitions'/);
 assert.match(m,/app\.post\('\/purchase-requisitions'/);
 assert.match(m,/purchase_requisition_history/);
 assert.match(m,/NEVER touches/);
 const reqSection=m.slice(m.indexOf('Purchase Requisition (totally separate)'),
  m.indexOf('Purchase Return list'));
 assert.ok(!reqSection.includes('cash_ledger'));
 assert.ok(!reqSection.includes('branch_stock'));
 assert.ok(!reqSection.includes('warehouse_stock'));
 assert.match(m,/app\.get\('\/purchase-returns'/);
 assert.match(m,/app\.get\('\/purchase-returns\/:id'/);
 assert.match(m,/purchasereturnlist/);
});

test('manager opening anchor admin+cause; staff own shifts',()=>{
 const m=read('backend/src/routes/modules.js');
 assert.match(m,/Opening anchor can only be changed by Admin/);
 assert.match(m,/Opening Anchor Admin Edit/);
 assert.match(m,/You can only close your own cashier shift/);
 assert.match(m,/Staff see only their own shifts/);
});
