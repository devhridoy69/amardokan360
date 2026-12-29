'use strict';
/* Bootstrap unit test with a mocked MariaDB layer (no DB needed).
   Stubs src/db in the require cache before loading the app, then drives
   GET /api/bootstrap + supplier-groups via app.inject with real JWTs. */
const test=require('node:test');const assert=require('node:assert');
const {preset}=require('../src/permissions');
const settingsStore={business_info:{name:'Lokman Super Shop'},
 loyalty:{enabled:true,money_amount:50,points:2,validity_days:90,expiry_date:null},
 supplier_groups:['Wholesale'],expense_heads:['Rent'],
 secret_internal_key:'must-not-leak-to-staff'};
const branches=[{id:1,name:'Main',status:'active'},{id:2,name:'Branch 2',status:'active'}];
function handler(sql,params=[]){
 const s=sql.replace(/\s+/g,' ');
 if(/^(INSERT|UPDATE|DELETE)/.test(s.trim())){
  if(s.includes('INTO settings'))settingsStore[params[0]]=JSON.parse(params[1]);
  return{insertId:99,affectedRows:1};}
 if(s.includes('FROM users u LEFT JOIN roles')){ // middleware requireAuth
  if(params[0]===1)return[{id:1,username:'admin',full_name:'Admin',role:'admin',
   branch_id:null,status:'active',token_version:0,branch_ids:null,perms:preset('all')}];
  return[{id:2,username:'staff1',full_name:'Staff One',role:'staff',
   branch_id:2,status:'active',token_version:0,branch_ids:[2],
   perms:{home:['view'],newinvoice:['view','create'],invoicelist:['view'],
    newproduct:['view'],newcustomer:['view','create'],collection:['view']}}];}
 if(s.includes('FROM settings')&&s.includes('SELECT k,v'))
  return Object.entries(settingsStore).map(([k,v])=>({k,v,updated_at:'2026-12-25T00:00:00.000Z'}));
 if(s.includes('FROM settings WHERE k=?'))
  return settingsStore[params[0]]!==undefined?[{v:settingsStore[params[0]]}]:[];
 if(s.includes('today_sales'))return branches.map(b=>({...b,today_sales:100,today_invoices:2}));
 if(s.includes('FROM branches'))return s.includes('WHERE id IN')
  ?branches.filter(b=>params.includes(b.id)):branches;
 if(s.includes('FROM roles r'))return[
  {id:1,slug:'admin',name:'Admin',base_role:'admin',is_system:1,permissions:null,user_count:1},
  {id:2,slug:'manager',name:'Manager',base_role:'manager',is_system:1,permissions:null,user_count:0},
  {id:3,slug:'staff',name:'Staff',base_role:'staff',is_system:1,permissions:null,user_count:1},
  {id:4,slug:'custom',name:'Custom',base_role:'staff',is_system:1,permissions:null,user_count:0},
  {id:5,slug:'role-cashier',name:'Cashier',base_role:'staff',is_system:0,
   permissions:{home:['view'],newinvoice:['view','create']},user_count:0}];
 if(s.includes('JSON_ARRAYAGG(ub.branch_id)'))return[{id:2,username:'staff1',
  full_name:'Staff One',role:'staff',branch_id:2,status:'active',
  branch_name:'Branch 2',branch_ids:[2]}];
 if(s.includes('FROM branch_stock bs JOIN products')) // dashboard stock agg
  return[{qty:50,value:350,products:1,warnings:0}];
 if(s.includes('FROM branch_stock'))return[
  {branch_id:1,product_id:1,qty:80,discount:2,branch_name:'Main'},
  {branch_id:2,product_id:1,qty:75,discount:2,branch_name:'Branch 2'}]
  .filter(r=>!params.length||params.includes(r.branch_id));
 if(s.includes('FROM products'))return[{id:1,name:'Pran Chips',barcode:'1006',
  group_name:'Snacks',unit:'Pcs',buy_price:7,sell_price:10,alert_qty:5,status:'active'}];
 if(s.includes('previous_due'))return[{id:3,name:'Karim',mobile:'01',points:5,
  opening_due:0,previous_due:380,status:'active'}];
 if(s.includes('DISTINCT group_name'))return[{group_name:'General'}];
 if(s.includes('total_due'))return[{id:4,company_name:'Supplier A',
  group_name:'General',opening_due:0,total_due:215,status:'active'}];
 if(s.includes('FROM accounts'))return[{id:1,name:'Cash',type:'cash',
  opening_balance:0,balance:1234,status:'active'}];
 if(s.includes('gross_sales'))return[{sales:40,gross_sales:40,return_sales:0,received:40,due:0,
  invoices:1,profit:15,vat:0,transport:0,points:0}];
 if(s.includes('FROM invoice_items'))return[{id:11,invoice_id:7,product_id:1,
  product_name:'Pran Chips',rate:10,discount:2,price:8,qty:5,line_total:40}];
 if(s.includes("status='draft'")&&s.includes('FROM invoices i'))return[];
 if(s.includes('FROM invoices i'))return[{id:7,invoice_no:'INV-1007',branch_id:2,
  branch_name:'Branch 2',customer_name:'Karim',total_bill:40,payment:40,due:0,
  status:'completed',created_by_name:'Staff One'}];
 if(s.includes('SUM(ii.qty'))return[{qty:5}];
 if(s.includes('FROM purchase_items'))return[{id:21,purchase_id:9,product_id:1,qty:100}];
 if(s.includes('FROM purchases p'))return[{id:9,purchase_no:'PUR-1009',branch_id:1,
  branch_name:'Main',total_amount:700,payment:0,due:700,status:'completed'}];
 if(s.includes('total_amount),0) total'))return[{total:700,paid:0}];
 if(s.includes('FROM collections c'))return[{id:5,customer_id:3,amount:380,
  customer_name:'Karim'}];
 if(s.includes('FROM collections'))return[{total:380}];
 if(s.includes('FROM expenses e'))return[{id:6,title:'Tea',amount:50,branch_name:'Main'}];
 if(s.includes('FROM expenses'))return[{total:50}];
 if(s.includes('FROM supplier_payments sp'))return[{id:8,supplier_id:4,amount:215,
  supplier_name:'Supplier A'}];
 if(s.includes('FROM supplier_payments'))return[{total:215}];
 if(s.includes('FROM transfers'))return[];
 if(s.includes('FROM product_groups'))return[{id:1,name:'Snacks'}];
 if(s.includes('FROM product_units'))return[{id:1,name:'Pcs'}];
 if(s.includes('FROM customer_groups'))return[{id:1,name:'General'}];
 if(s.includes('FROM activity_logs'))return[{id:31,action:'Login',
  user_name:'Admin',username:'admin',branch_name:'Main'}];
 if(s.includes('FROM stock_updates'))return[{id:41,product_name:'Pran Chips',qty_added:10}];
 if(s.includes('FROM discount_updates'))return[{id:42,product_name:'Pran Chips',discount:2}];
 if(s.includes('FROM product_damage d'))return[];
 if(s.includes('FROM product_damage'))return[{total:0}];
 if(s.includes('FROM point_history'))return[{id:51,customer_name:'Karim',points:2}];
 if(s.includes('FROM shift_swaps')){const e=new Error("Table 'db.shift_swaps' doesn't exist");
  e.code='ER_NO_SUCH_TABLE';e.sqlMessage=e.message;throw e;}
 if(s.includes('FROM warehouse_stock')){const e=new Error("Unknown column 'ws.qty' in 'field list'");
  e.code='ER_BAD_FIELD_ERROR';e.sqlMessage=e.message;throw e;}
 if(s.includes('FROM cash_ledger'))return[{net:1234,total_in:2000,total_out:766}];
 return[];}
