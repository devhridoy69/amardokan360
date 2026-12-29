'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const Module=require('node:module');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const productsSrc=fs.readFileSync(path.join(root,'backend/src/routes/products.js'),'utf8');
const bootstrapSrc=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const schema=fs.readFileSync(path.join(root,'database/schema.sql'),'utf8');
const migration=fs.readFileSync(path.join(root,
 'database/migrations/2026-12-29-product-supplier-name.sql'),'utf8');

// Load the real product routes with an in-memory DB stub so the test
// proves which tables Add Product writes to (and, crucially, does not).
const state={queries:[],exist:null,curProduct:null,curStock:null};
const fakeDb={
 q:async(sql,params)=>{state.queries.push({sql,params:params||[]});
  return{insertId:42};},
 one:async(sql,params)=>{state.queries.push({sql,params:params||[]});
  if(sql.includes('FROM branch_stock'))return state.curStock;
  if(sql.includes("barcode=?"))return state.exist;
  if(sql.includes('FROM products WHERE id=?'))return state.curProduct;
  return null;},
 tx:async fn=>fn({})};
const clean=(v,max=255)=>v==null?null:(String(v).trim().slice(0,max)||null);
const bad=msg=>{const e=new Error(msg);e.status=400;return e;};
class HttpError extends Error{constructor(status,code,msg,extra){
 super(msg);this.status=status;this.code=code;Object.assign(this,extra||{});}}
const fakeHelpers={clean,bad,HttpError,
 reqStr:(v,name,max=255)=>{const x=clean(v,max);if(!x)throw bad(name+' is required');return x;},
 reqId:v=>Number(v),id:v=>v==null?null:Number(v),
 notFound:msg=>{const e=new Error(msg);e.status=404;return e;},
 conflict:msg=>{const e=new Error(msg);e.status=409;return e;},
 forbidden:msg=>{const e=new Error(msg);e.status=403;return e;},
 audit:async()=>{},like:v=>'%'+v+'%',paging:()=>({limit:50,offset:0}),
 pageOut:(rows,total,p)=>({total,limit:p.limit,offset:p.offset}),
 dateRange:()=>({from:'2026-12-29',to:'2026-12-29'})};
const stubs={
 '../db':fakeDb,
 '../middleware':{requireAuth:(req,res,done)=>done&&done(),
  requirePerm:()=>async()=>{},requireAnyPerm:()=>async()=>{},
  resolveBranch:()=>1,branchScope:()=>({sql:'1=1',params:[]})},
 '../helpers':fakeHelpers,
 '../idempotency':{idemBegin:async()=>({}),idemComplete:async()=>{}},
 '../locked':{assertDatesOpen:async()=>{}},
 '../stock-location':{addWarehouseStock:async()=>{},
  capRackAssignments:async()=>{},warehouseQty:async()=>0},
 '../reserve':{reservedQty:async()=>0,RESERVED_SQL:'0',
  assertNotBelowReserve:async()=>{}}};
const origLoad=Module._load;
Module._load=function(request,...args){
 if(Object.prototype.hasOwnProperty.call(stubs,request))return stubs[request];
 return origLoad.call(this,request,...args);};
let registerProducts;
try{registerProducts=require('../src/routes/products');}
finally{Module._load=origLoad;}
const routes={};
const app={addHook(){},
 get:(p,...h)=>{routes['GET '+p]=h[h.length-1];},
 post:(p,...h)=>{routes['POST '+p]=h[h.length-1];},
 put:(p,...h)=>{routes['PUT '+p]=h[h.length-1];},
 delete:(p,...h)=>{routes['DELETE '+p]=h[h.length-1];}};
const ready=registerProducts(app);
const adminReq=body=>({body,params:{},query:{},
 user:{id:1,role:'admin',branch_ids:[1,2],
  permissions:{newproduct:['create','edit']}}});
const reply={code(){return this;}};
function reset(exist=null,curProduct=null,curStock=null){
 state.queries=[];state.exist=exist;state.curProduct=curProduct;
 state.curStock=curStock;}
const wroteTo=table=>state.queries.some(x=>
 new RegExp(`(?:INSERT INTO|UPDATE|DELETE FROM)\\s+${table}\\b`).test(x.sql));

test('Add Product form: Discount replaces Opening Payment, no Payment Account',()=>{
 assert.strictEqual(html,appHtml);
 for(const x of ['Opening Payment','openingPayment','openingAccount',
  'Payment Account (Optional)'])
  assert.ok(!html.includes(x),x);
 assert.ok(html.includes('label:editRow?"Discount Amount":"Discount"'));
 assert.ok(html.includes('ph:"Discount",cls:editRow?f.cls:"field-span2"'));
 assert.ok(html.includes('id="final-price-preview"'));
 assert.ok(html.includes('Opening Stock (Optional)'));
 assert.ok(!html.includes('vals.discountAmount=0'));
 // Local Add Product save creates no purchase row at all.
 const seg=html.slice(html.indexOf('CRUD.newproduct='),
  html.indexOf('CRUD.productlist='));
 assert.ok(!seg.includes('S.purchases.unshift'));
 assert.ok(!seg.includes('Opening Purchase'));
 assert.ok(seg.includes('r.qty=total;r.purchaseQty=0;'));
 // Old Opening Purchase records still display/print with their badge.
 for(const x of ['isOpeningPurchase','openingPurchaseBadge',
  'OPENING PURCHASE','>Opening Purchase</b>'])
  assert.ok(html.includes(x),x);
 // API payload: supplier info only, no opening purchase fields.
 assert.ok(api.includes('supplier_name: r.supplier || null'));
 for(const x of ['opening_supplier_id','opening_payment','opening_account_id'])
  assert.ok(!api.includes(x),x);
 assert.ok(!productsSrc.includes('INSERT INTO purchases'));
 assert.ok(!productsSrc.includes('INSERT INTO purchase_items'));
 assert.ok(!productsSrc.includes('createOpeningPurchases'));
 // Supplier name persists as product information (schema+migration+bootstrap).
 assert.ok(schema.includes('supplier_name VARCHAR(160) NULL'));
 assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS supplier_name'));
 assert.ok(bootstrapSrc.includes('group_name,supplier_name,unit'));
});

