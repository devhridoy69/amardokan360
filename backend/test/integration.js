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
 // Login lockout: 5 fails on pos4
 for(let i=0;i<5;i++)await login('pos4','wrongpass');
 r=await login('pos4','Pos4pass123');ok('login lockout 429',r.status===429);
 console.log(`\nALL ${pass} INTEGRATION TESTS PASS`);
 await app.close();await pool.end();
})().catch(async e=>{console.error('FAIL',e);try{await pool.end();}catch{}process.exit(1);});