const fakeDb={pool:{end:async()=>{}},pingDb:async()=>true,
 q:async(sql,params)=>handler(sql,params),
 one:async(sql,params)=>handler(sql,params)[0]||null,
 tx:async fn=>fn(null)};
require.cache[require.resolve('../src/db')]={exports:fakeDb};
const {buildApp}=require('../src/app');
const {signToken}=require('../src/auth');
const adminTok=signToken({id:1,username:'admin',role:'admin',token_version:0});
const staffTok=signToken({id:2,username:'staff1',role:'staff',token_version:0});

test('bootstrap: admin gets every section in one response',async()=>{
 const app=buildApp({logger:false});
 const r=await app.inject({method:'GET',url:'/api/bootstrap?branch_id=2',
  headers:{authorization:`Bearer ${adminTok}`}});
 assert.equal(r.statusCode,200,r.body);
 const b=r.json();
 assert.equal(b.user.username,'admin');
 assert.equal(b.current_branch_id,2);
 assert.equal(b.branches.length,2);
 assert.equal(b.users.length,1);assert.deepEqual(b.users[0].branch_ids,[2]);
 assert.equal(b.products[0].stock.length,2); // admin cross-branch stock detail
 assert.equal(b.transfer_branches.length,2);
 assert.equal(b.roles.length,5);assert.equal(b.roles[4].name,'Cashier');
 assert.equal(b.products[0].branch_qty,75);
 assert.equal(b.products[0].final_price,8);
 assert.equal(b.customers[0].previous_due,380);
 assert.equal(b.suppliers[0].total_due,215);
 assert.equal(b.accounts[0].balance,1234);
 assert.equal(b.dashboard.today.sales,40);
 assert.equal(b.dashboard.today.profit,15);
 assert.equal(b.dashboard.stock.qty,50);
 assert.equal(b.invoices[0].items[0].line_total,40);
 assert.equal(b.purchases[0].items.length,1);
 assert.equal(b.collections.length,1);assert.equal(b.expenses.length,1);
 assert.equal(b.supplier_payments.length,1);
 assert.deepEqual(b.drafts,[]);
 assert.equal(b.settings.secret_internal_key,'must-not-leak-to-staff');
 assert.equal(b.loyalty.money_amount,50);
 assert.equal(b.loyalty_history.length,0); // points removed
 assert.deepEqual(b.product_groups,[{id:1,name:'Snacks'}]);
 assert.deepEqual(b.supplier_groups,[{name:'General'},{name:'Wholesale'}]);
 assert.deepEqual(b.expense_heads,[{name:'Rent'}]);
 assert.equal(b.stock_updates.length,1);
 assert.equal(b.discount_updates.length,1);
 assert.equal(b.logs.length,1);
 for(const k of['warehouses','stock_transfers','cashier_shifts','employees',
  'attendance','salary_payments','advance_bookings','racks','product_racks'])
  assert.ok(Array.isArray(b[k]),`bootstrap section ${k}`);
 // Optional-module isolation: HRM + warehouse failures stay in their
 // module with a safe exact reason; dashboard/POS data still loads.
 assert.equal(b.section_errors.shift_swaps.code,'MISSING_TABLE');
 assert.equal(b.section_errors.shift_swaps.table,'shift_swaps');
 assert.match(b.section_errors.shift_swaps.message,/table is missing: shift_swaps/);
 assert.equal(b.section_errors.warehouse_stock.code,'MISSING_COLUMN');
 assert.deepEqual(b.shift_swaps,[]);assert.deepEqual(b.warehouse_stock,[]);
 assert.equal(b.dashboard.today.sales,40);assert.equal(b.products.length,1);
 await app.close();});