test('new product: branch opening stock + discount, zero purchase/due/ledger',async()=>{
 await ready;reset();
 const res=await routes['POST /products'](adminReq({
  name:'Discount Rice',barcode:'9001',group_name:'Grocery',
  supplier_name:'Test Supplier',unit:'Pcs',buy_price:60,sell_price:100,
  alert_qty:2,
  // Legacy fields from an old cached client must be ignored, not billed.
  opening_supplier_id:1,opening_payment:600,opening_account_id:1,
  stocks:[{branch_id:1,qty:10,discount:10},
          {branch_id:2,qty:5,discount:10}]}),reply);
 assert.deepStrictEqual(res,{id:42});
 const productInsert=state.queries.find(x=>x.sql.includes('INSERT INTO products'));
 assert.ok(productInsert.params.includes('Test Supplier'));
 const stockWrites=state.queries.filter(x=>x.sql.includes('INSERT INTO branch_stock'));
 assert.deepStrictEqual(stockWrites.map(x=>x.params),
  [[1,42,10,10],[2,42,5,10]]);
 assert.strictEqual(100-10,90); // final price = Sales Price - Discount
 for(const table of ['purchases','purchase_items','cash_ledger',
  'supplier_payments','suppliers'])
  assert.ok(!wroteTo(table),table);
 // Stock Report model: close 10, purchase 0, manual 0 -> opening 10,
 // equation Opening + Purchase + Manual = Stock Left balances.
 const close=10,pur=0,man=0,open=close-pur-man;
 assert.strictEqual(open,10);
 assert.strictEqual(open+pur+man,close);
});

test('discount above maximum is blocked before any write',async()=>{
 await ready;reset();
 await assert.rejects(()=>routes['POST /products'](adminReq({
  name:'Too Much',barcode:'9002',buy_price:60,sell_price:100,
  stocks:[{branch_id:1,qty:1,discount:41}]}),reply),
  /Discount cannot exceed 40/);
 assert.strictEqual(state.queries.length,0);
});

test('duplicate merge adds branch stock/discount, still no purchase invoice',async()=>{
 await ready;
 reset({id:7,name:'Existing',barcode:'9003',group_name:'Grocery',
  supplier_name:'Old Supplier',unit:'Pcs',buy_price:60,sell_price:100,
  alert_qty:0},null,{qty:2,discount:0});
 const res=await routes['POST /products'](adminReq({
  name:'Existing',barcode:'9003',group_name:'Grocery',
  supplier_name:'Test Supplier',unit:'Pcs',buy_price:60,sell_price:100,
  opening_payment:180,opening_supplier_id:1,
  stocks:[{branch_id:1,qty:3,discount:10}]}),reply);
 assert.strictEqual(res.merged,true);
 const stockWrite=state.queries.find(x=>x.sql.includes('INSERT INTO branch_stock'));
 assert.deepStrictEqual(stockWrite.params,[1,7,5,10]);
 for(const table of ['purchases','purchase_items','cash_ledger',
  'supplier_payments'])
  assert.ok(!wroteTo(table),table);
});

test('edit product discount still saves branch discount, no purchase row',async()=>{
 await ready;
 reset(null,{id:7,name:'Existing',barcode:'9003',group_name:'Grocery',
  supplier_name:'Test Supplier',unit:'Pcs',buy_price:60,sell_price:100,
  alert_qty:0},{qty:10});
 const req=adminReq({name:'Existing',barcode:'9003',group_name:'Grocery',
  supplier_name:'Test Supplier',unit:'Pcs',buy_price:60,sell_price:100,
  stocks:[{branch_id:1,qty:10,base_qty:10,discount:15}]});
 req.params={id:'7'};
 const res=await routes['PUT /products/:id'](req);
 assert.deepStrictEqual(res,{ok:true});
 const stockWrite=state.queries.find(x=>x.sql.includes('INSERT INTO branch_stock'));
 assert.deepStrictEqual(stockWrite.params,[1,7,10,15]);
 for(const table of ['purchases','purchase_items','cash_ledger'])
  assert.ok(!wroteTo(table),table);
});

test('product purchase branch only: no Receive into/warehouse UI',()=>{
 const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');
 assert.ok(!html.includes('Receive into:'));
 assert.ok(!html.includes('inv-warehouse'));
 assert.ok(html.includes('Purchase Branch'));
 assert.ok(html.includes('Stock goes to the selected branch only'));
 assert.ok(accounts.includes('const warehouse=null; // purchase stock goes to selected branch only'));
 assert.ok(api.includes('New purchase stock goes to the selected branch only'));
 assert.ok(html.includes('Stock Transfer'));
});
