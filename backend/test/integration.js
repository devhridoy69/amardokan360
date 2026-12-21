'use strict';
/* Integration test against a real MariaDB (schema+seed+seed:users loaded).
   Env: DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME JWT_SECRET */
process.env.JWT_SECRET=process.env.JWT_SECRET||'integration-test-secret-at-least-32-chars';
const assert=require('node:assert');
const {buildApp}=require('../src/app');const {pool}=require('../src/db');
let pass=0;const ok=(name,cond)=>{assert.ok(cond,name);pass++;console.log('PASS',name);};
(async()=>{
 const app=buildApp({logger:false});
 const call=async(method,url,token,payload)=>{
  const r=await app.inject({method,url,payload,
   headers:token?{authorization:`Bearer ${token}`}:{}});
  return{status:r.statusCode,body:r.json()};};
 const login=async(u,p)=>call('POST','/api/auth/login',null,{username:u,password:p});
 let r=await login('admin','wrong');ok('wrong password 401',r.status===401);
 r=await login('admin','admin123');ok('admin login',r.status===200&&r.body.token);
 const admin=r.body.token;ok('admin permissions all',!!r.body.user.permissions.adminpanel);
 r=await login('staff1','staff123');const staff=r.body.token;
 ok('staff login branch 2',r.body.user.branches[0].id===2);
 r=await call('GET','/api/users',staff);ok('staff blocked admin users 403',r.status===403);
 r=await call('GET','/api/products/barcode/1006?branch_id=1',staff);
 ok('staff foreign branch 403',r.status===403);
 r=await call('GET','/api/products/barcode/1006?branch_id=2',staff);
 ok('barcode lookup final price 8',r.body.product.final_price===8);
 r=await call('GET','/api/products/barcode/9999?branch_id=2',staff);
 ok('unknown barcode message',r.body.error.message==='No product exist with this barcode');
 // POS sale: 5 x Pran Chips @8 = 40, pay 40
 r=await call('POST','/api/sales',staff,{branch_id:2,customer_id:2,payment:40,receive:50,
  items:[{product_id:1,qty:5}]});
 ok('POS sale total 40',r.status===201&&r.body.invoice.total_bill===40);
 ok('change 10',r.body.invoice.change_amount===10);
 const invId=r.body.invoice.id;
 r=await call('GET','/api/products/barcode/1006?branch_id=2',staff);
 ok('stock deducted 80->75',Number(r.body.product.branch_qty)===75);
 // Discount below purchase blocked (sell10 buy7 max discount 3)
 r=await call('POST','/api/sales',staff,{branch_id:2,payment:100,
  items:[{product_id:1,qty:1,discount:5}]});
 ok('discount below purchase blocked',r.status===400);
 // Oversell blocked
 r=await call('POST','/api/sales',staff,{branch_id:2,payment:99999,
  items:[{product_id:1,qty:9999}]});
 ok('oversell blocked',r.status===400);
 // Due sale + collection sync
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:3,payment:0,
  items:[{product_id:2,qty:1}]}); // Rice 380
 ok('due sale',r.status===201&&r.body.invoice.due===380);
 r=await call('POST','/api/collections',admin,{customer_id:3,branch_id:1,amount:380});
 ok('collection clears due',r.status===201&&r.body.current_due===0);
 r=await call('POST','/api/collections',admin,{customer_id:3,amount:10});
 ok('over-collection blocked',r.status===400);
 // Return restores stock + refund
 r=await call('POST',`/api/invoices/${invId}/return`,admin,{});
 ok('return refund 40',r.body.refund===40);
 r=await call('GET','/api/products/barcode/1006?branch_id=2',admin);
 ok('stock restored 80',Number(r.body.product.branch_qty)===80);
 // Admin panel: create branch + user with permissions, login as them
 r=await call('POST','/api/branches',admin,{name:'Branch 4 Test'});
 ok('admin creates branch',r.status===201);const b4=r.body.id;
 r=await call('POST','/api/users',admin,{username:'pos4',password:'Pos4pass123',
  full_name:'POS Four',role:'staff',branch_ids:[b4],
  permissions:{home:['view'],newinvoice:['view','create'],invoicelist:['view','print']}});
 ok('admin creates user',r.status===201);
 r=await login('pos4','Pos4pass123');
 ok('new user login + perms',r.status===200&&!!r.body.user.permissions.newinvoice
  &&!r.body.user.permissions.users);
 // Purchase + supplier due + payment
 r=await call('POST','/api/suppliers',admin,{company_name:'Test Supplier',opening_due:215});
 const supId=r.body.id;ok('supplier create',r.status===201);
 r=await call('POST','/api/purchases',admin,{branch_id:1,supplier_id:supId,payment:0,
  items:[{product_id:1,qty:100,buy_price:7,sell_price:10}]});
 ok('purchase due 700',r.status===201&&r.body.due===700);
 r=await call('POST','/api/supplier-payments',admin,{supplier_id:supId,branch_id:1,amount:915});
 ok('supplier payment clears 215+700',r.status===201&&r.body.current_due===0);
 // Purchase return: partial 40/100 @7 = 280 refund (already paid), due stays 0
 const purId=(await pool.query(
  `SELECT id FROM purchases WHERE supplier_id=? ORDER BY id DESC LIMIT 1`,[supId]))[0][0].id;
 const stockBefore=Number((await pool.query(
  `SELECT qty FROM branch_stock WHERE branch_id=1 AND product_id=1`))[0][0].qty);
 r=await call('POST',`/api/purchases/${purId}/return`,admin,
  {items:[{product_id:1,qty:40}]});
 ok('purchase return refund 280',r.status===200&&r.body.refund===280&&r.body.due===0
  &&r.body.total_amount===420);
 const stockAfter=Number((await pool.query(
  `SELECT qty FROM branch_stock WHERE branch_id=1 AND product_id=1`))[0][0].qty);
 ok('purchase return stock -40',stockAfter===stockBefore-40);
 r=await call('POST',`/api/purchases/${purId}/return`,admin,
  {items:[{product_id:1,qty:61}]});
 ok('purchase return over-qty blocked',r.status===400);
 // Audit bug 1: VAT/transport purchase, full return refunds whole bill
 r=await call('POST','/api/suppliers',admin,{company_name:'Audit Supplier'});
 const auditSup=r.body.id;
 const stockTea0=Number((await pool.query(
  `SELECT qty FROM branch_stock WHERE branch_id=1 AND product_id=6`))[0][0].qty);
 r=await call('POST','/api/purchases',admin,{branch_id:1,supplier_id:auditSup,
  payment:1150,vat:100,transport:50,
  items:[{product_id:6,qty:100,buy_price:10,sell_price:120}]});
 ok('VAT/transport purchase total 1150',r.status===201&&r.body.total_amount===1150);
 const vatPur=r.body.id;
 r=await call('POST',`/api/purchases/${vatPur}/return`,admin,
  {items:[{product_id:6,qty:100}]});
 ok('full return refunds 1150 incl VAT/transport',
  r.status===200&&r.body.refund===1150&&r.body.total_amount===0&&r.body.due===0
  &&r.body.status==='returned'&&r.body.supplier_due===0);
 const vatLedger=Number((await pool.query(
  `SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE ref_type='purchase' AND ref_id=?`,
  [vatPur]))[0][0].s);
 ok('VAT purchase ledger nets zero',vatLedger===0);
 r=await call('DELETE',`/api/purchases/${vatPur}`,admin);
 ok('fully returned purchase delete blocked',r.status===400);
 // Partial return scales discount/VAT/transport proportionally, twice
 r=await call('POST','/api/purchases',admin,{branch_id:1,supplier_id:auditSup,
  payment:520,discount:100,vat:90,transport:50,
  items:[{product_id:6,qty:100,buy_price:10,sell_price:120}]});
 ok('discount/VAT/transport purchase total 1040',r.body.total_amount===1040&&r.body.due===520);
 const partPur=r.body.id;
 r=await call('POST',`/api/purchases/${partPur}/return`,admin,
  {items:[{product_id:6,qty:50}]});
 ok('partial return halves bill, due cleared, no refund',
  r.body.total_amount===520&&r.body.due===0&&r.body.refund===0&&r.body.returned===520);
 r=await call('POST',`/api/purchases/${partPur}/return`,admin,
  {items:[{product_id:6,qty:50}]});
 ok('second partial return refunds remaining 520',
  r.body.refund===520&&r.body.total_amount===0&&r.body.status==='returned');
 // Audit bug 2: partial return then delete deducts remainder only
 r=await call('POST','/api/purchases',admin,{branch_id:1,supplier_id:auditSup,
  payment:1000,items:[{product_id:6,qty:100,buy_price:10,sell_price:120}]});
 const delPur=r.body.id;
 r=await call('POST',`/api/purchases/${delPur}/return`,admin,
  {items:[{product_id:6,qty:40}]});
 ok('return 40 before delete refund 400',r.body.refund===400);
 r=await call('DELETE',`/api/purchases/${delPur}`,admin);
 ok('delete after partial return succeeds',r.status===200);
 const stockTea1=Number((await pool.query(
  `SELECT qty FROM branch_stock WHERE branch_id=1 AND product_id=6`))[0][0].qty);
 ok('delete after return: stock exact, nothing vanishes',stockTea1===stockTea0);
 const delLedger=Number((await pool.query(
  `SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE ref_type='purchase' AND ref_id=?`,
  [delPur]))[0][0].s);
 ok('delete after return ledger nets zero',delLedger===0);
 // Audit bug 3: discount/VAT exchange matches screen totals
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,payment:1260,
  discount_value:100,vat_percent:10,transport:50,
  items:[{product_id:6,qty:10,discount:0}]});
 ok('exchange base invoice total 1260',r.status===201&&r.body.invoice.total_bill===1260);
 const excInv=r.body.invoice.id;
 r=await call('POST',`/api/invoices/${excInv}/exchange`,admin,
  {returned_items:[{product_id:6,qty:5}],new_items:[],settle:'cash'});
 ok('exchange scales discount/VAT: total 655 refund 605',
  r.status===200&&r.body.total_bill===655&&r.body.refund===605&&r.body.due===0);
 const excRow=(await pool.query(
  `SELECT subtotal,discount,vat,transport,total_bill,payment,due,cost_total
   FROM invoices WHERE id=?`,[excInv]))[0][0];
 ok('exchange invoice fields sync',
  Number(excRow.subtotal)===600&&Number(excRow.discount)===50
  &&Number(excRow.vat)===55&&Number(excRow.transport)===50
  &&Number(excRow.payment)===655&&Number(excRow.cost_total)===50);
 // Stock report counts purchase returns
 r=await call('GET','/api/reports/stock',admin);
 const teaRow=(r.body.data||[]).find(x=>x.id===6&&x.branch_id===1);
 ok('stock report purchase_return_qty counted',
  !!teaRow&&Number(teaRow.purchase_return_qty)===200);
 // Expense + statement + dashboard + reports
 r=await call('POST','/api/expenses',admin,{branch_id:1,title:'Tea',amount:50});
 ok('expense',r.status===201);
 r=await call('GET','/api/statement',admin);ok('statement closing',r.status===200&&'closing_balance'in r.body);
 r=await call('GET','/api/dashboard',admin);ok('dashboard',r.status===200&&'today'in r.body);
 r=await call('GET','/api/reports/sales',admin);ok('sales report',r.status===200);
 r=await call('GET','/api/reports/branch-sales',admin);ok('branch sales report',r.status===200);
 r=await call('GET','/api/activity-logs',admin);ok('activity logs',r.status===200&&r.body.total>0);
 // Concurrent POS: 15 parallel sales branch 3 (stock 60)
 const t0=Date.now();
 const results=await Promise.all(Array.from({length:15},()=>
  call('POST','/api/sales',admin,{branch_id:3,payment:8,items:[{product_id:1,qty:1}]})));
 const ms=Date.now()-t0;
 ok(`15 concurrent POS all succeed (${ms}ms)`,results.every(x=>x.status===201));
 r=await call('GET','/api/products/barcode/1006?branch_id=3',admin);
 ok('concurrent stock 60->45',Number(r.body.product.branch_qty)===45);
 // Oversell race: stock 3, two terminals sell 3 at the same time.
 await pool.query(`UPDATE branch_stock SET qty=3 WHERE branch_id=3 AND product_id=1`);
 const invBefore=(await pool.query(
  `SELECT COUNT(*) c FROM invoices WHERE branch_id=3 AND status='completed'`))[0][0].c;
 const race=await Promise.all([0,1].map(()=>
  call('POST','/api/sales',admin,{branch_id:3,payment:24,items:[{product_id:1,qty:3}]})));
 ok('oversell race: exactly one sale wins',
  race.filter(x=>x.status===201).length===1&&race.filter(x=>x.status===400).length===1);
 const loser=race.find(x=>x.status===400);
 ok('oversell race: out-of-stock message with product + available 0',
  /Out of stock: .*available 0/.test(loser.body.error.message));
 r=await call('GET','/api/products/barcode/1006?branch_id=3',admin);
 ok('oversell race: stock 0, never negative',Number(r.body.product.branch_qty)===0);
 const invAfter=(await pool.query(
  `SELECT COUNT(*) c FROM invoices WHERE branch_id=3 AND status='completed'`))[0][0].c;
 ok('oversell race: no partial invoice',Number(invAfter)===Number(invBefore)+1);
 // ===== New modules: warehouse/transfer/rack, HRM, shift, advance booking =====
 const stockQty=async(branch,product)=>Number((await pool.query(
  `SELECT COALESCE((SELECT qty FROM branch_stock WHERE branch_id=? AND product_id=?),0) q`,
  [branch,product]))[0][0].q);
 const ledgerSum=async(sql,args)=>Number((await pool.query(
  `SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE ${sql}`,args))[0][0].s);
 r=await call('POST','/api/warehouses',admin,{branch_id:1,name:'Main Warehouse',address:'Demo'});
 ok('warehouse create',r.status===201);const whId=r.body.id;
 r=await call('GET','/api/warehouses?branch_id=1',admin);
 ok('warehouse list',r.body.data.some(w=>w.id===whId));
 r=await call('GET','/api/warehouses',staff);
 ok('staff warehouse 403',r.status===403);
 // Stock transfer approve moves stock; insufficient stays pending
 const tFrom0=await stockQty(1,1),tTo0=await stockQty(2,1);
 r=await call('POST','/api/stock-transfers',admin,
  {from_branch_id:1,to_branch_id:1,items:[{product_id:1,qty:1}]});
 ok('transfer same branch blocked',r.status===400);
 r=await call('POST','/api/stock-transfers',admin,
  {from_branch_id:1,to_branch_id:2,warehouse_id:whId,items:[{product_id:1,qty:10}]});
 ok('transfer create pending',r.status===201&&r.body.status==='pending'
  &&/^TRF-\d+$/.test(r.body.transfer_no));const trId=r.body.id;
 r=await call('POST',`/api/stock-transfers/${trId}/approve`,admin,{});
 ok('transfer approve completed',r.status===200&&r.body.status==='completed');
 ok('transfer stock moved -10/+10',
  await stockQty(1,1)===tFrom0-10&&await stockQty(2,1)===tTo0+10);
 r=await call('POST',`/api/stock-transfers/${trId}/approve`,admin,{});
 ok('transfer re-approve blocked',r.status===400);
 r=await call('POST','/api/stock-transfers',admin,
  {from_branch_id:1,to_branch_id:2,items:[{product_id:1,qty:99999}]});
 const trBig=r.body.id;
 r=await call('POST',`/api/stock-transfers/${trBig}/approve`,admin,{});
 ok('transfer insufficient stock 400',r.status===400);
 ok('transfer insufficient: stock unchanged',await stockQty(1,1)===tFrom0-10);
 r=await call('GET','/api/stock-transfers?status=pending',admin);
 ok('insufficient transfer still pending with items',
  r.body.data.some(t=>t.id===trBig&&t.items.length===1));
 r=await call('POST',`/api/stock-transfers/${trBig}/reject`,admin,{});
 ok('transfer reject',r.body.status==='rejected');
 // Single-branch cross-branch permission: admin grants crossbranch
 const mkUser=async(username,branchIds,perms)=>{
  const c=await call('POST','/api/users',admin,{username,password:'Xferpass123',
   full_name:username,role:'staff',branch_ids:branchIds,permissions:perms});
  assert.equal(c.status,201,username+' create');
  const l=await login(username,'Xferpass123');return l.body.token;};
 const xNo=await mkUser('xferno',[2],
  {home:['view'],stocktransfer:['view','create','edit','print']});
 const xYes=await mkUser('xferyes',[2],
  {home:['view'],stocktransfer:['view','create','edit','print','crossbranch']});
 const xDest=await mkUser('xferdest',[1],
  {home:['view'],stocktransfer:['view','create','edit','print']});
 r=await call('POST','/api/stock-transfers',xNo,
  {from_branch_id:2,to_branch_id:1,items:[{product_id:1,qty:3}]});
 ok('single-branch without crossbranch 403',r.status===403);
 const xFrom0=await stockQty(2,1),xTo0=await stockQty(1,1);
 r=await call('POST','/api/stock-transfers',xYes,
  {from_branch_id:2,to_branch_id:1,items:[{product_id:1,qty:3}]});
 ok('single-branch with crossbranch creates pending',
  r.status===201&&r.body.status==='pending');const xTr=r.body.id;
 r=await call('POST','/api/stock-transfers',xYes,
  {from_branch_id:1,to_branch_id:2,items:[{product_id:1,qty:1}]});
 ok('crossbranch cannot send from other branch 403',r.status===403);
 r=await call('GET','/api/bootstrap',xYes);
 ok('crossbranch bootstrap: branches locked, transfer list all',
  r.body.branches.length===1&&r.body.transfer_branches.length>=3
  &&r.body.stock_transfers.some(t=>t.id===xTr)
  &&r.body.products.find(p=>p.id===1).stock
    .some(x=>Number(x.branch_id)===1));
 r=await call('POST',`/api/stock-transfers/${xTr}/approve`,xYes,{});
 ok('creator cannot self-approve 403',r.status===403);
 r=await call('POST',`/api/stock-transfers/${xTr}/approve`,xDest,{});
 ok('destination branch approves',r.status===200&&r.body.status==='completed');
 ok('crossbranch stock synced -3/+3',
  await stockQty(2,1)===xFrom0-3&&await stockQty(1,1)===xTo0+3);
 // Racks + product assignment upsert/remove
 r=await call('POST','/api/racks',admin,
  {branch_id:1,warehouse_id:whId,name:'Rack A',code:'A'});
 ok('rack create',r.status===201);const rackId=r.body.id;
 r=await call('POST','/api/product-racks',admin,
  {product_id:1,branch_id:1,rack_id:rackId,bin:'A-01'});
 ok('product rack assign',r.status===201);
 r=await call('POST','/api/product-racks',admin,
  {product_id:1,branch_id:1,rack_id:rackId,bin:'A-02'});
 r=await call('GET','/api/product-racks?branch_id=1',admin);
 ok('product rack upsert bin A-02',
  r.body.data.filter(x=>x.product_id===1).length===1
  &&r.body.data.find(x=>x.product_id===1).bin==='A-02');
 r=await call('DELETE','/api/product-racks',admin,{product_id:1,branch_id:1});
 ok('product rack remove',r.status===200);
 await call('POST','/api/product-racks',admin,
  {product_id:1,branch_id:1,rack_id:rackId,bin:'A-03'});
 // HRM: employee, attendance upsert, salary expense+ledger sync
 r=await call('POST','/api/employees',admin,{branch_id:1,name:'Test Employee',
  phone:'01XXX-600001',designation:'Salesman',department:'Sales',salary:20000});
 ok('employee create',r.status===201);const empId=r.body.id;
 const todayStr=new Date().toISOString().slice(0,10);
 r=await call('POST','/api/attendance',admin,
  {employee_id:empId,att_date:todayStr,status:'present'});
 ok('attendance present',r.status===201);
 r=await call('POST','/api/attendance',admin,
  {employee_id:empId,att_date:todayStr,status:'leave',note:'Sick'});
 r=await call('GET',`/api/attendance?date=${todayStr}`,admin);
 const attRows=r.body.data.filter(x=>x.employee_id===empId);
 ok('attendance upsert one row leave',
  attRows.length===1&&attRows[0].status==='leave');
 r=await call('POST','/api/salary-payments',admin,
  {employee_id:empId,month_label:'Dec 2026',amount:20000});
 ok('salary payment',r.status===201);const salId=r.body.id;
 ok('salary ledger -20000',
  await ledgerSum(`type='salary' AND ref_id=?`,[salId])===-20000);
 const salExp=(await pool.query(
  `SELECT COUNT(*) c FROM expenses WHERE category='Salary' AND amount=20000
   AND status='active'`))[0][0].c;
 ok('salary expense row category Salary',Number(salExp)===1);
 // Reactivate: warehouse/rack/employee inactive -> active, records preserved
 r=await call('PATCH',`/api/warehouses/${whId}/status`,admin,{status:'inactive'});
 ok('warehouse deactivate',r.status===200&&r.body.status==='inactive');
 r=await call('PATCH',`/api/warehouses/${whId}/status`,staff,{status:'active'});
 ok('warehouse activate without permission 403',r.status===403);
 r=await call('PATCH',`/api/warehouses/${whId}/status`,admin,{status:'active'});
 ok('warehouse reactivate',r.status===200&&r.body.status==='active');
 r=await call('PATCH',`/api/racks/${rackId}/status`,admin,{status:'inactive'});
 ok('rack deactivate',r.status===200&&r.body.status==='inactive');
 r=await call('POST','/api/product-racks',admin,
  {product_id:1,branch_id:1,rack_id:rackId,bin:'A-99'});
 ok('inactive rack cannot assign new product',r.status===400);
 r=await call('GET','/api/product-racks?branch_id=1',admin);
 ok('inactive rack keeps existing location',
  r.body.data.some(x=>x.rack_id===rackId&&x.bin==='A-03'));
 r=await call('PATCH',`/api/racks/${rackId}/status`,admin,{status:'active'});
 ok('rack reactivate',r.status===200&&r.body.status==='active');
 r=await call('POST','/api/product-racks',admin,
  {product_id:1,branch_id:1,rack_id:rackId,bin:'A-03'});
 ok('active rack assignable again',r.status===201);
 r=await call('PATCH',`/api/employees/${empId}/status`,admin,{status:'inactive'});
 ok('employee deactivate',r.status===200&&r.body.status==='inactive');
 r=await call('PATCH',`/api/employees/${empId}/status`,admin,{status:'active'});
 ok('employee reactivate',r.status===200&&r.body.status==='active');
 r=await call('PATCH',`/api/racks/${rackId}/status`,admin,{status:'bogus'});
 ok('invalid status 400',r.status===400);
 // Cashier shift on fresh branch 4: open, sale, close difference
 r=await call('POST','/api/purchases',admin,{branch_id:b4,supplier_id:auditSup,
  payment:0,items:[{product_id:1,qty:10,buy_price:7,sell_price:10}]});
 ok('shift setup purchase b4',r.status===201);
 r=await call('POST','/api/cashier-shifts',admin,{branch_id:b4,opening_cash:1000});
 ok('shift open',r.status===201&&r.body.status==='open');const shiftId=r.body.id;
 r=await call('POST','/api/cashier-shifts',admin,{branch_id:b4,opening_cash:500});
 ok('second open shift 409',r.status===409);
 r=await call('POST','/api/sales',admin,{branch_id:b4,payment:20,
  items:[{product_id:1,qty:2}]});
 ok('shift sale 20',r.status===201&&r.body.invoice.total_bill===20);
 r=await call('GET',`/api/cashier-shifts?branch_id=${b4}`,admin);
 const shiftRow=r.body.data.find(x=>x.id===shiftId);
 ok('shift sales_total 20 live expected 1020',
  Number(shiftRow.sales_total)===20&&shiftRow.live_expected_cash===1020);
 r=await call('POST',`/api/cashier-shifts/${shiftId}/close`,admin,{counted_cash:1015});
 ok('shift close expected 1020 difference -5',
  r.status===200&&r.body.expected_cash===1020&&r.body.difference===-5);
 r=await call('POST',`/api/cashier-shifts/${shiftId}/close`,admin,{counted_cash:1015});
 ok('shift re-close blocked',r.status===400);
 // Advance booking: advance ledger, convert stock/due/ledger, cancel refund
 const bkStock0=await stockQty(1,6);
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,customer_id:2,
  advance:99999,items:[{product_id:6,qty:1}]});
 ok('booking advance>total blocked',r.status===400);
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,customer_id:2,
  advance:100,items:[{product_id:6,qty:2}]});
 ok('booking create total 240 advance 100 due 140',
  r.status===201&&r.body.total===240&&r.body.due===140
  &&/^BKG-\d+$/.test(r.body.booking_no));const bkId=r.body.id;
 ok('booking advance ledger +100',
  await ledgerSum(`type='advance_booking' AND ref_id=?`,[bkId])===100);
 r=await call('POST',`/api/advance-bookings/${bkId}/convert`,admin,{payment:100});
 ok('booking convert payment 200 due 40 invoice',
  r.status===200&&r.body.payment===200&&r.body.due===40&&!!r.body.invoice_no);
 const bkInvId=r.body.invoice_id;
 ok('booking convert stock -2',await stockQty(1,6)===bkStock0-2);
 ok('booking convert ledger extra only +100',
  await ledgerSum(`type='sale' AND ref_type='invoice' AND ref_id=?`,[bkInvId])===100);
 const bkInv=(await pool.query(
  `SELECT total_bill,payment,due,status FROM invoices WHERE id=?`,[bkInvId]))[0][0];
 ok('booking invoice row sync',Number(bkInv.total_bill)===240
  &&Number(bkInv.payment)===200&&Number(bkInv.due)===40
  &&bkInv.status==='completed');
 r=await call('POST',`/api/advance-bookings/${bkId}/convert`,admin,{payment:40});
 ok('booking re-convert blocked',r.status===400);
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,customer_id:2,
  advance:50,items:[{product_id:6,qty:1}]});
 const bk2=r.body.id;
 r=await call('POST',`/api/advance-bookings/${bk2}/cancel`,admin,{});
 ok('booking cancel refund 50',r.status===200&&r.body.refund===50);
 ok('booking cancel refund ledger -50',
  await ledgerSum(`type='advance_refund' AND ref_id=?`,[bk2])===-50);
 r=await call('POST',`/api/advance-bookings/${bk2}/cancel`,admin,{});
 ok('booking re-cancel blocked',r.status===400);
 // Bootstrap carries every new section with items attached
 r=await call('GET','/api/bootstrap',admin);
 ok('bootstrap new sections',
  r.body.warehouses.length>=1&&r.body.stock_transfers.length>=2
  &&r.body.stock_transfers[0].items.length>=1
  &&r.body.cashier_shifts.length>=1&&r.body.employees.length>=1
  &&r.body.attendance.length>=1&&r.body.salary_payments.length>=1
  &&r.body.advance_bookings.length>=2
  &&r.body.advance_bookings[0].items.length>=1
  &&r.body.racks.length>=1&&r.body.product_racks.length>=1);
 // Custom roles: create, assign, live permission update, rename, delete guard
 r=await call('POST','/api/roles',admin,{name:'Cashier',base_role:'staff',
  permissions:{home:['view'],newinvoice:['view','create'],adminpanel:['view'],serverinfo:['view']}});
 ok('custom role create (admin-only perms stripped)',
  r.status===201&&!r.body.role.permissions.adminpanel&&!r.body.role.permissions.serverinfo);
 const cashierRoleId=r.body.role.id;
 r=await call('POST','/api/users',admin,{username:'cashier1',password:'Cashier123',
  full_name:'Cashier One',role_id:cashierRoleId,branch_ids:[1]});
 ok('user assigned custom role',r.status===201);
 const cashierTok=(await login('cashier1','Cashier123')).body.token;
 r=await call('GET','/api/bootstrap',cashierTok);
 ok('custom role login permissions + role name',
  r.body.user.role_name==='Cashier'&&!!r.body.user.permissions.newinvoice
  &&!r.body.user.permissions.invoicelist);
 r=await call('PUT','/api/roles/'+cashierRoleId,admin,{name:'Senior Cashier',
  permissions:{home:['view'],newinvoice:['view','create'],invoicelist:['view','print']}});
 ok('custom role edit + rename',r.status===200&&r.body.role.name==='Senior Cashier');
 r=await call('GET','/api/bootstrap',cashierTok);
 ok('role edit applies live to assigned user',
  r.body.user.role_name==='Senior Cashier'&&!!r.body.user.permissions.invoicelist);
 r=await call('DELETE','/api/roles/'+cashierRoleId,admin);
 ok('assigned custom role delete blocked',r.status===400);
 r=await call('GET','/api/roles',admin);
 const staffRole=r.body.roles.find(x=>x.slug==='staff');
 r=await call('PUT','/api/roles/'+staffRole.id,admin,{name:'Sales Staff'});
 ok('system role rename display only',r.status===200&&r.body.role.name==='Sales Staff');
 r=await call('DELETE','/api/roles/'+staffRole.id,admin);
 ok('system role delete blocked',r.status===400);
 r=await call('POST','/api/roles',cashierTok,{name:'Hacker Role',permissions:{home:['view']}});
 ok('non-admin cannot create role 403',r.status===403);

 // ===== Critical fixes 2026-12-21 =====
 // 1) Invoice restore preserves pre-delete status (no double-count cash)
 const invRow=async id=>(await pool.query(
  `SELECT status,deleted_from_status,payment,due,customer_note FROM invoices WHERE id=?`,[id]))[0][0];
 const invLedger=async id=>ledgerSum(`ref_type='invoice' AND ref_id=?`,[id]);
 // completed: sale -> delete -> restore = completed again, ledger/stock exact
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,payment:16,
  items:[{product_id:1,qty:2}]}); // 2 x 8
 ok('restore-test completed sale 16',r.status===201&&r.body.invoice.total_bill===16);
 const rcId=r.body.invoice.id;
 const rcStock0=await stockQty(1,1);
 r=await call('DELETE',`/api/invoices/${rcId}`,admin);
 ok('completed invoice delete',r.status===200);
 ok('delete stores deleted_from_status=completed',
  (await invRow(rcId)).deleted_from_status==='completed');
 ok('delete restocks +2 and ledger nets 0',
  await stockQty(1,1)===rcStock0+2&&await invLedger(rcId)===0);
 r=await call('POST',`/api/invoices/${rcId}/restore`,admin,{});
 ok('completed restore back to completed',
  r.status===200&&r.body.status==='completed'&&(await invRow(rcId)).status==='completed');
 ok('completed restore stock/ledger exact',
  await stockQty(1,1)===rcStock0&&await invLedger(rcId)===16);
 // returned: sale -> return -> delete -> restore must stay returned
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,payment:16,
  items:[{product_id:1,qty:2}]});
 const rrId=r.body.invoice.id;
 r=await call('POST',`/api/invoices/${rrId}/return`,admin,{});
 ok('restore-test return refund 16',r.status===200&&r.body.refund===16);
 const rrStock0=await stockQty(1,1);
 r=await call('DELETE',`/api/invoices/${rrId}`,admin);
 ok('returned invoice delete',r.status===200
  &&(await invRow(rrId)).deleted_from_status==='returned');
 r=await call('POST',`/api/invoices/${rrId}/restore`,admin,{});
 const rrRow=await invRow(rrId);
 ok('returned restore stays returned (not a sale)',
  r.status===200&&r.body.status==='returned'&&rrRow.status==='returned');
 ok('returned restore: no cash double-count, stock untouched',
  await invLedger(rrId)===0&&await stockQty(1,1)===rrStock0);
 // draft: draft -> delete -> restore must stay draft, no ledger/stock move
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,status:'draft',payment:0,
  items:[{product_id:1,qty:2}]});
 ok('restore-test draft created',r.status===201&&r.body.invoice.status==='draft');
 const rdId=r.body.invoice.id;
 const rdStock0=await stockQty(1,1);
 r=await call('DELETE',`/api/invoices/${rdId}`,admin);
 ok('draft invoice delete',r.status===200
  &&(await invRow(rdId)).deleted_from_status==='draft');
 r=await call('POST',`/api/invoices/${rdId}/restore`,admin,{});
 ok('draft restore re-reserves, no ledger move',
  r.status===200&&r.body.status==='draft'
  &&(await invRow(rdId)).status==='draft'
  &&await invLedger(rdId)===0&&await stockQty(1,1)===rdStock0);
 // legacy deleted invoice (no status tracking): restore blocked, stays deleted
 await pool.query(`UPDATE invoices SET deleted_from_status=NULL WHERE id=?`,[rdId]);
 r=await call('DELETE',`/api/invoices/${rdId}`,admin); // draft -> deleted again
 await pool.query(`UPDATE invoices SET deleted_from_status=NULL WHERE id=?`,[rdId]);
 r=await call('POST',`/api/invoices/${rdId}/restore`,admin,{});
 ok('legacy deleted invoice restore blocked 400',
  r.status===400&&(await invRow(rdId)).status==='deleted');
 // draft hold: save -> update (no duplicate) -> complete deletes draft, stock once
 const holdStock0=await stockQty(1,1); // baseline BEFORE reserve (2 x 8 = 16)
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,status:'draft',
  payment:10,receive:10,customer_note:'later',items:[{product_id:1,qty:2}]});
 const holdId=r.body.invoice.id;
 ok('hold draft saved, stock reserved',r.status===201&&await stockQty(1,1)===holdStock0-2
  &&await invLedger(holdId)===0);
 r=await call('PUT',`/api/drafts/${holdId}`,admin,{branch_id:1,customer_id:2,
  status:'draft',payment:20,receive:20,customer_note:'later2',
  items:[{product_id:1,qty:3}]}); // total 24, payment 20 within bill
 const holdRow=await invRow(holdId);
 ok('hold draft updated in place',r.status===200&&holdRow.status==='draft'
  &&Number(holdRow.payment)===20&&holdRow.customer_note==='later2'
  &&await stockQty(1,1)===holdStock0-3);
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,status:'completed',
  draft_id:holdId,payment:r.body.total_bill,receive:r.body.total_bill,
  items:[{product_id:1,qty:3}]});
 ok('resume complete: draft gone, stock deducted once',r.status===201
  &&!(await invRow(holdId))&&await stockQty(1,1)===holdStock0-3);
 // draft delete releases reserve; reserved stock blocks oversell
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,status:'draft',
  items:[{product_id:1,qty:1}]});
 const delDraftId=r.body.invoice.id,delStock0=await stockQty(1,1);
 r=await call('DELETE',`/api/drafts/${delDraftId}`,admin);
 ok('draft delete releases reserved stock',r.status===200&&await stockQty(1,1)===delStock0+1);
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,status:'draft',
  items:[{product_id:1,qty:99999}]});
 ok('draft oversell blocked',r.status===400);
 // draft delete permission gate: staff preset has draftlist view/edit only,
 // so own-draft delete is 403 and reserve stays; Admin-granted delete works.
 const gateStock0=await stockQty(2,1);
 r=await call('POST','/api/sales',staff,{branch_id:2,customer_id:2,status:'draft',
  items:[{product_id:1,qty:1}]});
 ok('staff draft saved, stock reserved',r.status===201
  &&await stockQty(2,1)===gateStock0-1);
 const gateDraftId=r.body.invoice.id;
 r=await call('DELETE',`/api/drafts/${gateDraftId}`,staff);
 ok('draft delete without permission 403, reserve kept',r.status===403
  &&await stockQty(2,1)===gateStock0-1&&!!(await invRow(gateDraftId)));
 r=await call('POST','/api/users',admin,{username:'draftdel',password:'Draftdel123',
  full_name:'Draft Deleter',role:'staff',branch_ids:[2],
  permissions:{home:['view'],newinvoice:['view','create'],
   draftlist:['view','edit','delete']}});
 ok('admin grants draft delete permission',r.status===201);
 const draftDelTok=(await login('draftdel','Draftdel123')).body.token;
 r=await call('POST','/api/sales',draftDelTok,{branch_id:2,customer_id:2,
  status:'draft',items:[{product_id:1,qty:1}]});
 const grantedDraftId=r.body.invoice.id;
 r=await call('DELETE',`/api/drafts/${grantedDraftId}`,draftDelTok);
 ok('granted draft delete releases reserve',r.status===200
  &&await stockQty(2,1)===gateStock0-1);
 r=await call('DELETE',`/api/drafts/${gateDraftId}`,admin); // cleanup staff draft
 ok('admin draft delete releases reserve',r.status===200
  &&await stockQty(2,1)===gateStock0);
 // Legacy draft (created before stock reserve, flag 0, stock never taken):
 // admin delete with browser-style empty JSON body must succeed and must
 // NOT inflate stock.
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,
  status:'draft',items:[{product_id:1,qty:2}]});
 const legacyDraftId=r.body.invoice.id;
 await pool.query(`UPDATE invoices SET stock_reserved=0 WHERE id=?`,[legacyDraftId]);
 await pool.query(`UPDATE branch_stock SET qty=qty+2
  WHERE branch_id=1 AND product_id=1`); // undo reserve = legacy state
 const legacyStock0=await stockQty(1,1);
 const delRaw=await app.inject({method:'DELETE',
  url:`/api/drafts/${legacyDraftId}`,
  headers:{authorization:`Bearer ${admin}`,'content-type':'application/json'}});
 ok('legacy draft delete (empty JSON body) ok, stock not inflated',
  delRaw.statusCode===200&&!(await invRow(legacyDraftId))
  &&await stockQty(1,1)===legacyStock0);
 // 2) Delegated creator cannot grant beyond own via custom role
 r=await call('POST','/api/roles',admin,{name:'Power Role',base_role:'manager',
  permissions:{home:['view'],expense:['view','create','edit','delete'],
   invoicelist:['view','create','edit','print']}});
 ok('power custom role created',r.status===201);
 const powerRoleId=r.body.role.id;
 r=await call('POST','/api/roles',admin,{name:'Small Role',base_role:'staff',
  permissions:{home:['view'],newinvoice:['view']}});
 const smallRoleId=r.body.role.id;
 r=await call('POST','/api/users',admin,{username:'deleg1',password:'Delegpass123',
  full_name:'Delegated One',role:'staff',branch_ids:[1],can_create_users:true,
  permissions:{home:['view'],newinvoice:['view','create'],invoicelist:['view','print']}});
 ok('delegated creator created',r.status===201);
 const delegTok=(await login('deleg1','Delegpass123')).body.token;
 r=await call('POST','/api/users',delegTok,{username:'sneak1',password:'Sneakpass123',
  full_name:'Sneak One',role_id:powerRoleId,branch_ids:[1],
  permissions:{home:['view']}});
 ok('delegated create with power role + small subset blocked 403',r.status===403);
 r=await call('POST','/api/users',delegTok,{username:'small1',password:'Smallpass123',
  full_name:'Small One',role_id:smallRoleId,branch_ids:[1]});
 ok('delegated create with subset role allowed',r.status===201);
 const small1Id=r.body.id;
 r=await call('PUT',`/api/users/${small1Id}`,delegTok,{role_id:powerRoleId,
  branch_ids:[1],permissions:{home:['view']}});
 ok('delegated edit to power role + small subset blocked 403',r.status===403);
 r=await call('PUT',`/api/users/${small1Id}`,delegTok,
  {permissions:{home:['view']},branch_ids:[1]});
 ok('delegated edit permissions on subset-role user allowed',r.status===200);
 // 3) Ledger account validation: inactive/missing/foreign-branch account
 r=await call('POST','/api/accounts',admin,{name:'Dead Account',type:'cash'});
 const deadAcc=r.body.id;
 r=await call('DELETE',`/api/accounts/${deadAcc}`,admin);
 ok('test account deactivated',r.status===200);
 const accStock0=await stockQty(1,1);
 r=await call('POST','/api/sales',admin,{branch_id:1,payment:8,account_id:deadAcc,
  items:[{product_id:1,qty:1}]});
 ok('sale with inactive account blocked 400',r.status===400
  &&/not active/.test(r.body.error.message));
 r=await call('POST','/api/sales',admin,{branch_id:1,payment:8,account_id:999999,
  items:[{product_id:1,qty:1}]});
 ok('sale with missing account blocked 400',r.status===400);
 ok('blocked sales: stock unchanged',await stockQty(1,1)===accStock0);
 r=await call('POST','/api/accounts',admin,
  {name:'Branch One Account',type:'cash',branch_id:1});
 const b1Acc=r.body.id;
 r=await call('POST','/api/sales',admin,{branch_id:2,payment:8,account_id:b1Acc,
  items:[{product_id:1,qty:1}]});
 ok('sale with other-branch account blocked 400',r.status===400
  &&/another branch/.test(r.body.error.message));
 r=await call('POST','/api/expenses',admin,
  {branch_id:1,title:'Bad Account Expense',amount:10,account_id:deadAcc});
 ok('expense with inactive account blocked 400',r.status===400);
 r=await call('POST','/api/transfers',admin,
  {from_account_id:1,to_account_id:deadAcc,branch_id:1,amount:10});
 ok('transfer to inactive account blocked 400',r.status===400);
 // stale default_account_id setting falls back to an active account
 await pool.query(`INSERT INTO settings(k,v) VALUES('default_account_id',?)
  ON DUPLICATE KEY UPDATE v=VALUES(v)`,[String(deadAcc)]);
 r=await call('POST','/api/sales',admin,{branch_id:1,payment:8,
  items:[{product_id:1,qty:1}]});
 ok('stale default account: POS sale still works on active fallback',
  r.status===201&&r.body.invoice.account_id!==deadAcc);
 await pool.query(`UPDATE settings SET v='1' WHERE k='default_account_id'`);
 // no active account at all: sale fails clearly, nothing changes
 await pool.query(`UPDATE accounts SET status='inactive'`);
 const noAccStock0=await stockQty(1,1);
 r=await call('POST','/api/sales',admin,{branch_id:1,payment:8,
  items:[{product_id:1,qty:1}]});
 ok('no active account: sale blocked with clear message',r.status===400
  &&/No active cash account/.test(r.body.error.message));
 ok('no active account: stock unchanged',await stockQty(1,1)===noAccStock0);
 await pool.query(`UPDATE accounts SET status='active' WHERE id IN (1,2)`);
 r=await call('POST','/api/sales',admin,{branch_id:1,payment:8,
  items:[{product_id:1,qty:1}]});
 ok('account reactivated: POS sale works again',r.status===201);

 // Custom Barcode: label-only, no stock/dashboard effect
 const cbStock0=await stockQty(1,1);
 r=await call('POST','/api/custom-barcodes',admin,{branch_id:1,name:'Custom Test Item',price:200,discount:20});
 ok('custom barcode create 201 + code',r.status===201&&/^CB\d+$/.test(r.body.code));
 const cbId=r.body.id;
 r=await call('POST','/api/custom-barcodes',admin,{branch_id:1,name:'Bad',price:100,discount:150});
 ok('custom barcode discount>price blocked 400',r.status===400);
 r=await call('GET','/api/custom-barcodes?branch_id=1',admin);
 ok('custom barcode list has item only',r.body.custom_barcodes.some(c=>c.id===cbId&&Number(c.price)===200));
 r=await call('PUT','/api/custom-barcodes/'+cbId,admin,{name:'Custom Test Item 2',price:250,discount:50});
 ok('custom barcode edit',r.status===200);
 ok('custom barcode no stock effect',await stockQty(1,1)===cbStock0);
 r=await call('DELETE','/api/custom-barcodes/'+cbId,admin);
 ok('custom barcode delete',r.status===200);
 // Login lockout: 5 fails on pos4
 for(let i=0;i<5;i++)await login('pos4','wrongpass');
 r=await login('pos4','Pos4pass123');ok('login lockout 429',r.status===429);
 console.log(`\nALL ${pass} INTEGRATION TESTS PASS`);
 await app.close();await pool.end();
})().catch(async e=>{console.error('FAIL',e);try{await pool.end();}catch{}process.exit(1);});