test('bootstrap: staff sections permission-gated + branch-locked',async()=>{
 const app=buildApp({logger:false});
 const r=await app.inject({method:'GET',url:'/api/bootstrap',
  headers:{authorization:`Bearer ${staffTok}`}});
 assert.equal(r.statusCode,200,r.body);
 const b=r.json();
 assert.equal(b.current_branch_id,2); // single assigned branch auto
 assert.deepEqual(b.branches.map(x=>x.id),[2]);
 assert.deepEqual(b.users,[]);            // admin-only
 assert.deepEqual(b.suppliers,[]);        // no supplier perm
 assert.deepEqual(b.purchases,[]);
 assert.deepEqual(b.expenses,[]);
 assert.deepEqual(b.logs,[]);             // no activitylogs perm
 assert.deepEqual(b.loyalty_history,[]);
 for(const k of['warehouses','stock_transfers','cashier_shifts','employees',
  'attendance','salary_payments','advance_bookings','racks'])
  assert.deepEqual(b[k],[],`staff gated ${k}`);
 assert.equal(b.products[0].branch_qty,75); // own branch stock only
 assert.equal(b.customers.length,1);      // newcustomer view
 assert.equal(b.invoices.length,1);
 assert.equal(b.settings.secret_internal_key,undefined); // filtered
 assert.equal(b.settings.business_info.name,'Lokman Super Shop');
 assert.equal(b.loyalty.points,2);        // POS still gets loyalty cfg
 const foreign=await app.inject({method:'GET',url:'/api/bootstrap?branch_id=1',
  headers:{authorization:`Bearer ${staffTok}`}});
 assert.equal(foreign.statusCode,403);
 const anon=await app.inject({method:'GET',url:'/api/bootstrap'});
 assert.equal(anon.statusCode,401);
 await app.close();});

test('supplier-groups minimal CRUD (settings-backed)',async()=>{
 const app=buildApp({logger:false});
 const h={authorization:`Bearer ${adminTok}`};
 let r=await app.inject({method:'POST',url:'/api/supplier-groups',
  headers:h,payload:{name:'Importer'}});
 assert.equal(r.statusCode,201,r.body);
 r=await app.inject({method:'GET',url:'/api/supplier-groups',headers:h});
 assert.deepEqual(r.json().data.map(x=>x.name),
  ['General','Importer','Wholesale']);
 r=await app.inject({method:'DELETE',url:'/api/supplier-groups/Importer',
  headers:h});
 assert.equal(r.statusCode,200);
 r=await app.inject({method:'GET',url:'/api/supplier-groups',
  headers:{authorization:`Bearer ${staffTok}`}});
 assert.equal(r.statusCode,403); // no supplier view
 await app.close();await fakeDb.pool.end();});

test('migration order: HRM base runs before HRM UI additions',()=>{
 const fs=require('fs'),path=require('path');
 const files=fs.readdirSync(path.join(__dirname,'../../database/migrations')).sort();
 assert.ok(files.indexOf('2026-12-22-hrm.sql')<files.indexOf('2026-12-22-hrm2-ui.sql'),
  files.join(','));});
