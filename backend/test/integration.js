'use strict';
/* Integration test against a DISPOSABLE MariaDB test DB only.
   Env: DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME JWT_SECRET
        TEST_ADMIN_PASSWORD TEST_STAFF_PASSWORD (fixture users only) */
if(!process.env.TEST_ADMIN_PASSWORD||!process.env.TEST_STAFF_PASSWORD)
 throw new Error('Set TEST_ADMIN_PASSWORD and TEST_STAFF_PASSWORD for the disposable test DB');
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
 r=await login('admin',process.env.TEST_ADMIN_PASSWORD);ok('admin login',r.status===200&&r.body.token);
 const admin=r.body.token;ok('admin permissions all',!!r.body.user.permissions.adminpanel);
 r=await login('staff1',process.env.TEST_STAFF_PASSWORD);const staff=r.body.token;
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
 // Product Purchase form: challan/invoice/date, per-product discount+note,
 // payment method/category/amount, stock+due+ledger sync exact.
 const ppStock0=Number((await pool.query(
  `SELECT qty FROM branch_stock WHERE branch_id=1 AND product_id=1`))[0][0].qty);
 r=await call('POST','/api/purchases',admin,{branch_id:1,supplier_id:supId,
  challan_no:'CH-TEST-1',purchase_date:'2026-12-23',account_id:1,
  expense_category:'Purchase Cost',payment:50,
  items:[{product_id:1,qty:10,buy_price:7,sell_price:10,discount:4,note:'Too much'}]});
 ok('purchase item discount below buy blocked',r.status===400);
 r=await call('POST','/api/purchases',admin,{branch_id:1,supplier_id:supId,
  challan_no:'CH-TEST-1',purchase_date:'2026-12-23',account_id:1,
  expense_category:'Purchase Cost',payment:50,
  items:[{product_id:1,qty:10,buy_price:7,sell_price:10,discount:2,note:'Fresh stock'}]});
 ok('product purchase total 70 due 20 challan kept',r.status===201
  &&r.body.total_amount===70&&r.body.due===20&&r.body.challan_no==='CH-TEST-1'
  &&/^PUR-/.test(r.body.purchase_no)
  &&r.body.items[0].total_buy_price===70&&r.body.items[0].total_sell_price===100
  &&r.body.items[0].discount===2&&r.body.items[0].note==='Fresh stock');
 const ppId=r.body.id;
 const ppRow=(await pool.query(
  `SELECT p.purchase_date,p.expense_category,p.account_id,pi.discount,pi.note,
   bs.qty,bs.discount branch_discount
   FROM purchases p JOIN purchase_items pi ON pi.purchase_id=p.id
   JOIN branch_stock bs ON bs.branch_id=p.branch_id AND bs.product_id=pi.product_id
   WHERE p.id=?`,[ppId]))[0][0];
 ok('purchase item discount/note + branch discount saved',
  String(ppRow.purchase_date).slice(0,10)==='2026-12-23'
  &&ppRow.expense_category==='Purchase Cost'&&Number(ppRow.account_id)===1
  &&Number(ppRow.discount)===2&&ppRow.note==='Fresh stock'
  &&Number(ppRow.qty)===ppStock0+10&&Number(ppRow.branch_discount)===2);
 const ppLedger=Number((await pool.query(
  `SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE ref_type='purchase' AND ref_id=?`,
  [ppId]))[0][0].s);
 ok('product purchase ledger -50 supplier due 20',ppLedger===-50);
 r=await call('GET',`/api/suppliers/${supId}/report`,admin);
 ok('product purchase supplier due sync 20',r.body.current_due===20);
 r=await call('DELETE',`/api/purchases/${ppId}`,admin,{cause:'Integration test cleanup'});
 ok('product purchase cleanup delete',r.status===200);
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
 r=await call('DELETE',`/api/purchases/${vatPur}`,admin,{cause:'Integration test cleanup'});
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
 r=await call('DELETE',`/api/purchases/${delPur}`,admin,{cause:'Integration test cleanup'});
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
 // Exchange requires a new product: return-only via exchange is rejected
 // and changes nothing (partial return goes through the Return path).
 r=await call('POST',`/api/invoices/${excInv}/exchange`,admin,
  {returned_items:[{product_id:6,qty:5}],new_items:[],settle:'cash'});
 ok('exchange without new product rejected',
  r.status===400&&/Add a new product to exchange/.test(r.body.error.message));
 const excGuardRow=(await pool.query(
  `SELECT total_bill,payment,returned_amount FROM invoices WHERE id=?`,
  [excInv]))[0][0];
 ok('rejected exchange changes nothing',
  Number(excGuardRow.total_bill)===1260&&Number(excGuardRow.payment)===1260
  &&Number(excGuardRow.returned_amount)===0);
 // Return 5 Tea (600), add 1 Pran Chips (final 8): line 608, discount/VAT
 // scale to 50.67/55.73, transport fixed: total 663.06, refund 596.94.
 r=await call('POST',`/api/invoices/${excInv}/exchange`,admin,
  {returned_items:[{product_id:6,qty:5}],
   new_items:[{product_id:1,qty:1}],settle:'cash'});
 ok('exchange scales discount/VAT: total 663.06 refund 596.94',
  r.status===200&&r.body.total_bill===663.06&&r.body.refund===596.94
  &&r.body.due===0);
 const excRow=(await pool.query(
  `SELECT subtotal,discount,vat,transport,total_bill,payment,due,cost_total
   FROM invoices WHERE id=?`,[excInv]))[0][0];
 ok('exchange invoice fields sync',
  Number(excRow.subtotal)===608&&Number(excRow.discount)===50.67
  &&Number(excRow.vat)===55.73&&Number(excRow.transport)===50
  &&Number(excRow.payment)===663.06&&Number(excRow.cost_total)===57);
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
 // HRM: employee, attendance upsert, salary isolated from supershop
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
 ok('salary payment creates no cash ledger',
  await ledgerSum(`ref_type='salary_payment' AND ref_id=?`,[salId])===0);
 const salExp=(await pool.query(
  `SELECT COUNT(*) c FROM expenses WHERE category='Salary' AND amount=20000
   AND status='active'`))[0][0].c;
 ok('salary payment creates no expense row',Number(salExp)===0);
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
 // Warehouse complete: profile/overview, put-away allocation, transfer
 // Draft->Pending->In Transit->Received with discrepancy, bin transfer.
 r=await call('PUT',`/api/warehouses/${whId}`,admin,
  {code:'WH-01',warehouse_type:'Main Warehouse',phone:'01XXX-700001',
   manager_name:'Store Keeper',capacity:1000});
 ok('warehouse profile update',r.status===200);
 r=await call('POST','/api/warehouses',admin,
  {branch_id:2,name:'Branch Warehouse',code:'WH-02',
   warehouse_type:'Retail Branch',manager_name:'Branch Keeper'});
 ok('destination warehouse create',r.status===201);const wh2Id=r.body.id;
 r=await call('POST','/api/warehouses',admin,
  {branch_id:1,name:'Duplicate Code',code:'WH-01'});
 ok('warehouse duplicate code 409',r.status===409);
 const whStockQty=async(wh,product)=>Number((await pool.query(
  `SELECT COALESCE((SELECT qty FROM warehouse_stock
    WHERE warehouse_id=? AND product_id=?),0) q`,[wh,product]))[0][0].q);
 const wFrom0=await stockQty(1,1),wTo0=await stockQty(2,1);
 r=await call('POST','/api/product-racks',admin,
  {product_id:1,branch_id:1,rack_id:rackId,bin:'A-03',qty:5,batch_no:'B-1'});
 ok('rack put-away qty 5',r.status===201&&Number(r.body.qty)===5);
 const praId=r.body.id;
 ok('put-away allocates warehouse stock, branch unchanged',
  await whStockQty(whId,1)===5&&await stockQty(1,1)===wFrom0);
 r=await call('GET','/api/warehouses?branch_id=1',admin);
 const whRow=r.body.data.find(w=>w.id===whId);
 ok('warehouse overview products/qty/value/low',
  Number(whRow.total_products)>=1&&Number(whRow.total_qty)>=5
  &&Number(whRow.stock_value)>=35&&whRow.code==='WH-01'
  &&whRow.manager_name==='Store Keeper');
 r=await call('POST','/api/stock-transfers',admin,
  {from_branch_id:1,to_branch_id:2,from_warehouse_id:whId,
   to_warehouse_id:wh2Id,transfer_date:todayStr,reference_no:'REF-WH-1',
   driver_name:'Driver One',vehicle_no:'DHA-1234',transport_cost:100,
   status:'draft',items:[{product_id:1,qty:4,batch_no:'B-1'}]});
 ok('transfer draft create',r.status===201&&r.body.status==='draft');
 const wTr=r.body.id;
 ok('draft stock unchanged',await stockQty(1,1)===wFrom0
  &&await stockQty(2,1)===wTo0);
 r=await call('POST',`/api/stock-transfers/${wTr}/dispatch`,admin,{});
 ok('draft dispatch blocked',r.status===400);
 r=await call('POST',`/api/stock-transfers/${wTr}/submit`,admin,{});
 ok('transfer submit pending',r.body.status==='pending');
 r=await call('POST',`/api/stock-transfers/${wTr}/dispatch`,admin,{});
 ok('transfer dispatch in transit',r.body.status==='in_transit');
 ok('dispatch source minus branch+warehouse, dest unchanged',
  await stockQty(1,1)===wFrom0-4&&await whStockQty(whId,1)===1
  &&await stockQty(2,1)===wTo0&&await whStockQty(wh2Id,1)===0);
 ok('transport cost expense+ledger -100',
  await ledgerSum(`ref_type='stock_transfer' AND ref_id=?`,[wTr])===-100);
 const wItem=(await pool.query(
  `SELECT id FROM stock_transfer_items WHERE transfer_id=?`,[wTr]))[0][0].id;
 r=await call('POST',`/api/stock-transfers/${wTr}/receive`,admin,
  {items:[{id:wItem,received_qty:3,damage_qty:1,
    discrepancy_note:'1 damaged'}],discrepancy_note:'1 damaged in transit'});
 ok('transfer receive with discrepancy',r.status===200&&r.body.status==='received');
 ok('receive dest plus received only branch+warehouse',
  await stockQty(2,1)===wTo0+3&&await whStockQty(wh2Id,1)===3
  &&await stockQty(1,1)===wFrom0-4);
 r=await call('GET','/api/stock-transfers?status=received',admin);
 ok('received transfer fields synced',
  r.body.data.some(t=>t.id===wTr&&t.reference_no==='REF-WH-1'
   &&t.driver_name==='Driver One'&&Number(t.items[0].received_qty)===3
   &&Number(t.items[0].damage_qty)===1));
 // Cancel in-transit restocks source and reverses transport cost
 const cFrom0=await stockQty(1,1);
 r=await call('POST','/api/stock-transfers',admin,
  {from_branch_id:1,to_branch_id:2,from_warehouse_id:whId,
   to_warehouse_id:wh2Id,transport_cost:50,
   items:[{product_id:1,qty:1}]});
 const cTr=r.body.id;
 await call('POST',`/api/stock-transfers/${cTr}/dispatch`,admin,{});
 ok('cancel setup dispatched -1',await stockQty(1,1)===cFrom0-1);
 r=await call('POST',`/api/stock-transfers/${cTr}/cancel`,admin,{});
 ok('cancel in-transit restocks + cost reversed',
  r.body.status==='cancelled'&&await stockQty(1,1)===cFrom0
  &&await ledgerSum(`ref_type='stock_transfer' AND ref_id=?`,[cTr])===0);
 // Rack hierarchy + bin transfer (branch stock unchanged)
 r=await call('POST','/api/racks',admin,
  {branch_id:1,warehouse_id:whId,name:'Rack B',code:'R02',zone:'A',
   aisle:'A1',shelf:'S03',capacity_qty:100});
 ok('rack hierarchy location code',r.status===201
  &&r.body.location_code==='WH-01-A-A1-R02-S03');
 const rack2Id=r.body.id;
 const binBranch0=await stockQty(1,1);
 r=await call('POST','/api/product-racks/bin-transfer',admin,
  {assignment_id:praId,to_rack_id:rack2Id,bin:'B-01',batch_no:'B-1'});
 ok('bin transfer location updated stock unchanged',
  r.status===200&&r.body.full_location_code==='WH-01-A-A1-R02-S03-B-01'
  &&await stockQty(1,1)===binBranch0&&await whStockQty(whId,1)===1);
 r=await call('GET','/api/bootstrap',admin);
 ok('bootstrap warehouse stock + assignments',
  r.body.warehouse_stock.some(x=>x.warehouse_id===wh2Id&&Number(x.qty)===3)
  &&r.body.product_racks.some(x=>x.id===praId&&Number(x.qty)===5
   &&x.rack_id===rack2Id));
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
 ok('booking advance isolated: no ledger row',
  await ledgerSum(`ref_type='advance_booking' AND ref_id=?`,[bkId])===0);
 r=await call('POST',`/api/advance-bookings/${bkId}/convert`,admin,{payment:100});
 ok('booking convert payment 200 due 40 invoice',
  r.status===200&&r.body.payment===200&&r.body.due===40&&!!r.body.invoice_no);
 const bkInvId=r.body.invoice_id;
 ok('booking convert stock -2',await stockQty(1,6)===bkStock0-2);
 ok('booking convert ledger full payment +200 once',
  await ledgerSum(`type='sale' AND ref_type='invoice' AND ref_id=?`,[bkInvId])===200);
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
 ok('booking cancel refund isolated: no ledger row',
  await ledgerSum(`ref_type='advance_booking' AND ref_id=?`,[bk2])===0);
 r=await call('POST',`/api/advance-bookings/${bk2}/cancel`,admin,{});
 ok('booking re-cancel blocked',r.status===400);
 // Reserve: booking all branch stock blocks POS sale; cancel releases.
 const bkResStock=await stockQty(1,6);
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,customer_id:2,
  advance:0,items:[{product_id:6,qty:bkResStock}]});
 ok('reserve booking created',r.status===201&&r.body.reserve_stock===1);
 const bkRes=r.body.id,bkResTotal=r.body.total;
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,
  payment:120,items:[{product_id:6,qty:1}]});
 ok('reserved stock cannot be sold on POS',r.status===400
  &&/Out of stock|Not enough stock/.test(r.body.error.message));
 r=await call('POST',`/api/advance-bookings/${bkRes}/convert`,admin,
  {payment:bkResTotal+1});
 ok('convert overpayment blocked, no silent cap',r.status===400
  &&/Payment is too much/.test(r.body.error.message));
 r=await call('POST',`/api/advance-bookings/${bkRes}/cancel`,admin,{});
 ok('reserve booking cancel releases stock',r.status===200);
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:2,
  payment:120,items:[{product_id:6,qty:1}]});
 ok('released stock sells again',r.status===201);
 const bkResInv=r.body.invoice.id;
 r=await call('DELETE',`/api/invoices/${bkResInv}`,admin,
  {cause:'Integration test cleanup'});
 ok('reserve release sale cleanup',r.status===200
  &&await stockQty(1,6)===bkResStock);
 // Deleted product: delete blocked while booked; legacy inactive
 // product convert is a graceful 400, booking stays open.
 r=await call('POST','/api/products',admin,{name:'Booking Delete Product',
  barcode:'BKDEL1',group_name:'General',unit:'Pcs',buy_price:5,
  sell_price:10,stocks:[{branch_id:1,qty:0}]});
 const bkDelPid=r.body.id||r.body.product?.id;
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,customer_id:2,
  advance:5,items:[{product_id:bkDelPid,qty:1}]});
 const bkDel=r.body.id;
 ok('stock-out booking for delete test',r.status===201);
 r=await callDel('/api/products/'+bkDelPid,admin);
 ok('product with open booking delete blocked',r.status===400
  &&/open advance booking/.test(r.body.error.message));
 await pool.query(`UPDATE products SET status='inactive' WHERE id=?`,
  [bkDelPid]);
 r=await call('POST',`/api/advance-bookings/${bkDel}/convert`,admin,
  {payment:5});
 ok('deleted product convert graceful, no crash',r.status===400
  &&/was deleted/.test(r.body.error.message));
 const bkDelRow=(await pool.query(
  `SELECT status FROM advance_bookings WHERE id=?`,[bkDel]))[0][0];
 ok('deleted product booking still open',bkDelRow.status==='booked');
 r=await call('POST',`/api/advance-bookings/${bkDel}/cancel`,admin,{});
 ok('deleted product booking cancel refunds advance',
  r.status===200&&r.body.refund===5);
 // Booking rate locked to final price, discount floor = purchase price
 // (Tea Leaf sell 120 branch1 final 120; buy may be mutated by earlier
 // product-update tests, so read it live)
 const bkBuy=Number((await pool.query(
  `SELECT buy_price FROM products WHERE id=6`))[0][0].buy_price);
 const bkMaxDisc=120-bkBuy;
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,
  customer_name:'Booking Named',phone:'01700000001',advance:0,
  items:[{product_id:6,qty:1,rate:1}]});
 ok('booking typed name creates customer, rate tamper ignored total 120',
  r.status===201&&r.body.total===120&&!!r.body.customer_id
  &&r.body.items[0].rate===120);const bkNamed=r.body.id;
 const bkNamedCust=r.body.customer_id;
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,
  customer_name:'Booking Named',phone:'01700000001',advance:0,
  items:[{product_id:6,qty:1,discount:bkMaxDisc+1}]});
 ok('booking discount below purchase blocked',r.status===400);
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,
  customer_name:'Booking Named',phone:'01700000001',advance:0,
  items:[{product_id:6,qty:1,discount:bkMaxDisc}]});
 ok('booking max discount total = purchase price, customer reused',
  r.status===201&&r.body.total===bkBuy&&r.body.customer_id===bkNamedCust);
 const bkDisc=r.body.id;
 // Screenshot case: named customer, extra payment later, due remains ->
 // converts, no walking message, due stays on the customer
 const bkStock1=await stockQty(1,6);
 r=await call('POST',`/api/advance-bookings/${bkNamed}/convert`,admin,
  {payment:50});
 ok('named booking extra 50 converts due 70 no walking block',
  r.status===200&&r.body.due===70&&r.body.customer_id===bkNamedCust);
 ok('named convert stock -1 ledger +50',
  await stockQty(1,6)===bkStock1-1
  &&await ledgerSum(`type='sale' AND ref_type='invoice' AND ref_id=?`,
   [r.body.invoice_id])===50);
 const namedDue=(await pool.query(
  `SELECT COALESCE(SUM(due),0) d FROM invoices
   WHERE customer_id=? AND status='completed'`,[bkNamedCust]))[0][0];
 ok('named customer due sync 70',Number(namedDue.d)===70);
 r=await call('POST',`/api/advance-bookings/${bkDisc}/convert`,admin,
  {payment:bkBuy});
 ok('discount booking extra covers due converts due 0',
  r.status===200&&r.body.due===0);
 const discInv=(await pool.query(
  `SELECT subtotal,discount,total_bill FROM invoices WHERE id=?`,
  [r.body.invoice_id]))[0][0];
 ok('discount invoice subtotal 120 discount max total = buy',
  Number(discInv.subtotal)===120&&Number(discInv.discount)===bkMaxDisc
  &&Number(discInv.total_bill)===bkBuy);
 // Legacy booking: typed name but customer_id NULL -> convert links it
 const legacy=await pool.query(
  `INSERT INTO advance_bookings(booking_no,branch_id,customer_id,
   customer_name,phone,total,advance,due,status)
   VALUES('BKG-LEGACY1',1,NULL,'Legacy Named','01700000002',120,0,120,'booked')`);
 const legacyId=legacy[0].insertId;
 await pool.query(`INSERT INTO advance_booking_items
  (booking_id,product_id,product_name,rate,discount,qty,line_total)
  VALUES(?,6,'Tea Leaf 200g',120,0,1,120)`,[legacyId]);
 r=await call('POST',`/api/advance-bookings/${legacyId}/convert`,admin,
  {payment:50});
 ok('legacy named booking converts due 70 customer linked',
  r.status===200&&r.body.due===70&&!!r.body.customer_id
  &&r.body.customer_name==='Legacy Named');
 // True walking customer: partial extra blocked, full extra converts
 r=await call('POST','/api/advance-bookings',admin,{branch_id:1,
  customer_name:'Walking Customer',advance:0,
  items:[{product_id:6,qty:1}]});
 ok('walking booking no customer id',r.status===201&&!r.body.customer_id);
 const bkWalk=r.body.id;
 r=await call('POST',`/api/advance-bookings/${bkWalk}/convert`,admin,
  {payment:50});
 ok('walking partial extra blocked due message',r.status===400
  &&/Walking customer cannot keep due/.test(r.body.error.message));
 r=await call('POST',`/api/advance-bookings/${bkWalk}/convert`,admin,
  {payment:120});
 ok('walking full extra converts due 0',r.status===200&&r.body.due===0);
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
 r=await call('DELETE',`/api/invoices/${rcId}`,admin,{cause:'Integration test cleanup'});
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
 r=await call('DELETE',`/api/invoices/${rrId}`,admin,{cause:'Integration test cleanup'});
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
 r=await call('DELETE',`/api/invoices/${rdId}`,admin,{cause:'Integration test cleanup'});
 ok('draft invoice delete',r.status===200
  &&(await invRow(rdId)).deleted_from_status==='draft');
 r=await call('POST',`/api/invoices/${rdId}/restore`,admin,{});
 ok('draft restore re-reserves, no ledger move',
  r.status===200&&r.body.status==='draft'
  &&(await invRow(rdId)).status==='draft'
  &&await invLedger(rdId)===0&&await stockQty(1,1)===rdStock0);
 // legacy deleted invoice (no status tracking): restore blocked, stays deleted
 await pool.query(`UPDATE invoices SET deleted_from_status=NULL WHERE id=?`,[rdId]);
 r=await call('DELETE',`/api/invoices/${rdId}`,admin,{cause:'Integration test cleanup'}); // draft -> deleted again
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
 // draft cancel: POS staff preset can cancel his OWN held draft (stock
 // back, no ledger), but never another user's draft.
 const gateStock0=await stockQty(2,1);
 r=await call('POST','/api/sales',staff,{branch_id:2,customer_id:2,status:'draft',
  payment:8,items:[{product_id:1,qty:1}]});
 ok('staff draft saved, stock held, no money moved',r.status===201
  &&await stockQty(2,1)===gateStock0-1&&await invLedger(r.body.invoice.id)===0);
 const gateDraftId=r.body.invoice.id;
 r=await call('POST','/api/sales',admin,{branch_id:2,customer_id:2,status:'draft',
  items:[{product_id:1,qty:1}]});
 const otherDraftId=r.body.invoice.id;
 r=await call('DELETE',`/api/drafts/${otherDraftId}`,staff);
 ok('staff cannot cancel another user draft 403, reserve kept',r.status===403
  &&await stockQty(2,1)===gateStock0-2&&!!(await invRow(otherDraftId)));
 r=await call('DELETE',`/api/drafts/${otherDraftId}`,admin);
 ok('admin draft cancel releases reserve',r.status===200
  &&await stockQty(2,1)===gateStock0-1);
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
 r=await call('DELETE',`/api/drafts/${gateDraftId}`,staff); // POS user cancels own hold
 ok('staff cancels own draft, stock back, no ledger',r.status===200
  &&await stockQty(2,1)===gateStock0&&await invLedger(gateDraftId)===0);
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
 // 2b) Permission-fix regressions: preset escalation via edit, branch-only
 // edit keeping permissions, reset of a promoted user, branch validation,
 // revoked creator detail access.
 r=await call('POST','/api/users',delegTok,{username:'child1',password:'Childpass123',
  full_name:'Child One',role:'staff',branch_ids:[1],
  permissions:{home:['view'],newinvoice:['view']}});
 ok('delegated creates plain subset child',r.status===201);
 const child1Id=r.body.id;
 r=await call('PUT',`/api/users/${child1Id}`,delegTok,
  {preset:'manager',branch_ids:[1]});
 ok('delegated edit explicit manager preset blocked 403',r.status===403);
 r=await call('PUT',`/api/users/${child1Id}`,delegTok,
  {role:'manager',branch_ids:[1]});
 ok('delegated role-only edit allowed, no implicit preset',r.status===200);
 r=await call('GET',`/api/users/${child1Id}`,admin);
 ok('role-only edit: permissions unchanged, not manager preset',
  r.body.user.role==='manager'
  &&JSON.stringify(r.body.user.permissions.home)===JSON.stringify(['view'])
  &&JSON.stringify(r.body.user.permissions.newinvoice)===JSON.stringify(['view'])
  &&!r.body.user.permissions.expense&&!r.body.user.permissions.collection);
 r=await call('PUT',`/api/users/${child1Id}`,admin,{branch_ids:[1]});
 ok('admin branch-only edit allowed',r.status===200);
 r=await call('GET',`/api/users/${child1Id}`,admin);
 ok('branch-only edit: permissions unchanged, not staff preset',
  JSON.stringify(r.body.user.permissions.newinvoice)===JSON.stringify(['view'])
  &&!r.body.user.permissions.collection&&!r.body.user.permissions.expense);
 r=await call('POST',`/api/users/${child1Id}/reset-password`,delegTok,
  {password:'Childpass456'});
 ok('creator reset within scope allowed',r.status===200);
 r=await call('PUT',`/api/users/${child1Id}`,admin,
  {permissions:{home:['view'],expense:['view','delete']},branch_ids:[1]});
 ok('admin promotes child beyond creator',r.status===200);
 r=await call('POST',`/api/users/${child1Id}/reset-password`,delegTok,
  {password:'Childpass789'});
 ok('creator reset promoted user blocked 403',r.status===403);
 r=await call('POST',`/api/users/${child1Id}/reset-password`,admin,
  {password:'Childpass789'});
 ok('admin reset promoted user allowed',r.status===200);
 r=await call('PUT',`/api/users/${child1Id}`,admin,
  {permissions:{home:['view']},branch_ids:[1,2]});
 ok('admin adds foreign branch to child',r.status===200);
 r=await call('POST',`/api/users/${child1Id}/reset-password`,delegTok,
  {password:'Childpass000'});
 ok('creator reset branch-promoted user blocked 403',r.status===403);
 r=await call('PUT',`/api/users/${child1Id}`,admin,{branch_ids:[1]});
 ok('admin restores child branch',r.status===200);
 r=await call('POST','/api/users',admin,{username:'badbranch1',
  password:'Badbranch123',full_name:'Bad Branch',role:'staff',
  branch_ids:[999999],permissions:{home:['view']}});
 ok('create with missing branch clean 400',r.status===400
  &&/branch/i.test(r.body.error.message)
  &&!/Something went wrong/.test(r.body.error.message));
 r=await call('POST','/api/branches',admin,
  {name:'Inactive Branch Test',status:'inactive'});
 ok('inactive branch created',r.status===201);
 const inactiveBranchId=r.body.id;
 r=await call('POST','/api/users',admin,{username:'badbranch2',
  password:'Badbranch123',full_name:'Bad Branch Two',role:'staff',
  branch_ids:[inactiveBranchId],permissions:{home:['view']}});
 ok('create with inactive branch blocked 400',r.status===400
  &&/inactive/i.test(r.body.error.message));
 r=await call('PUT',`/api/users/${child1Id}`,admin,{branch_ids:[999999]});
 ok('edit to missing branch clean 400',r.status===400
  &&/branch/i.test(r.body.error.message));
 r=await call('PUT',`/api/users/${child1Id}`,admin,
  {branch_ids:[1,inactiveBranchId]});
 ok('edit assigning inactive branch blocked 400',r.status===400
  &&/inactive/i.test(r.body.error.message));
 r=await call('POST','/api/users',admin,{username:'deleg2',
  password:'Deleg2pass123',full_name:'Delegated Two',role:'staff',
  branch_ids:[1],can_create_users:true,
  permissions:{home:['view'],newinvoice:['view','create']}});
 ok('second delegated creator created',r.status===201);
 const deleg2Id=r.body.id;
 let deleg2Tok=(await login('deleg2','Deleg2pass123')).body.token;
 r=await call('POST','/api/users',deleg2Tok,{username:'child2',
  password:'Child2pass123',full_name:'Child Two',role:'staff',
  branch_ids:[1],permissions:{home:['view']}});
 ok('deleg2 creates child2',r.status===201);
 const child2Id=r.body.id;
 r=await call('GET',`/api/users/${child2Id}`,deleg2Tok);
 ok('creator detail allowed while can_create_users',r.status===200);
 r=await call('PUT',`/api/users/${deleg2Id}`,admin,{can_create_users:false});
 ok('admin revokes can_create_users',r.status===200);
 deleg2Tok=(await login('deleg2','Deleg2pass123')).body.token;
 r=await call('GET',`/api/users/${child2Id}`,deleg2Tok);
 ok('revoked creator detail of own created user blocked 403',r.status===403);
 r=await call('GET',`/api/users/${deleg2Id}`,deleg2Tok);
 ok('self detail still allowed without can_create_users',r.status===200);
 r=await call('GET',`/api/users/${child2Id}`,admin);
 ok('admin detail allowed',r.status===200);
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

 // ---- Delete audit: every entity, browser-style body-less DELETE ----
 const callDel=async(url,token,cause)=>{const r=await app.inject({method:'DELETE',url,
  payload:cause?{cause}:undefined,
  headers:{authorization:`Bearer ${token}`,'content-type':'application/json'}});
  return{status:r.statusCode,body:r.json()};};
 const noGeneric=r=>!/Something went wrong/.test(r.body?.error?.message||'');
 r=await call('POST','/api/customers',admin,{name:'Delete Test Customer',mobile:'01900000001'});
 const dcId=r.body.customer.id;
 r=await callDel('/api/customers/'+dcId,admin);
 ok('customer delete body-less',r.status===200);
 r=await callDel('/api/customers/999999',admin);
 ok('customer delete missing: clear 404',r.status===404&&noGeneric(r)
  &&/Customer not found/.test(r.body.error.message));
 r=await call('POST','/api/suppliers',admin,{company_name:'Delete Test Supplier'});
 const dsId=r.body.id;
 r=await callDel('/api/suppliers/'+dsId,admin);
 ok('supplier delete body-less',r.status===200);
 r=await call('POST','/api/products',admin,{name:'Delete Test Product',barcode:'DEL001',
  group_name:'General',unit:'Pcs',buy_price:5,sell_price:10,stocks:[{branch_id:1,qty:3}]});
 const dpId=r.body.id||r.body.product?.id;
 r=await callDel('/api/products/'+dpId,admin);
 ok('product with stock delete blocked',r.status===400
  &&/still has stock \(3\)/.test(r.body.error.message));
 r=await call('PUT','/api/products/'+dpId+'/stock',admin,{branch_id:1,qty:0});
 ok('product stock cleared',r.status===200);
 r=await callDel('/api/products/'+dpId,admin);
 ok('product delete body-less',r.status===200);
 r=await call('POST','/api/product-groups',admin,{name:'DeleteCat'});
 const dgId=r.body.id;
 r=await callDel('/api/product-groups/'+dgId,admin);
 ok('product category delete',r.status===200);
 r=await call('POST','/api/product-units',admin,{name:'DeleteUnit'});
 r=await callDel('/api/product-units/'+r.body.id,admin);
 ok('product unit delete',r.status===200);
 r=await call('POST','/api/customer-groups',admin,{name:'DeleteCustCat'});
 r=await callDel('/api/customer-groups/'+r.body.id,admin);
 ok('customer category delete',r.status===200);
 for(const route of['supplier-groups','income-heads','expense-heads','expense-subheads']){
  await call('POST','/api/'+route,admin,{name:'DeleteHead'});
  r=await callDel('/api/'+route+'/DeleteHead',admin);
  ok(route+' delete by name',r.status===200);
  r=await callDel('/api/'+route+'/DeleteHead',admin);
  ok(route+' delete again idempotent',r.status===200);}
 r=await call('POST','/api/accounts',admin,{name:'Delete Test Account'});
 r=await callDel('/api/accounts/'+r.body.id,admin);
 ok('account delete',r.status===200);
 r=await call('POST','/api/expenses',admin,{branch_id:1,title:'Delete Expense',amount:25});
 const deId=r.body.id;
 const expLedger0=await ledgerSum(
  `ref_type='expense' AND ref_id=?`,[deId]);
 r=await callDel('/api/expenses/'+deId,admin,'Wrong expense entry');
 ok('expense delete + ledger nets zero',r.status===200&&expLedger0===-25
  &&await ledgerSum(`ref_type='expense' AND ref_id=?`,[deId])===0);
 r=await call('POST','/api/transfers',admin,
  {from_account_id:1,to_account_id:2,branch_id:1,amount:40});
 const dtId=r.body.id;
 r=await callDel('/api/transfers/'+dtId,admin,'Wrong transfer entry');
 ok('transfer delete + ledger nets zero',r.status===200
  &&await ledgerSum(`ref_type='transfer' AND ref_id=?`,[dtId])===0);
 // collection delete: due returns exactly
 r=await call('POST','/api/customers',admin,{name:'Collect Delete Customer',mobile:'01900000002'});
 const ccId=r.body.customer.id;
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:ccId,payment:0,
  items:[{product_id:1,qty:2}]}); // due 16
 const ccInv=r.body.invoice.id;
 r=await call('POST','/api/collections',admin,{customer_id:ccId,branch_id:1,amount:16});
 const colId=r.body.id;
 ok('collection clears due before delete',r.body.current_due===0);
 r=await callDel('/api/collections/'+colId,admin,'Wrong collection entry');
 ok('collection delete',r.status===200);
 r=await call('GET','/api/customers/'+ccId,admin);
 ok('collection delete: due back 16',Number(r.body.customer.previous_due)===16);
 r=await callDel('/api/invoices/'+ccInv,admin,'Due invoice created by mistake'); // cleanup due invoice
 ok('invoice delete body-less',r.status===200);
 r=await callDel('/api/invoices/'+ccInv+'/permanent',admin,'Permanent cleanup');
 ok('recycle permanent delete',r.status===200);
 r=await call('POST','/api/invoices/'+ccInv+'/restore',admin,{});
 ok('permanent deleted invoice gone 404 clear',r.status===404&&noGeneric(r));
 // supplier payment delete: due returns
 r=await call('POST','/api/suppliers',admin,{company_name:'Pay Delete Supplier',opening_due:90});
 const psId=r.body.id;
 r=await call('POST','/api/supplier-payments',admin,{supplier_id:psId,branch_id:1,amount:90});
 const spId=r.body.id;
 ok('supplier payment clears due',r.body.current_due===0);
 r=await callDel('/api/supplier-payments/'+spId,admin,'Wrong supplier payment');
 ok('supplier payment delete',r.status===200);
 r=await call('GET','/api/suppliers/'+psId+'/report',admin);
 ok('supplier payment delete: due back 90',Number(r.body.current_due)===90);
 // warehouse / rack / employee / salary delete
 r=await call('POST','/api/warehouses',admin,{branch_id:1,name:'Delete Warehouse'});
 r=await callDel('/api/warehouses/'+r.body.id,admin);
 ok('warehouse delete',r.status===200);
 r=await call('POST','/api/racks',admin,{branch_id:1,name:'Delete Rack',code:'DR1'});
 r=await callDel('/api/racks/'+r.body.id,admin);
 ok('rack delete',r.status===200);
 r=await call('POST','/api/employees',admin,{branch_id:1,name:'Delete Employee',salary:1000});
 const delEmpId=r.body.id;
 r=await call('POST','/api/salary-payments',admin,
  {employee_id:delEmpId,amount:1000,month_label:'Dec 2026'});
 const delSalId=r.body.id;
 r=await callDel('/api/salary-payments/'+delSalId,admin);
 ok('salary payment delete creates no ledger',r.status===200
  &&await ledgerSum(`ref_type='salary_payment' AND ref_id=?`,[delSalId])===0);
 r=await callDel('/api/employees/'+delEmpId,admin);
 ok('employee delete',r.status===200);
 // branch + user delete; branch delete needs password re-entry,
 // branch with data blocked clearly even with the right password
 r=await call('POST','/api/branches',admin,{name:'Delete Branch Test'});
 const dbId=r.body.id;
 r=await callDel('/api/branches/'+dbId,admin);
 ok('branch delete without password blocked',r.status===400
  &&/Password is required/.test(r.body.error.message));
 r=await call('DELETE','/api/branches/'+dbId,admin,{password:'wrong-password'});
 ok('branch delete wrong password blocked',r.status===400
  &&/Incorrect password/.test(r.body.error.message)&&noGeneric(r));
 r=await call('GET','/api/branches',admin);
 ok('branch still exists after wrong password',
  r.body.branches.some(b=>b.id===dbId));
 r=await call('DELETE','/api/branches/'+dbId,admin,{password:process.env.TEST_ADMIN_PASSWORD});
 ok('empty branch delete with password',r.status===200);
 r=await call('DELETE','/api/branches/1',admin,{password:process.env.TEST_ADMIN_PASSWORD});
 ok('branch with data delete blocked clear',r.status===400&&noGeneric(r));
 // Branch with an existing user can never be deleted: user must be
 // deleted/moved first, only then delete (with password) succeeds.
 r=await call('POST','/api/branches',admin,{name:'User Branch Test'});
 const ubId=r.body.id;
 r=await call('POST','/api/users',admin,{username:'branchuser',password:'Branchuser123',
  full_name:'Branch User',role:'staff',branch_ids:[ubId],permissions:{home:['view']}});
 const buId=r.body.id||r.body.user?.id;
 r=await call('DELETE','/api/branches/'+ubId,admin,{password:process.env.TEST_ADMIN_PASSWORD});
 ok('branch with existing user delete blocked with count',r.status===400
  &&/This branch has 1 user\(s\) — delete or move all users/.test(r.body.error.message));
 r=await call('PUT','/api/users/'+buId,admin,{branch_ids:[1]});
 ok('branch user moved to branch 1',r.status===200);
 r=await call('DELETE','/api/branches/'+ubId,admin,{password:process.env.TEST_ADMIN_PASSWORD});
 ok('branch delete ok after user moved',r.status===200);
 r=await callDel('/api/users/'+buId,admin);
 ok('moved user cleanup delete',r.status===200);
 r=await call('POST','/api/users',admin,{username:'deluser',password:'Deluser1234',
  full_name:'Delete User',role:'staff',branch_ids:[1],permissions:{home:['view']}});
 const duId=r.body.id||r.body.user?.id;
 r=await callDel('/api/users/'+duId,admin);
 ok('user delete body-less',r.status===200);
 // Sync audit: damage create/edit/delete moves stock on server
 r=await call('GET','/api/products/barcode/1006?branch_id=2',admin);
 const dmgStock0=Number(r.body.product.branch_qty);
 r=await call('POST','/api/products/1/damage',admin,{branch_id:2,qty:3,note:'sync test'});
 ok('damage create',r.status===200&&r.body.id);const dmgId=r.body.id;
 r=await call('GET','/api/products/barcode/1006?branch_id=2',admin);
 ok('damage stock minus',Number(r.body.product.branch_qty)===dmgStock0-3);
 r=await call('PUT','/api/product-damage/'+dmgId,admin,{qty:5,note:'sync test edit'});
 ok('damage edit',r.status===200);
 r=await call('GET','/api/products/barcode/1006?branch_id=2',admin);
 ok('damage edit stock adjust',Number(r.body.product.branch_qty)===dmgStock0-5);
 r=await callDel('/api/product-damage/'+dmgId,admin);
 ok('damage delete',r.status===200);
 r=await call('GET','/api/products/barcode/1006?branch_id=2',admin);
 ok('damage delete stock restored',Number(r.body.product.branch_qty)===dmgStock0);
 r=await call('GET','/api/bootstrap',admin);
 ok('bootstrap damages array',Array.isArray(r.body.damages));
 // Sync audit: per-user preferences + default account/customer + logo
 r=await call('PUT','/api/me/preferences',admin,{colorTheme:'rose',mode:'dark',labelOrient:'portrait',paperSize:'58mm'});
 ok('preferences save',r.status===200&&r.body.preferences.colorTheme==='rose');
 r=await call('PUT','/api/settings/default_account',admin,{value:'Cash'});
 ok('default account save',r.status===200);
 r=await call('PUT','/api/settings/logo',admin,{value:''});
 ok('logo save',r.status===200);
 r=await call('GET','/api/bootstrap',admin);
 ok('bootstrap preferences for device change',r.body.preferences&&r.body.preferences.mode==='dark'&&r.body.preferences.paperSize==='58mm');
 ok('bootstrap default account',r.body.settings.default_account==='Cash');
 ok('bootstrap hides other pref keys',!Object.keys(r.body.settings).some(k=>k.startsWith('pref_')));
 ok('bootstrap barcode history array',Array.isArray(r.body.barcode_history));

 // Exchange/return cash sync: salesman shift + dashboard + profit + stock + due.
 // Fresh branch so every number is exact. Prices (no branch discount):
 // Milk Powder 450 (buy 380), Tea Leaf 120 (buy 95), Rice 380 (buy 320).
 r=await call('POST','/api/branches',admin,{name:'Exchange Sync Test Branch'});
 const excB=r.body.id;ok('exchange-sync branch',r.status===201);
 r=await call('POST','/api/purchases',admin,{branch_id:excB,supplier_id:auditSup,
  payment:0,items:[{product_id:5,qty:5,buy_price:380,sell_price:450},
   {product_id:6,qty:5,buy_price:95,sell_price:120},
   {product_id:2,qty:5,buy_price:320,sell_price:380}]});
 ok('exchange-sync stock purchase',r.status===201);
 r=await call('POST','/api/customers',admin,
  {name:'Exchange Sync Customer',mobile:'01900000003'});
 const excCust=r.body.customer.id;
 r=await call('POST','/api/cashier-shifts',admin,{branch_id:excB,opening_cash:1000});
 ok('exchange-sync shift open 1000',r.status===201);const excShift=r.body.id;
 const excDash=async()=> (await call('GET',`/api/dashboard?branch_id=${excB}`,admin)).body.today;
 const excShiftRow=async()=> (await call('GET',`/api/cashier-shifts?branch_id=${excB}`,admin))
  .body.data.find(x=>x.id===excShift);
 const excDue=async()=>Number((await call('GET',
  `/api/customers/${excCust}/report`,admin)).body.current_due);
 // (a) Expensive -> cheap exchange, cash refund 330.
 r=await call('POST','/api/sales',admin,{branch_id:excB,customer_id:excCust,
  payment:450,items:[{product_id:5,qty:1}]});
 ok('expensive sale 450',r.status===201&&r.body.invoice.total_bill===450);
 const excInvA=r.body.invoice.id;
 let d=await excDash();let sh=await excShiftRow();
 ok('expensive sale dashboard/shift 450',
  d.sales===450&&d.profit===70&&d.cash_flow===450&&d.due===0
  &&Number(sh.sales_total)===450&&sh.live_expected_cash===1450);
 r=await call('POST',`/api/invoices/${excInvA}/exchange`,admin,
  {returned_items:[{product_id:5,qty:1}],new_items:[{product_id:6,qty:1}],
   settle:'cash'});
 ok('expensive->cheap refund 330 total 120',
  r.status===200&&r.body.refund===330&&r.body.total_bill===120&&r.body.due===0);
 const excRowA=(await pool.query(
  `SELECT total_bill,cost_total,payment,due FROM invoices WHERE id=?`,
  [excInvA]))[0][0];
 d=await excDash();sh=await excShiftRow();
 ok('exchange minus dashboard/profit/cash/due',
  d.sales===120&&d.profit===25&&d.cash_flow===120&&d.due===0&&await excDue()===0);
 ok('exchange invoice/ledger/stock sync',
  Number(excRowA.total_bill)===120&&Number(excRowA.cost_total)===95
  &&Number(excRowA.payment)===120&&Number(excRowA.due)===0
  &&await ledgerSum(`ref_type='invoice' AND ref_id=?`,[excInvA])===120
  &&await stockQty(excB,5)===5&&await stockQty(excB,6)===4);
 ok('exchange minus salesman shift (sales net, live expected)',
  Number(sh.sales_total)===120&&Number(sh.ledger_total)===120
  &&sh.live_expected_cash===1120&&sh.expected_cash===null);
 r=await call('GET',`/api/bootstrap?branch_id=${excB}`,admin);
 const bootShift=r.body.cashier_shifts.find(x=>x.id===excShift);
 ok('bootstrap shift sales net + live expected for open shift',
  Number(bootShift.sales_total)===120&&bootShift.live_expected_cash===1120);
 // (b) Full return, cash refund 380.
 r=await call('POST','/api/sales',admin,{branch_id:excB,customer_id:excCust,
  payment:380,items:[{product_id:2,qty:1}]});
 const excInvB=r.body.invoice.id;
 d=await excDash();sh=await excShiftRow();
 ok('return-base sale dashboard/shift 500',
  r.status===201&&d.sales===500&&d.profit===85&&d.cash_flow===500
  &&Number(sh.sales_total)===500&&sh.live_expected_cash===1500);
 r=await call('POST',`/api/invoices/${excInvB}/return`,admin,{});
 ok('full return refund 380',r.status===200&&r.body.refund===380);
 d=await excDash();sh=await excShiftRow();
 ok('full return minus dashboard/profit/cash/due/stock/ledger',
  d.sales===120&&d.profit===25&&d.cash_flow===120&&d.invoices===1&&d.due===0
  &&await excDue()===0&&await stockQty(excB,2)===5
  &&await ledgerSum(`ref_type='invoice' AND ref_id=?`,[excInvB])===0);
 ok('full return minus salesman shift',
  Number(sh.sales_total)===120&&Number(sh.ledger_total)===120
  &&sh.live_expected_cash===1120);
 // (c) Cheap -> expensive exchange, extra cash paid 330.
 r=await call('POST','/api/sales',admin,{branch_id:excB,customer_id:excCust,
  payment:120,items:[{product_id:6,qty:1}]});
 const excInvC=r.body.invoice.id;
 r=await call('POST',`/api/invoices/${excInvC}/exchange`,admin,
  {returned_items:[{product_id:6,qty:1}],new_items:[{product_id:5,qty:1}],
   settle:'cash'});
 ok('cheap->expensive extra paid 330 total 450',
  r.status===200&&r.body.extra_paid===330&&r.body.refund===0
  &&r.body.total_bill===450&&r.body.due===0);
 d=await excDash();sh=await excShiftRow();
 ok('cheap->expensive plus dashboard/profit/cash/stock/ledger/due',
  d.sales===570&&d.profit===95&&d.cash_flow===570&&d.due===0
  &&await excDue()===0&&await stockQty(excB,6)===4&&await stockQty(excB,5)===4
  &&await ledgerSum(`ref_type='invoice' AND ref_id=?`,[excInvC])===450);
 ok('cheap->expensive plus salesman shift',
  Number(sh.sales_total)===570&&Number(sh.ledger_total)===570
  &&sh.live_expected_cash===1570);
 // Date attribution: return next day restates sale-date sales/profit,
 // cash refund lands on the refund date (documented accounting model).
 r=await call('POST','/api/sales',admin,{branch_id:excB,customer_id:excCust,
  payment:380,items:[{product_id:2,qty:1}]});
 const excInvD=r.body.invoice.id;
 await pool.query(`UPDATE invoices SET sale_date=DATE_SUB(CURDATE(),INTERVAL 1 DAY)
  WHERE id=?`,[excInvD]);
 const excDates=(await pool.query(
  `SELECT DATE_FORMAT(DATE_SUB(CURDATE(),INTERVAL 1 DAY),'%Y-%m-%d') y,
          DATE_FORMAT(CURDATE(),'%Y-%m-%d') t`))[0][0];
 const excDashOn=async day=> (await call('GET',
  `/api/dashboard?branch_id=${excB}&from=${day}&to=${day}`,admin)).body.today;
 let dy=await excDashOn(excDates.y);let dt=await excDashOn(excDates.t);
 ok('backdated sale on sale date, cash on entry date',
  dy.sales===380&&dy.profit===60&&dy.cash_flow===0
  &&dt.sales===570&&dt.cash_flow===950);
 r=await call('POST',`/api/invoices/${excInvD}/return`,admin,{});
 dy=await excDashOn(excDates.y);dt=await excDashOn(excDates.t);sh=await excShiftRow();
 ok('next-day return: sales minus original date, cash minus refund date',
  r.body.refund===380&&dy.sales===0&&dy.profit===0&&dy.invoices===0
  &&dt.sales===570&&dt.profit===95&&dt.cash_flow===570
  &&Number(sh.sales_total)===570&&sh.live_expected_cash===1570);
 // (d) Due invoice cheap->expensive: settlement auto Exchange with Due.
 // Wrong settle:'cash' sent on purpose — server forces due mode, cash
 // ledger untouched, due 100 + 330 = 430.
 r=await call('POST','/api/sales',admin,{branch_id:excB,customer_id:excCust,
  payment:20,items:[{product_id:6,qty:1}]});
 const excInvE=r.body.invoice.id;
 ok('due sale 120 paid 20 due 100',
  r.status===201&&r.body.invoice.total_bill===120&&r.body.invoice.due===100);
 r=await call('POST',`/api/invoices/${excInvE}/exchange`,admin,
  {returned_items:[{product_id:6,qty:1}],new_items:[{product_id:5,qty:1}],
   settle:'cash'});
 ok('due invoice exchange plus: due 430, no cash extra',
  r.status===200&&r.body.settle==='due'&&r.body.total_bill===450
  &&r.body.due===430&&r.body.extra_paid===0&&r.body.refund===0);
 d=await excDash();sh=await excShiftRow();
 ok('due exchange plus dashboard/cash/due/ledger/shift sync',
  d.sales===1020&&d.profit===165&&d.cash_flow===590
  &&await excDue()===430
  &&await ledgerSum(`ref_type='invoice' AND ref_id=?`,[excInvE])===20
  &&Number(sh.sales_total)===590&&Number(sh.ledger_total)===590
  &&sh.live_expected_cash===1590);
 // (e) Due invoice expensive->cheap: due minus 350 - 330 = 20, no refund.
 r=await call('POST','/api/sales',admin,{branch_id:excB,customer_id:excCust,
  payment:100,items:[{product_id:5,qty:1}]});
 const excInvF=r.body.invoice.id;
 ok('due sale 450 paid 100 due 350',
  r.status===201&&r.body.invoice.total_bill===450&&r.body.invoice.due===350);
 r=await call('POST',`/api/invoices/${excInvF}/exchange`,admin,
  {returned_items:[{product_id:5,qty:1}],new_items:[{product_id:6,qty:1}],
   settle:'cash'});
 ok('due invoice exchange minus: due 20, no cash refund',
  r.status===200&&r.body.settle==='due'&&r.body.total_bill===120
  &&r.body.due===20&&r.body.refund===0&&r.body.extra_paid===0);
 d=await excDash();sh=await excShiftRow();
 ok('due exchange minus dashboard/cash/due/ledger/shift sync',
  d.sales===1140&&d.profit===190&&d.cash_flow===690
  &&await excDue()===450
  &&await ledgerSum(`ref_type='invoice' AND ref_id=?`,[excInvF])===100
  &&Number(sh.sales_total)===690&&Number(sh.ledger_total)===690
  &&sh.live_expected_cash===1690);
 // (f) Paid invoice: wrong settle:'due' sent, server forces cash refund,
 // customer due unchanged.
 r=await call('POST','/api/sales',admin,{branch_id:excB,customer_id:excCust,
  payment:380,items:[{product_id:2,qty:1}]});
 const excInvG=r.body.invoice.id;
 r=await call('POST',`/api/invoices/${excInvG}/exchange`,admin,
  {returned_items:[{product_id:2,qty:1}],new_items:[{product_id:6,qty:1}],
   settle:'due'});
 ok('paid invoice exchange forced cash refund 260 due 0',
  r.status===200&&r.body.settle==='cash'&&r.body.total_bill===120
  &&r.body.refund===260&&r.body.due===0);
 d=await excDash();sh=await excShiftRow();
 ok('paid exchange cash dashboard/due/ledger/shift sync',
  d.sales===1260&&d.profit===215&&d.cash_flow===810
  &&await excDue()===450
  &&await ledgerSum(`ref_type='invoice' AND ref_id=?`,[excInvG])===120
  &&Number(sh.sales_total)===810&&Number(sh.ledger_total)===810
  &&sh.live_expected_cash===1810);
 // Category calculation audit: invoice-level discount/VAT/transport
 // allocation, damage gross vs net, empty category merge, LIMIT 500.
 r=await call('POST','/api/branches',admin,{name:'Category Audit Branch'});
 const catB=r.body.id;ok('category audit branch',r.status===201);
 const mkProd=async(name,barcode,group,buy,sell)=>{
  const x=await call('POST','/api/products',admin,{name,barcode,group_name:group,
   unit:'Pcs',buy_price:buy,sell_price:sell,stocks:[{branch_id:catB,qty:100}]});
  return x.body.id||x.body.product?.id;};
 const catA=await mkProd('Cat Audit A','CATA01','CatX',60,100);
 const catBp=await mkProd('Cat Audit B','CATB01','CatY',30,50);
 const catC=await mkProd('Cat Audit C','CATC01','CatZ',10,20);
 await pool.query(`UPDATE products SET group_name='' WHERE id=?`,[catBp]);
 await pool.query(`UPDATE products SET group_name='   ' WHERE id=?`,[catC]);
 // Sale: A x2=200 + B x2=100, bill discount 60, VAT 10, transport 20
 // => total 270. Alloc -30 by line value: A 190, B 80.
 r=await call('POST','/api/sales',admin,{branch_id:catB,payment:270,
  bill_discount:60,vat:10,transport:20,
  items:[{product_id:catA,qty:2},{product_id:catBp,qty:2}]});
 ok('category audit sale total 270',r.status===201&&r.body.invoice.total_bill===270);
 const catInv=r.body.invoice.id;
 // Exchange: return A x1, take C x1 (20). Then damage A x1 (loss 60).
 r=await call('POST',`/api/invoices/${catInv}/exchange`,admin,
  {returned_items:[{product_id:catA,qty:1}],new_items:[{product_id:catC,qty:1}],
   settle:'cash'});
 ok('category audit exchange ok',r.status===200);
 r=await call('POST',`/api/products/${catA}/damage`,admin,{branch_id:catB,qty:1});
 ok('category audit damage ok',r.status===200);
 const catToday=new Date().toISOString().slice(0,10);
 const rangeQ=`branch_id=${catB}&from=${catToday}&to=${catToday}`;
 const dash=(await call('GET',`/api/dashboard?${rangeQ}`,admin)).body.today;
 const grp=(await call('GET',`/api/reports/group-wise?${rangeQ}`,admin)).body;
 const prod=(await call('GET',`/api/reports/product-wise?${rangeQ}`,admin)).body;
 const srep=(await call('GET',`/api/reports/sales?${rangeQ}`,admin)).body;
 const near=(a,b)=>Math.abs(Number(a)-Number(b))<0.01;
 ok('group-wise sales = dashboard sales',near(grp.totals.sales,dash.sales));
 ok('product-wise sales = dashboard sales',near(prod.totals.sales,dash.sales));
 ok('sales report total = dashboard sales',near(srep.totals.total_bill,dash.sales));
 ok('group gross profit = sales report profit',
  near(grp.totals.gross_profit,srep.totals.profit));
 ok('group net profit = dashboard profit (damage deducted)',
  near(grp.totals.net_profit,dash.profit)&&near(grp.totals.damage_loss,60));
 ok('product net profit = dashboard profit',
  near(prod.totals.net_profit,dash.profit));
 const uncat=grp.data.filter(x=>x.group_name==='Uncategorized');
 ok('empty/blank category merged into one Uncategorized',
  uncat.length===1&&grp.data.every(x=>String(x.group_name).trim()!==''));
 ok('Uncategorized contains B+C sales',uncat.length===1&&Number(uncat[0].qty)===3);
 // LIMIT 500: 505 products + 505 returns on an isolated branch.
 r=await call('POST','/api/branches',admin,{name:'Bulk Report Branch'});
 const bulkB=r.body.id;
 const pvals=[],pargs=[];
 for(let i=1;i<=505;i++){pvals.push('(?,?,?,10,20)');pargs.push('Bulk Prod '+i,'BULK'+i,'BulkCat');}
 await pool.query(`INSERT INTO products(name,barcode,group_name,buy_price,sell_price)
  VALUES ${pvals.join(',')}`,pargs);
 const bulkIds=(await pool.query(
  `SELECT id FROM products WHERE barcode LIKE 'BULK%' ORDER BY id`))[0].map(x=>x.id);
 await pool.query(`INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES ${
  bulkIds.map(()=>'(?,?,10,0)').join(',')}`,
  bulkIds.flatMap(id=>[bulkB,id]));
 const invR=await pool.query(`INSERT INTO invoices(invoice_no,branch_id,customer_name,
  subtotal,total_bill,cost_total,payment,sale_date,status)
  VALUES('BULK-INV-1',?,'Walking Customer',10100,10100,5050,10100,?,'completed')`,
  [bulkB,catToday]);
 await pool.query(`INSERT INTO invoice_items(invoice_id,product_id,product_name,
  rate,price,buy_price,qty,line_total) VALUES ${
  bulkIds.map(()=>'(?,?,?,20,20,10,1,20)').join(',')}`,
  bulkIds.flatMap((id,i)=>[invR[0].insertId,id,'Bulk Prod '+(i+1)]));
 const rvals=[],rargs=[];
 for(let i=1;i<=505;i++){rvals.push('(?,?,?,100,100,100,?,?,\'returned\')');
  rargs.push('BULK-RET-'+i,bulkB,'Walking Customer',catToday,catToday);}
 await pool.query(`INSERT INTO invoices(invoice_no,branch_id,customer_name,
  subtotal,total_bill,returned_amount,sale_date,return_date,status)
  VALUES ${rvals.join(',')}`,rargs);
 const bulkQ=`branch_id=${bulkB}&from=${catToday}&to=${catToday}`;
 r=await call('GET',`/api/reports/product-wise?${bulkQ}`,admin);
 ok('product-wise no 500 cap: 505 rows + full totals',
  r.body.data.length===505&&Number(r.body.totals.products)===505
  &&near(r.body.totals.sales,10100));
 r=await call('GET',`/api/reports/product-wise?${bulkQ}&page=3&limit=200`,admin);
 ok('product-wise page 3: 105 rows, totals still full dataset',
  r.body.data.length===105&&Number(r.body.total)===505
  &&near(r.body.totals.sales,10100));
 r=await call('GET',`/api/reports/sales-return?${bulkQ}`,admin);
 ok('sales-return no 500 cap: 505 rows + full totals',
  r.body.data.length===505&&Number(r.body.totals.returns)===505
  &&near(r.body.totals.returned_amount,50500));
 r=await call('GET',`/api/reports/sales-return?${bulkQ}&page=3&limit=200`,admin);
 ok('sales-return page 3: 105 rows, totals still full dataset',
  r.body.data.length===105&&Number(r.body.total)===505
  &&near(r.body.totals.returned_amount,50500));
 // ---- Duplicate-create + due-delete guards (Shakil x8 regression) ----
 r=await call('POST','/api/customers',admin,
  {name:'Shakil Due Test',address:'Bfh',group_name:'Okok',opening_due:500});
 ok('due customer create',r.status===201);const shId=r.body.customer.id;
 r=await call('POST','/api/customers',admin,
  {name:' shakil due test ',address:'Bfh',group_name:'Okok',opening_due:500});
 ok('duplicate customer name+phone (empty) blocked 409',r.status===409
  &&/already exists with this name and phone/.test(r.body.error.message));
 r=await callDel('/api/customers/'+shId,admin);
 ok('customer due delete blocked with amount',r.status===400
  &&/Customer has due ৳500\.00 — collect the due first, then delete/
   .test(r.body.error.message));
 r=await call('GET','/api/bootstrap',admin);
 ok('due customer still in bootstrap after blocked delete',
  r.body.customers.filter(c=>c.id===shId).length===1);
 r=await call('POST','/api/collections',admin,
  {customer_id:shId,branch_id:1,amount:500});
 ok('due paid in full',r.status===201&&r.body.current_due===0);
 r=await callDel('/api/customers/'+shId,admin);
 ok('customer delete after due paid',r.status===200);
 r=await call('GET','/api/bootstrap',admin);
 ok('deleted customer absent from bootstrap (no resurrection)',
  !r.body.customers.some(c=>c.id===shId));
 r=await call('POST','/api/suppliers',admin,
  {company_name:'Due Delete Supplier',opening_due:250});
 const ddSup=r.body.id;
 r=await call('POST','/api/suppliers',admin,
  {company_name:'Due Delete Supplier',opening_due:250});
 ok('duplicate supplier name+phone blocked 409',r.status===409);
 r=await callDel('/api/suppliers/'+ddSup,admin);
 ok('supplier due delete blocked with amount',r.status===400
  &&/Supplier has due ৳250\.00 — pay the due first, then delete/
   .test(r.body.error.message));
 r=await call('POST','/api/supplier-payments',admin,
  {supplier_id:ddSup,branch_id:1,amount:250});
 ok('supplier due paid',r.status===201&&r.body.current_due===0);
 r=await callDel('/api/suppliers/'+ddSup,admin);
 ok('supplier delete after due paid',r.status===200);
 r=await call('POST','/api/accounts',admin,
  {name:'Balance Delete Account',opening_balance:700});
 const balAcc=r.body.id;
 r=await callDel('/api/accounts/'+balAcc,admin);
 ok('account with balance delete blocked with amount',r.status===400
  &&/balance of ৳700\.00/.test(r.body.error.message));
 // HRM complete: profile/structure, shift, leave/holiday, payroll workflow
 r=await call('POST','/api/employees',admin,{branch_id:1,name:'HRM Payroll Emp',
  employee_code:'EMP-HRM-1',phone:'01XXX-700001',emergency_contact:'01XXX-700002',
  nid:'1234567890',designation:'Cashier',department:'Sales',employment_type:'Full Time',
  basic_salary:20000,house_rent:5000,medical_allowance:1000,transport_allowance:1000,
  tax_deduction:500,pf_deduction:500,payment_method:'bKash',mobile_banking_no:'01XXX-700001',
  leave_balance:10,join_date:'2026-01-01'});
 ok('hrm employee profile+structure gross 27000',r.status===201&&r.body.salary===27000);
 const hrmEmp=r.body.id;
 r=await call('POST','/api/employees',admin,{branch_id:1,name:'Dup Code',employee_code:'EMP-HRM-1'});
 ok('duplicate employee code 409',r.status===409);
 r=await call('POST',`/api/employees/${hrmEmp}/documents`,admin,
  {doc_type:'NID',file_name:'nid.pdf',mime_type:'application/pdf',
   data_url:'data:application/pdf;base64,JVBERi0='});
 ok('employee document upload',r.status===201);
 const hrmDocId=r.body.id;
 r=await call('GET',`/api/employee-documents/${hrmDocId}/preview`,admin);
 ok('employee document preview data',r.status===200
  &&r.body.data.doc_type==='NID'&&/application\/pdf/.test(r.body.data.data_url));
 r=await call('PUT',`/api/employee-documents/${hrmDocId}`,admin,
  {file_name:'nid-new.png',mime_type:'image/png',
   data_url:'data:image/png;base64,iVBORw0KGgo='});
 ok('employee document replace',r.status===200);
 r=await call('GET',`/api/employee-documents/${hrmDocId}/preview`,admin);
 ok('replaced document preview image',r.status===200
  &&r.body.data.file_name==='nid-new.png'&&/image\/png/.test(r.body.data.data_url));
 r=await call('DELETE',`/api/employee-documents/${hrmDocId}`,admin,{});
 ok('employee document delete',r.status===200);
 r=await call('GET',`/api/employee-documents/${hrmDocId}/preview`,admin);
 ok('deleted document preview 404',r.status===404);
 r=await call('PUT','/api/hrm/shift-settings',admin,{branch_id:1,start_time:'09:00',
  end_time:'18:00',grace_minutes:15,half_day_minutes:240,late_penalty:100,
  overtime_rate:100,weekend_days:'5'});
 ok('shift settings save',r.status===200);
 r=await call('POST','/api/holidays',admin,{branch_id:1,holiday_date:'2026-11-09',name:'Test Holiday'});
 ok('holiday add',r.status===201);
 r=await call('POST','/api/leave-requests',admin,{employee_id:hrmEmp,
  from_date:'2026-11-04',to_date:'2026-11-05',leave_type:'Casual',reason:'Family'});
 ok('leave request',r.status===201);const leaveId=r.body.id;
 r=await call('POST',`/api/leave-requests/${leaveId}/approve`,admin,{});
 ok('leave approve',r.status===200&&r.body.status==='approved');
 r=await call('POST','/api/attendance',admin,{records:[
  {employee_id:hrmEmp,att_date:'2026-11-02',check_in:'09:30',check_out:'19:00'},
  {employee_id:hrmEmp,att_date:'2026-11-03',status:'absent'},
  {employee_id:hrmEmp,att_date:'2026-11-04',status:'absent'},
  {employee_id:hrmEmp,att_date:'2026-11-09',status:'absent'}]});
 ok('bulk attendance save',r.status===201&&r.body.data[0].status==='late'
  &&r.body.data[0].overtime_minutes===30
  &&r.body.data[2].status==='leave'&&r.body.data[3].status==='holiday');
 r=await call('GET','/api/attendance/summary?month=2026-11&branch_id=1',admin);
 const sumRow=r.body.data.find(x=>x.employee_id===hrmEmp);
 ok('monthly summary late1 absent1 leave2 ot0.5',sumRow&&sumRow.late_days===1
  &&sumRow.absent_days===1&&sumRow.leave_days===2&&sumRow.overtime_hours===0.5);
 r=await call('POST','/api/employee-advances',admin,{employee_id:hrmEmp,
  amount:6000,installment:2000,advance_date:'2026-11-01'});
 ok('advance given HRM-internal',r.status===201);
 r=await call('POST','/api/payrolls/generate',admin,{branch_id:1,month:'2026-11'});
 ok('payroll generate',r.status===201);const payrollId=r.body.id;
 r=await call('GET',`/api/payrolls/${payrollId}`,admin);
 let pItem=r.body.data.items.find(x=>x.employee_id===hrmEmp);
 ok('payroll net 22870 (27000+50 OT-4180 ded)',pItem&&Number(pItem.net)===22870);
 r=await call('POST',`/api/payroll-items/${pItem.id}/adjustments`,admin,
  {kind:'addition',label:'Bonus',amount:1000});
 ok('payroll bonus adjust net 23870',r.status===201&&r.body.net===23870);
 r=await call('POST',`/api/payroll-items/${pItem.id}/pay`,admin,{amount:100});
 ok('pay before approve blocked',r.status===400);
 r=await call('POST',`/api/payrolls/${payrollId}/approve`,admin,{});
 ok('payroll approve',r.status===200&&r.body.status==='approved');
 r=await call('POST',`/api/payroll-items/${pItem.id}/adjustments`,admin,
  {kind:'addition',label:'Late Bonus',amount:100});
 ok('adjust after approve locked',r.status===400);
 r=await call('POST',`/api/payroll-items/${pItem.id}/pay`,admin,
  {amount:10000,payment_method:'bKash',transaction_ref:'TXN-HRM-1',payment_date:'2026-11-30'});
 ok('payroll partial pay',r.status===200&&r.body.status==='partial');
 r=await call('POST',`/api/payroll-items/${pItem.id}/pay`,admin,
  {payment_method:'bKash',transaction_ref:'TXN-HRM-2',payment_date:'2026-11-30'});
 ok('payroll full pay',r.status===200&&r.body.status==='paid'&&r.body.paid_amount===23870);
 const advRow=(await pool.query(
  `SELECT amount-paid_amount bal FROM employee_advances WHERE employee_id=?`,[hrmEmp]))[0][0];
 ok('advance recovered 2000 balance 4000',Number(advRow.bal)===4000);
 const salLedger=Number((await pool.query(
  `SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE type='salary'
   AND ref_type='salary_payment' AND ref_id IN
   (SELECT id FROM salary_payments WHERE payroll_item_id=?)`,[pItem.id]))[0][0].s);
 ok('payroll pay creates no cash ledger',salLedger===0);
 r=await call('GET','/api/hrm/summary?branch_id=1',admin);
 ok('hrm summary employees',r.status===200&&r.body.total_employees>=1);
 // HRM UI: guarantor/pay-type/weekly-off/break/shift-swap/advance-cause
 r=await call('POST','/api/employees',admin,{branch_id:1,name:'HRM Daily Emp',
  employee_code:'EMP-HRM-2',designation:'Cashier',employment_type:'Daily Wage',
  pay_type:'Daily',daily_rate:500,shift_name:'Morning',weekly_off_day:1,
  guarantor_name:'Guarantor One',guarantor_phone:'01XXX-700009',
  guarantor_relation:'Father',payment_method:'bKash',mobile_banking_no:'01XXX-700010'});
 ok('hrm daily employee guarantor+pay type',r.status===201&&r.body.pay_type==='Daily'
  &&r.body.guarantor_name==='Guarantor One');
 const dailyEmp=r.body.id;
 r=await call('POST','/api/attendance',admin,{records:[
  {employee_id:dailyEmp,att_date:'2026-12-07',status:'absent'},
  {employee_id:dailyEmp,att_date:'2026-12-08',check_in:'08:00',check_out:'17:00',
   break_out:'13:00',break_in:'14:00'},
  {employee_id:dailyEmp,att_date:'2026-12-09',status:'present'}]});
 const dailyAtt=r.body.data;
 ok('weekly off never absent',dailyAtt[0].status==='weekly_off');
 ok('break minutes deducted from work',dailyAtt[1].break_minutes===60
  &&dailyAtt[1].working_minutes===480);
 r=await call('POST','/api/employee-advances',admin,{employee_id:dailyEmp,
  cause:'Cash Shortage',amount:1000,installment:300,advance_date:'2026-12-08'});
 ok('advance cause cash shortage',r.status===201);
 r=await call('POST','/api/employee-advances',admin,{employee_id:dailyEmp,
  cause:'Staff Credit',amount:200,installment:200,advance_date:'2026-12-08'});
 ok('advance cause staff credit',r.status===201);
 r=await call('POST','/api/shift-swaps',admin,{employee_id:dailyEmp,
  swap_date:'2026-12-10',to_shift:'Evening',reason:'Family work'});
 ok('shift swap request',r.status===201);const swapId=r.body.id;
 r=await call('POST',`/api/shift-swaps/${swapId}/approve`,admin,{});
 ok('shift swap approve',r.status===200&&r.body.status==='approved');
 r=await call('GET','/api/employees?branch_id=1',admin);
 ok('shift swap applied Evening',r.body.data.find(e=>e.id===dailyEmp).shift_name==='Evening');
 r=await call('POST','/api/payrolls/generate',admin,
  {branch_id:1,cycle:'Weekly',period:'2026-12-07'});
 ok('weekly payroll generate',r.status===201&&r.body.cycle==='Weekly');
 const weeklyPayroll=r.body.id;
 r=await call('GET',`/api/payrolls/${weeklyPayroll}`,admin);
 const dailyItem=r.body.data.items.find(x=>x.employee_id===dailyEmp);
 const dailyBd=typeof dailyItem.breakdown==='string'
  ?JSON.parse(dailyItem.breakdown):dailyItem.breakdown;
 ok('daily payroll net 500 (1000-300-200)',Number(dailyItem.net)===500);
 ok('payroll advance causes shown',dailyBd.advance_causes.length===2
  &&dailyBd.advance_causes.some(c=>c.cause==='Cash Shortage'&&c.amount===300)
  &&dailyBd.advance_causes.some(c=>c.cause==='Staff Credit'&&c.amount===200));
 r=await call('DELETE',`/api/employees/${hrmEmp}`,admin,{status:'resigned'});
 ok('employee soft delete resigned',r.status===200&&r.body.status==='resigned');
 const empStill=(await pool.query(`SELECT status FROM employees WHERE id=?`,[hrmEmp]))[0][0];
 ok('resigned employee record preserved',empStill.status==='resigned');

 // Opening Balance + Closing Balance split modules
 r=await call('POST','/api/accounts',admin,
  {name:'Opening Test Account',type:'cash',branch_id:1,opening_balance:0});
 const obAcc=r.body.id;ok('opening test account',r.status===201);
 r=await call('POST','/api/opening-balances',admin,{branch_id:1,
  account_id:obAcc,balance_type:'cash',entry_date:'2026-12-01',
  amount:1000,direction:'receivable',note:'Old khata'});
 ok('opening cash create',r.status===201);const obCash=r.body.id;
 let obRow=(await pool.query(
  `SELECT opening_balance FROM accounts WHERE id=?`,[obAcc]))[0][0];
 ok('opening cash syncs account 1000',Number(obRow.opening_balance)===1000);
 r=await call('POST','/api/customers',admin,{name:'Opening Due Customer'});
 const obCust=r.body.customer.id;
 r=await call('POST','/api/opening-balances',admin,{branch_id:1,
  customer_id:obCust,balance_type:'customer_due',entry_date:'2026-12-01',
  amount:300,direction:'receivable',note:'Previous software'});
 ok('opening customer due create',r.status===201);const obCustEntry=r.body.id;
 obRow=(await pool.query(
  `SELECT opening_due FROM customers WHERE id=?`,[obCust]))[0][0];
 ok('opening customer due syncs 300',Number(obRow.opening_due)===300);
 r=await call('POST','/api/suppliers',admin,{company_name:'Opening Due Supplier'});
 const obSup=r.body.supplier?r.body.supplier.id:r.body.id;
 r=await call('POST','/api/opening-balances',admin,{branch_id:1,
  supplier_id:obSup,balance_type:'supplier_due',entry_date:'2026-12-01',
  amount:400,direction:'payable',note:'Previous software'});
 ok('opening supplier due create',r.status===201);const obSupEntry=r.body.id;
 obRow=(await pool.query(
  `SELECT opening_due FROM suppliers WHERE id=?`,[obSup]))[0][0];
 ok('opening supplier due syncs 400',Number(obRow.opening_due)===400);
 r=await call('POST','/api/opening-balances',admin,{branch_id:1,
  balance_type:'stock_value',entry_date:'2026-12-01',amount:5000,
  direction:'receivable',note:'Opening stock'});
 ok('opening stock value record',r.status===201);
 await pool.query(`INSERT INTO cash_ledger
  (account_id,branch_id,type,amount,ref_type,entry_date) VALUES
  (?,?, 'sale',500,'test','2026-12-02'),
  (?,?, 'expense',-200,'test','2026-12-02')`,[obAcc,1,obAcc,1]);
 r=await call('GET',
  `/api/closing-balances/preview?branch_id=1&account_id=${obAcc}`+
  '&period_type=day&period_date=2026-12-02',admin);
 ok('closing preview 1000+500-200=1300',r.status===200
  &&Number(r.body.opening_amount)===1000&&Number(r.body.total_in)===500
  &&Number(r.body.total_out)===200&&Number(r.body.closing_amount)===1300);
 r=await call('POST','/api/closing-balances',admin,{branch_id:1,
  account_id:obAcc,period_type:'day',period_date:'2026-12-02',
  physical_cash:1250});
 ok('closing difference reason required',r.status===400);
 r=await call('POST','/api/closing-balances',admin,{branch_id:1,
  account_id:obAcc,period_type:'day',period_date:'2026-12-02',
  physical_cash:1250,difference_reason:'Cash short'});
 ok('closing draft diff -50',r.status===201
  &&Number(r.body.closing_amount)===1300&&Number(r.body.difference)===-50);
 const closeBalId=r.body.id;
 r=await call('POST',`/api/closing-balances/${closeBalId}/lock`,admin,{});
 ok('closing lock next opening 1250',r.status===200
  &&r.body.status==='locked'&&Number(r.body.next_opening_amount)===1250
  &&r.body.next_opening_date==='2026-12-03');
 obRow=(await pool.query(`SELECT a.opening_balance+
   COALESCE((SELECT SUM(amount) FROM cash_ledger WHERE account_id=a.id),0) bal
  FROM accounts a WHERE a.id=?`,[obAcc]))[0][0];
 ok('locked difference syncs account 1250',Number(obRow.bal)===1250);
 obRow=(await pool.query(`SELECT amount,applied,entry_date
  FROM opening_balances WHERE source_closing_id=?`,[closeBalId]))[0][0];
 ok('next day carry opening record',Number(obRow.amount)===1250
  &&Number(obRow.applied)===0
  &&String(obRow.entry_date).slice(0,10)==='2026-12-03');
 r=await call('PUT',`/api/closing-balances/${closeBalId}`,admin,
  {physical_cash:1300});
 ok('locked closing edit blocked',r.status===409);
 r=await call('POST','/api/opening-balances',admin,{branch_id:1,
  account_id:obAcc,balance_type:'cash',entry_date:'2026-12-02',
  amount:10,direction:'receivable'});
 ok('locked period opening blocked',r.status===409);
 r=await call('GET','/api/bootstrap?branch_id=1',admin);
 ok('bootstrap opening/closing sections',r.status===200
  &&Array.isArray(r.body.opening_balances)
  &&Array.isArray(r.body.closing_balances)
  &&r.body.opening_balances.some(x=>x.id===obCash)
  &&r.body.closing_balances.some(x=>x.id===closeBalId&&x.status==='locked'));
 const legacyBal=await mkUser('legacybal',[1],
  {home:['view'],openingclosing:['view','print']});
 r=await call('GET','/api/opening-balances?branch_id=1',legacyBal);
 ok('legacy openingclosing view fallback',r.status===200);
 r=await call('POST','/api/opening-balances',legacyBal,{branch_id:1,
  account_id:obAcc,balance_type:'cash',entry_date:'2026-12-05',
  amount:10,direction:'receivable'});
 ok('legacy openingclosing create blocked',r.status===403);
 r=await call('POST',`/api/closing-balances/${closeBalId}/unlock`,admin,{});
 ok('admin unlock closing',r.status===200&&r.body.status==='draft');
 obRow=(await pool.query(`SELECT a.opening_balance+
   COALESCE((SELECT SUM(amount) FROM cash_ledger WHERE account_id=a.id),0) bal
  FROM accounts a WHERE a.id=?`,[obAcc]))[0][0];
 ok('unlock reverses difference 1300',Number(obRow.bal)===1300);
 r=await call('DELETE',`/api/closing-balances/${closeBalId}`,admin,{cause:'Balance entry deleted in test'});
 ok('draft closing delete',r.status===200);
 r=await call('DELETE',`/api/opening-balances/${obCash}`,admin,{cause:'Balance entry deleted in test'});
 ok('opening cash delete',r.status===200);
 obRow=(await pool.query(
  `SELECT opening_balance FROM accounts WHERE id=?`,[obAcc]))[0][0];
 ok('opening delete reverses account',Number(obRow.opening_balance)===0);
 await call('DELETE',`/api/opening-balances/${obCustEntry}`,admin,{cause:'Balance entry deleted in test'});
 await call('DELETE',`/api/opening-balances/${obSupEntry}`,admin,{cause:'Balance entry deleted in test'});

 // Salesman counter workflow: opening cash in hand -> day expense ->
 // closing (opening + sales + collection - expense) -> lock + print data.
 // Counter opening/closing must NOT double-count account/dashboard.
 const counterPerms={home:['view'],expense:['view','create'],
  openingbalance:['view','create','edit','print'],
  closingbalance:['view','create','edit','print']};
 const salesman=await mkUser('counterman',[1],counterPerms);
 const salesman2=await mkUser('counterman2',[1],counterPerms);
 const smId=(await pool.query(
  `SELECT id FROM users WHERE username='counterman'`))[0][0].id;
 const sm2Id=(await pool.query(
  `SELECT id FROM users WHERE username='counterman2'`))[0][0].id;
 r=await call('POST','/api/accounts',admin,
  {name:'Counter Test Account',type:'cash',branch_id:1,opening_balance:7000});
 const counterAcc=r.body.id;ok('counter account',r.status===201);
 r=await call('POST','/api/opening-balances',salesman,{counter:1,branch_id:1,
  account_id:counterAcc,entry_date:'2026-12-04',shift_name:'Morning',
  amount:5000,received_from:'Owner',note:'Cash in hand'});
 ok('salesman counter opening submit',r.status===201
  &&Number(r.body.salesman_user_id)===Number(smId)
  &&Number(r.body.applied)===0&&r.body.received_from==='Owner');
 const counterOb=r.body.id;
 obRow=(await pool.query(
  `SELECT opening_balance FROM accounts WHERE id=?`,[counterAcc]))[0][0];
 ok('counter opening no double count account 7000',
  Number(obRow.opening_balance)===7000);
 r=await call('POST','/api/opening-balances',salesman,{counter:1,branch_id:1,
  account_id:counterAcc,entry_date:'2026-12-04',shift_name:'Morning',
  amount:5000});
 ok('duplicate counter opening blocked',r.status===409);
 r=await call('GET','/api/opening-balances?branch_id=1',admin);
 ok('admin sees salesman opening 5000',r.status===200
  &&r.body.data.some(x=>x.id===counterOb&&Number(x.amount)===5000
   &&x.salesman_name==='counterman'));
 r=await call('GET','/api/opening-balances?branch_id=1',salesman2);
 ok('other salesman cannot see counter opening',r.status===200
  &&!r.body.data.some(x=>x.id===counterOb));
 r=await call('PUT',`/api/opening-balances/${counterOb}`,salesman2,
  {counter:1,amount:1});
 ok('other salesman edit opening 403',r.status===403);
 // Day activity by this salesman: expense via API, sale+collection ledger;
 // another salesman's 9999 same day must not enter his closing.
 r=await call('POST','/api/expenses',salesman,{branch_id:1,
  account_id:counterAcc,title:'Counter expense',category:'Transport',
  amount:300,date:'2026-12-04'});
 ok('salesman day expense entry',r.status===201);
 await pool.query(`INSERT INTO cash_ledger
  (account_id,branch_id,type,amount,ref_type,entry_date,created_by) VALUES
  (?,?, 'sale',2000,'test','2026-12-04',?),
  (?,?, 'collection',500,'test','2026-12-04',?),
  (?,?, 'sale',9999,'test','2026-12-04',?)`,
  [counterAcc,1,smId,counterAcc,1,smId,counterAcc,1,sm2Id]);
 r=await call('GET','/api/closing-balances/preview?branch_id=1&counter=1'+
  `&account_id=${counterAcc}&period_date=2026-12-04&shift_name=Morning`,
  salesman);
 ok('counter closing preview 5000+2000+500-300=7200',r.status===200
  &&Number(r.body.opening_amount)===5000
  &&Number(r.body.sales_amount)===2000
  &&Number(r.body.collection_amount)===500
  &&Number(r.body.expense_amount)===300
  &&Number(r.body.closing_amount)===7200);
 r=await call('POST','/api/closing-balances',salesman,{counter:1,branch_id:1,
  account_id:counterAcc,period_date:'2026-12-04',shift_name:'Morning',
  physical_cash:7150});
 ok('counter closing difference reason required',r.status===400);
 r=await call('POST','/api/closing-balances',salesman,{counter:1,branch_id:1,
  account_id:counterAcc,period_date:'2026-12-04',shift_name:'Morning',
  physical_cash:7150,difference_reason:'Cash short 50',submitted_to:'Owner'});
 ok('counter day closing draft short 50',r.status===201
  &&Number(r.body.closing_amount)===7200&&Number(r.body.difference)===-50);
 const counterCb=r.body.id;
 const ledgerBefore=(await pool.query(
  `SELECT COALESCE(SUM(amount),0) net,COUNT(*) n FROM cash_ledger
   WHERE account_id=?`,[counterAcc]))[0][0];
 r=await call('POST',`/api/closing-balances/${counterCb}/lock`,salesman,{});
 ok('counter day close lock submits to owner',r.status===200
  &&r.body.status==='locked'&&r.body.handover_status==='submitted'
  &&r.body.submitted_to==='Owner'
  &&Number(r.body.sales_amount)===2000&&r.body.next_opening_amount===null);
 r=await call('POST',`/api/closing-balances/${counterCb}/accept`,salesman,{});
 ok('salesman cannot accept own handover 403',r.status===403);
 r=await call('POST',`/api/closing-balances/${counterCb}/accept`,admin,{});
 ok('owner/admin accepts handover',r.status===200
  &&r.body.handover_status==='accepted');
 obRow=(await pool.query(
  `SELECT COALESCE(SUM(amount),0) net,COUNT(*) n FROM cash_ledger
   WHERE account_id=?`,[counterAcc]))[0][0];
 ok('counter lock posts no ledger (no double count)',
  Number(obRow.net)===Number(ledgerBefore.net)
  &&Number(obRow.n)===Number(ledgerBefore.n));
 r=await call('PUT',`/api/opening-balances/${counterOb}`,salesman,
  {counter:1,amount:6000});
 ok('locked counter opening edit blocked admin-only 403',r.status===403);
 r=await call('GET','/api/closing-balances?branch_id=1',admin);
 ok('admin sees salesman day closing',r.status===200
  &&r.body.data.some(x=>x.id===counterCb&&x.salesman_name==='counterman'
   &&Number(x.sales_amount)===2000&&x.status==='locked'));
 r=await call('GET','/api/bootstrap?branch_id=1',salesman2);
 ok('bootstrap other salesman counter rows hidden',r.status===200
  &&!(r.body.opening_balances||[]).some(x=>x.id===counterOb)
  &&!(r.body.closing_balances||[]).some(x=>x.id===counterCb));
 // Phantom legacy anchor regression: an applied account-opening row
 // (amount 0, even carrying salesman/shift) must not show as the
 // salesman's entry nor block his counter submit with "already
 // submitted"; he can submit his own (then it locks), manager sees it.
 const legacyAnchor=await pool.query(`INSERT INTO opening_balances
  (branch_id,account_id,balance_type,entry_date,amount,direction,note,
   applied,salesman_user_id,shift_name,created_by)
  VALUES(1,?,'cash','2026-12-06',0,'receivable','Legacy anchor',1,?,
   'Full-Day',?)`,[counterAcc,smId,smId]);
 const legacyAnchorId=legacyAnchor[0].insertId;
 r=await call('GET','/api/opening-balances?branch_id=1',salesman);
 ok('legacy anchor hidden from salesman entries',r.status===200
  &&!r.body.data.some(x=>x.id===legacyAnchorId));
 r=await call('POST','/api/opening-balances',salesman,{counter:1,branch_id:1,
  account_id:counterAcc,entry_date:'2026-12-06',shift_name:'Full-Day',
  amount:123,received_from:'Owner'});
 ok('salesman submit not blocked by legacy anchor',r.status===201
  &&Number(r.body.amount)===123);
 const counterOb2=r.body.id;
 r=await call('PUT',`/api/opening-balances/${counterOb2}`,salesman,
  {counter:1,amount:200,received_from:'Manager'});
 ok('POS user cannot increase submitted opening 403',r.status===403);
 r=await call('PUT',`/api/opening-balances/${counterOb2}`,salesman,
  {counter:1,amount:100});
 ok('POS user cannot decrease submitted opening 403',r.status===403);
 r=await call('PUT',`/api/opening-balances/${counterOb2}`,admin,
  {counter:1,amount:200});
 ok('admin opening edit without cause blocked',r.status===400);
 r=await call('PUT',`/api/opening-balances/${counterOb2}`,admin,
  {counter:1,amount:200,received_from:'Manager',
   adjustment_cause:'Cash recount correction'});
 ok('admin edits user opening with cause',r.status===200
  &&Number(r.body.amount)===200&&r.body.adjustment
  &&Number(r.body.adjustment.old_amount)===123
  &&Number(r.body.adjustment.new_amount)===200);
 r=await call('GET','/api/opening-balances/adjustments?branch_id=1',admin);
 ok('admin opening edit report old/new/user/admin/cause',r.status===200
  &&r.body.data.some(x=>Number(x.opening_balance_id)===Number(counterOb2)
   &&Number(x.old_amount)===123&&Number(x.new_amount)===200
   &&x.salesman_name==='counterman'&&x.admin_name
   &&x.cause==='Cash recount correction'&&x.created_at));
 r=await call('GET','/api/opening-balances/adjustments?branch_id=1',salesman);
 ok('opening edit report admin only 403',r.status===403);
 r=await call('GET','/api/opening-balances?branch_id=1',admin);
 ok('manager sees salesman/shift/amount',r.status===200
  &&r.body.data.some(x=>x.id===counterOb2&&Number(x.amount)===200
   &&x.salesman_name==='counterman'&&x.shift_name==='Full-Day'));
 obRow=(await pool.query(`SELECT salesman_user_id,shift_name,applied
  FROM opening_balances WHERE id=?`,[legacyAnchorId]))[0][0];
 ok('legacy anchor normalized, not counter',obRow.salesman_user_id===null
  &&obRow.shift_name===null&&Number(obRow.applied)===1);
 r=await call('GET','/api/bootstrap?branch_id=1',salesman);
 ok('bootstrap salesman: own counter only, no phantom',r.status===200
  &&(r.body.opening_balances||[]).some(x=>x.id===counterOb2)
  &&!(r.body.opening_balances||[]).some(x=>x.id===legacyAnchorId)
  &&!(r.body.opening_adjustments||[]).length);
 r=await call('GET','/api/bootstrap?branch_id=1',admin);
 ok('bootstrap admin opening edit report rows',r.status===200
  &&(r.body.opening_adjustments||[]).some(x=>
   Number(x.opening_balance_id)===Number(counterOb2)
   &&Number(x.old_amount)===123&&Number(x.new_amount)===200));
 r=await call('POST','/api/closing-balances',salesman,{counter:1,branch_id:1,
  period_date:'2026-12-05',shift_name:'Morning',physical_cash:0});
 ok('closing without counter opening blocked',r.status===400);

 // Mismatch regression: opening 5000 dated Dec 10 must stay 5000 even
 // though ledger net before that date is -1172 (dashboard showed 3828);
 // deleting the closing must leave nothing behind.
 r=await call('POST','/api/accounts',admin,
  {name:'Mismatch Account',type:'cash',branch_id:1,opening_balance:0});
 const mmAcc=r.body.id;ok('mismatch account',r.status===201);
 await pool.query(`INSERT INTO cash_ledger
  (account_id,branch_id,type,amount,ref_type,entry_date) VALUES
  (?,?, 'expense',-1172,'test','2026-12-09')`,[mmAcc,1]);
 r=await call('POST','/api/opening-balances',admin,{branch_id:1,
  account_id:mmAcc,balance_type:'cash',entry_date:'2026-12-10',
  amount:5000,direction:'receivable',note:'Opening cash'});
 ok('mismatch opening 5000 create',r.status===201);
 const mmOb=r.body.id;
 r=await call('GET',
  `/api/closing-balances/preview?branch_id=1&account_id=${mmAcc}`+
  '&period_type=day&period_date=2026-12-10',admin);
 ok('closing preview opening 5000 not 3828',r.status===200
  &&Number(r.body.opening_amount)===5000
  &&Number(r.body.closing_amount)===5000);
 r=await call('GET','/api/bootstrap?branch_id=1',admin);
 const mmDash=r.body.dashboard;
 ok('bootstrap dashboard anchor data',r.status===200
  &&mmDash.opening_records.some(o=>Number(o.account_id)===Number(mmAcc)
   &&o.date==='2026-12-10'&&Number(o.delta)===5000)
  &&mmDash.account_opening.some(o=>Number(o.account_id)===Number(mmAcc)
   &&Number(o.opening)===0)
  &&mmDash.ledger_daily.some(o=>Number(o.account_id)===Number(mmAcc)
   &&o.date==='2026-12-09'&&Number(o.net)===-1172));
 r=await call('POST','/api/closing-balances',admin,{branch_id:1,
  account_id:mmAcc,period_type:'day',period_date:'2026-12-10',
  physical_cash:3828,difference_reason:'Cash short'});
 ok('mismatch closing draft 5000 diff -1172',r.status===201
  &&Number(r.body.closing_amount)===5000
  &&Number(r.body.difference)===-1172);
 const mmClose=r.body.id;
 r=await call('POST',`/api/closing-balances/${mmClose}/lock`,admin,{});
 ok('mismatch closing lock physical 3828',r.status===200
  &&Number(r.body.next_opening_amount)===3828);
 r=await call('POST',`/api/closing-balances/${mmClose}/unlock`,admin,{});
 ok('mismatch closing unlock',r.status===200);
 r=await call('DELETE',`/api/closing-balances/${mmClose}`,admin,{cause:'Balance entry deleted in test'});
 ok('mismatch closing delete',r.status===200);
 obRow=(await pool.query(`SELECT
   (SELECT COUNT(*) FROM cash_ledger WHERE ref_type='closing_balance'
     AND ref_id=?) ledger_left,
   (SELECT COUNT(*) FROM opening_balances
     WHERE source_closing_id=?) carry_left,
   (SELECT COUNT(*) FROM closing_balances WHERE id=?) closing_left`,
  [mmClose,mmClose,mmClose]))[0][0];
 ok('deleted closing leaves no ledger/carry/record',
  Number(obRow.ledger_left)===0&&Number(obRow.carry_left)===0
  &&Number(obRow.closing_left)===0);
 r=await call('GET',
  `/api/closing-balances/preview?branch_id=1&account_id=${mmAcc}`+
  '&period_type=day&period_date=2026-12-10',admin);
 ok('after closing delete balance back to opening 5000',r.status===200
  &&Number(r.body.opening_amount)===5000
  &&Number(r.body.closing_amount)===5000);
 await call('DELETE',`/api/opening-balances/${mmOb}`,admin,{cause:'Balance entry deleted in test'});

 // Payroll isolation: HRM money never plus/minus dashboard, account,
 // expense, cash ledger or profit; advance recovery stays inside HRM.
 const isoSnap=async()=>{
  const d=await call('GET','/api/dashboard?branch_id=1',admin);
  const a=(await pool.query(`SELECT opening_balance+
    COALESCE((SELECT SUM(amount) FROM cash_ledger WHERE account_id=accounts.id),0) bal
    FROM accounts WHERE id=1`))[0][0];
  const e=(await pool.query(`SELECT COALESCE(SUM(amount),0) s,COUNT(*) c
    FROM expenses WHERE status='active' AND branch_id=1`))[0][0];
  const l=(await pool.query(`SELECT COALESCE(SUM(amount),0) s,COUNT(*) c
    FROM cash_ledger WHERE branch_id=1`))[0][0];
  return{expenses:d.body.today.expenses,profit:d.body.today.profit,
   cash:d.body.today.cash_flow,account:Number(a.bal),
   expenseSum:Number(e.s),expenseCount:Number(e.c),
   ledgerSum:Number(l.s),ledgerCount:Number(l.c)};};
 const isoBefore=await isoSnap();
 r=await call('POST','/api/employees',admin,{branch_id:1,
  name:'Isolation Emp',employee_code:'EMP-ISO-1',designation:'Salesman',
  basic_salary:30000,payment_method:'bKash',mobile_banking_no:'01XXX-800001'});
 ok('isolation employee',r.status===201);const isoEmp=r.body.id;
 r=await call('POST','/api/employee-advances',admin,{employee_id:isoEmp,
  cause:'Cash Shortage',amount:1000,installment:400,advance_date:'2026-10-01'});
 ok('isolation advance no account needed',r.status===201);
 r=await call('POST','/api/payrolls/generate',admin,
  {branch_id:1,cycle:'Daily',period:'2026-10-02'});
 ok('isolation payroll generate',r.status===201);const isoPayroll=r.body.id;
 r=await call('GET',`/api/payrolls/${isoPayroll}`,admin);
 const isoItem=r.body.data.items.find(x=>x.employee_id===isoEmp);
 ok('isolation payroll net 600 deducts advance inside HRM',
  !!isoItem&&Number(isoItem.net)===600);
 await call('POST',`/api/payrolls/${isoPayroll}/approve`,admin,{});
 r=await call('POST',`/api/payroll-items/${isoItem.id}/pay`,admin,
  {payment_method:'bKash',transaction_ref:'ISO-1',payment_date:'2026-10-02'});
 ok('isolation payroll paid 600',r.status===200&&r.body.status==='paid'
  &&r.body.paid_amount===600);
 const isoAdv=(await pool.query(`SELECT amount-paid_amount bal
  FROM employee_advances WHERE employee_id=?`,[isoEmp]))[0][0];
 ok('advance recovered inside HRM balance 600',Number(isoAdv.bal)===600);
 r=await call('POST','/api/salary-payments',admin,{employee_id:isoEmp,
  month_label:'2026-10',amount:500,payment_date:'2026-10-03',
  payment_method:'Cash'});
 ok('isolation manual salary paid',r.status===201&&r.body.account_id===null);
 const isoSalId=r.body.id;
 r=await call('DELETE',`/api/salary-payments/${isoSalId}`,admin);
 ok('isolation manual salary delete',r.status===200);
 const isoAfter=await isoSnap();
 ok('payroll isolation dashboard/account/expense/ledger/profit unchanged',
  JSON.stringify(isoBefore)===JSON.stringify(isoAfter));
 r=await call('GET',`/api/payrolls/${isoPayroll}`,admin);
 const isoItemAfter=r.body.data.items.find(x=>x.employee_id===isoEmp);
 ok('payslip payroll data preserved after isolation',
  !!isoItemAfter&&isoItemAfter.employee_name==='Isolation Emp');
 // Legacy sync reverse: old HRM expense/ledger rows are archived and
 // removed by the migration SQL, HRM record preserved.
 r=await call('POST','/api/salary-payments',admin,{employee_id:isoEmp,
  month_label:'2026-09',amount:777,payment_date:'2026-09-30',
  payment_method:'Cash'});
 const legacySalId=r.body.id;
 await pool.query(`UPDATE salary_payments SET account_id=1 WHERE id=?`,[legacySalId]);
 await pool.query(`INSERT INTO expenses(branch_id,account_id,title,category,
   amount,expense_date,created_by) VALUES(1,1,
   'Salary - Isolation Emp (2026-09)','Salary',777,'2026-09-30',1)`);
 await pool.query(`INSERT INTO cash_ledger(account_id,branch_id,type,amount,
   ref_type,ref_id,entry_date,created_by)
   VALUES(1,1,'salary',-777,'salary_payment',?,'2026-09-30',1)`,[legacySalId]);
 const migSql=require('fs').readFileSync(
  require('path').join(__dirname,'../../database/migrations/2026-12-22-payroll-isolation.sql'),'utf8');
 const migConn=await require('mysql2/promise').createConnection({
  host:process.env.DB_HOST||'127.0.0.1',port:Number(process.env.DB_PORT||3306),
  user:process.env.DB_USER||'amardokan',password:process.env.DB_PASSWORD||'',
  database:process.env.DB_NAME||'amardokan360',multipleStatements:true});
 try{await migConn.query(migSql);}finally{await migConn.end();}
 const legacyLedger=Number((await pool.query(
  `SELECT COUNT(*) c FROM cash_ledger WHERE ref_type='salary_payment' AND ref_id=?`,
  [legacySalId]))[0][0].c);
 const legacyArchive=Number((await pool.query(
  `SELECT COUNT(*) c FROM hrm_payroll_ledger_archive WHERE ref_id=?`,
  [legacySalId]))[0][0].c);
 const legacyExpense=Number((await pool.query(
  `SELECT COUNT(*) c FROM expenses WHERE status='active' AND amount=777
   AND title='Salary - Isolation Emp (2026-09)'`))[0][0].c);
 const legacyRow=(await pool.query(
  `SELECT account_id,amount FROM salary_payments WHERE id=?`,[legacySalId]))[0][0];
 ok('legacy HRM ledger archived+removed, expense deleted, record preserved',
  legacyLedger===0&&legacyArchive===1&&legacyExpense===0
  &&legacyRow.account_id===null&&Number(legacyRow.amount)===777);

 // ---- Customer Due Pay: partial stays payable, full Paid, new due returns ----
 r=await call('POST','/api/customers',admin,{name:'Due Pay Test',mobile:'01799900001'});
 const dpCust=r.body.customer&&r.body.customer.id;ok('due pay customer create',r.status===201&&!!dpCust);
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:dpCust,payment:0,
  items:[{product_id:2,qty:1}]}); // Rice 380 due
 ok('due pay sale due 380',r.status===201&&r.body.invoice.due===380);
 const dpInv=r.body.invoice.id;
 r=await call('POST','/api/collections',admin,
  {customer_id:dpCust,branch_id:1,amount:200,note:'Due payment'});
 ok('partial due pay remaining 180',r.status===201&&r.body.current_due===180);
 const dpCol=r.body.id;
 const dpLedger=Number((await pool.query(
  `SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE ref_type='collection' AND ref_id=?`,
  [dpCol]))[0][0].s);
 ok('partial due pay ledger +200',dpLedger===200);
 r=await call('GET','/api/bootstrap?branch_id=1',admin);
 const dpBootInv=(r.body.invoices||[]).find(i=>i.id===dpInv);
 const dpBootCol=(r.body.collections||[]).find(c=>c.id===dpCol);
 ok('bootstrap partial: invoice due 180 + collection history',
  !!dpBootInv&&Number(dpBootInv.payment)===200&&Number(dpBootInv.due)===180
  &&!!dpBootCol&&Number(dpBootCol.amount)===200
  &&Number(dpBootCol.previous_due)===380&&Number(dpBootCol.remaining_due)===180);
 // Due-only permission user: bootstrap must carry due page data + can pay
 r=await call('POST','/api/users',admin,{username:'duepay1',password:'Duepay12345',
  full_name:'Due Pay User',role:'staff',branch_ids:[1],
  permissions:{home:['view'],customerdue:['view','create','print']}});
 ok('due-only user create',r.status===201);
 r=await login('duepay1','Duepay12345');const dpToken=r.body.token;
 ok('due-only user login',r.status===200&&!!dpToken);
 r=await call('GET','/api/bootstrap?branch_id=1',dpToken);
 ok('due-only bootstrap customers/invoices/collections/accounts',
  (r.body.customers||[]).some(c=>c.id===dpCust)
  &&(r.body.invoices||[]).some(i=>i.id===dpInv)
  &&(r.body.collections||[]).some(c=>c.id===dpCol)
  &&(r.body.accounts||[]).length>0);
 r=await call('POST','/api/collections',dpToken,
  {customer_id:dpCust,branch_id:1,amount:180,note:'Due payment'});
 ok('full due pay by due-only user clears due',
  r.status===201&&r.body.current_due===0);
 r=await call('POST','/api/sales',admin,{branch_id:1,customer_id:dpCust,payment:0,
  items:[{product_id:2,qty:1}]});
 ok('new due after Paid returns 380',r.status===201&&r.body.invoice.due===380);
 r=await call('GET','/api/bootstrap?branch_id=1',dpToken);
 const dpCustBoot=(r.body.customers||[]).find(c=>c.id===dpCust);
 ok('bootstrap new due previous_due 380 (Pay returns)',
  !!dpCustBoot&&Number(dpCustBoot.previous_due)===380);

 // ---- Deleted Reports: Cause of Delete mandatory + detail report ----
 r=await call('POST','/api/expenses',admin,{branch_id:1,title:'Cause Test Expense',amount:33});
 const ceId=r.body.id;
 r=await callDel('/api/expenses/'+ceId,admin);
 ok('expense delete without cause blocked',r.status===400
  &&/Cause of Delete is required/.test(r.body.error.message));
 r=await call('GET','/api/expenses?branch_id=1',admin);
 ok('cause-less delete kept expense',r.body.expenses.some(e=>e.id===ceId));
 r=await callDel('/api/expenses/'+ceId,admin,'Duplicate tea bill entered twice');
 ok('expense delete with cause',r.status===200);
 r=await call('GET','/api/deleted-reports?type=expense&q=Duplicate%20tea',admin);
 const delRow=r.body.deleted_reports&&r.body.deleted_reports[0];
 ok('deleted report row detail',r.status===200&&!!delRow
  &&delRow.record_type==='expense'&&Number(delRow.amount)===33
  &&delRow.cause==='Duplicate tea bill entered twice'
  &&!!delRow.deleted_by_name&&!!delRow.deleted_at);
 r=await call('GET','/api/deleted-reports?type=due_invoice',admin);
 ok('due invoice delete in report',r.body.deleted_reports
  .some(d=>/Due invoice created by mistake/.test(d.cause)&&Number(d.due_amount)===16));
 r=await call('GET','/api/deleted-reports?type=opening_balance',admin);
 ok('opening balance delete in report',r.body.deleted_reports
  .some(d=>d.cause==='Balance entry deleted in test'));
 r=await call('GET','/api/deleted-reports?type=closing_balance',admin);
 ok('closing balance delete in report',r.body.deleted_reports
  .some(d=>d.cause==='Balance entry deleted in test'));
 r=await call('POST','/api/opening-balances',admin,{branch_id:1,
  balance_type:'stock_value',entry_date:'2026-12-23',amount:10,
  direction:'receivable',note:'Cause gate test'});
 const svOb=r.body.id;
 r=await callDel('/api/opening-balances/'+svOb,admin);
 ok('opening delete without cause blocked',r.status===400
  &&/Cause of Delete is required/.test(r.body.error.message));
 r=await callDel('/api/opening-balances/'+svOb,admin,'Stock value entered by mistake');
 ok('opening delete with cause',r.status===200);
 r=await call('GET','/api/deleted-reports',staff);
 ok('staff without permission blocked deleted reports',r.status===403);
 r=await call('GET','/api/bootstrap?branch_id=1',admin);
 ok('bootstrap deleted_reports section',Array.isArray(r.body.deleted_reports)
  &&r.body.deleted_reports.some(d=>d.cause==='Duplicate tea bill entered twice'));

 // Permission gaps 2026-12-23: discount own perm, salary delete,
 // users/branches checkbox real effect.
 const mkPermUser=async(username,permissions)=>{
  const rr=await call('POST','/api/users',admin,{username,
   password:'PermGap123',full_name:username,role:'staff',
   branch_ids:[2],permissions});
  assert.equal(rr.status,201,username+' create '+JSON.stringify(rr.body));
  const lr=await login(username,'PermGap123');
  assert.equal(lr.status,200,username+' login');return lr.body.token;};
 const discTok=await mkPermUser('disconly',{home:['view'],
  multishopdiscount:['view','create','edit']});
 r=await call('PUT','/api/products/1/discount',discTok,
  {branch_id:2,discount:3});
 ok('discount-only user saves discount',r.status===200&&Number(r.body.discount)===3);
 r=await call('PUT','/api/products/1/stock',discTok,{branch_id:2,qty:80});
 ok('discount-only user cannot change stock',r.status===403);
 const stockTok=await mkPermUser('stockonly',{home:['view'],
  multishopstock:['view','create']});
 r=await call('PUT','/api/products/1/stock',stockTok,
  {branch_id:2,qty:80,discount:1});
 ok('stock user cannot change discount',r.status===403);
 r=await call('PUT','/api/products/1/stock',stockTok,{branch_id:2,qty:80});
 ok('stock user qty-only save ok',r.status===200);
 r=await call('PUT','/api/products/1/discount',admin,{branch_id:2,discount:2});
 ok('discount restored',r.status===200);
 const salTok=await mkPermUser('saldel',{home:['view'],
  salary:['view','create','edit','delete','print']});
 r=await call('POST','/api/employees',admin,{branch_id:2,
  name:'Perm Gap Emp',salary:1000});
 const permEmpId=r.body.id;
 r=await call('POST','/api/salary-payments',admin,
  {employee_id:permEmpId,month:'December',amount:100});
 ok('salary payment created for delete test',r.status===201||r.status===200);
 const salPayId=r.body.id||r.body.payment?.id;
 r=await call('DELETE','/api/salary-payments/'+salPayId,staff);
 ok('salary delete without checkbox 403',r.status===403);
 r=await call('DELETE','/api/salary-payments/'+salPayId,salTok);
 ok('salary delete with checkbox ok',r.status===200);
 const mgrTok=await mkPermUser('branchmgr',{home:['view'],
  branches:['view','create','edit'],users:['view','create','edit','delete']});
 r=await call('POST','/api/branches',mgrTok,{name:'Perm Gap Branch'});
 ok('branches create checkbox works non-admin',r.status===201);
 r=await call('POST','/api/branches',staff,{name:'No Perm Branch'});
 ok('branches create without checkbox 403',r.status===403);
 r=await call('POST','/api/users',mgrTok,{username:'permgapkid',
  password:'PermGap123',full_name:'Perm Gap Kid',role:'staff',
  branch_ids:[2],permissions:{home:['view']}});
 ok('users create checkbox works non-admin',r.status===201);
 const kidId=r.body.id;
 r=await call('DELETE','/api/users/'+kidId,mgrTok);
 ok('users delete checkbox own-created ok',r.status===200);
 r=await call('GET','/api/users',mgrTok);
 const staffRow=r.body.users.find(u=>u.username==='staff1');
 ok('users view checkbox lists scoped users only',r.status===200
  &&r.body.users.some(u=>u.username==='branchmgr')&&!staffRow);

 // Login lockout enumeration: locked account must look exactly like
 // a wrong password / unknown user — same status, code and message,
 // never a distinct 429 that proves the User ID exists.
 const generic={error:{code:'UNAUTHORIZED',message:'Invalid User ID or password'}};
 r=await login('nosuchuser','wrongpass');
 ok('unknown user generic 401',r.status===401
  &&JSON.stringify(r.body)===JSON.stringify(generic));
 for(let i=0;i<5;i++){
  r=await login('pos4','wrongpass');
  ok(`wrong password generic 401 #${i+1}`,r.status===401
   &&JSON.stringify(r.body)===JSON.stringify(generic));}
 const lockRow=(await pool.query(
  `SELECT locked_until FROM users WHERE username='pos4'`))[0][0];
 ok('account locked after 5 fails',!!lockRow.locked_until
  &&new Date(lockRow.locked_until)>new Date());
 r=await login('pos4','Pos4pass123');
 ok('correct password while locked: generic 401, no enumeration',
  r.status===401&&JSON.stringify(r.body)===JSON.stringify(generic));
 const lockRow2=(await pool.query(
  `SELECT locked_until FROM users WHERE username='pos4'`))[0][0];
 ok('attempt while locked does not extend lock',
  new Date(lockRow2.locked_until).getTime()
  ===new Date(lockRow.locked_until).getTime());
 await pool.query(`UPDATE users SET locked_until=DATE_SUB(NOW(),INTERVAL 1 MINUTE)
  WHERE username='pos4'`);
 r=await login('pos4','Pos4pass123');
 ok('login ok after lock expires',r.status===200&&!!r.body.token);

 console.log(`\nALL ${pass} INTEGRATION TESTS PASS`);
 await app.close();await pool.end();
})().catch(async e=>{console.error('FAIL',e);try{await pool.end();}catch{}process.exit(1);});
