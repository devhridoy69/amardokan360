'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const apiClient=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');
const products=fs.readFileSync(path.join(root,'backend/src/routes/products.js'),'utf8');
const bootstrap=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');

function calcSandbox(draft){
 const start=html.indexOf('function calcDraft()');
 const end=html.indexOf('function syncDraftLight()',start);
 assert.ok(start>0&&end>start);
 const sandbox={
  DRAFT:draft,S:{products:[{name:'Demo P',buy:35,sell:60}]},
  syncDraftLight(){},draftPrevDue:()=>0,
  cartProductSummary:items=>({qty:items.reduce((a,i)=>a+i.qty,0),items:items.length,text:''})
 };
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 return sandbox;
}

test('purchase payment empty by default: full amount due, manual works, sale auto untouched',()=>{
 assert.match(html,/payment:kind==="purchase"\?"":0,receive:0,paymentManual:kind==="purchase",paymentAuto:false/);
 assert.match(html,/if\(!DRAFT\.paymentManual&&\(sale\|\|DRAFT\.paymentAuto\)\)DRAFT\.payment=Math\.max\(0,bill\)/);
 assert.ok(html.includes('value="\'+(d.payment===""||d.payment==null?"":d.payment)+\'" placeholder="Payment"'));
 assert.match(accounts,/const paymentC=cents\(b\.payment\?\?0\); \/\/ empty payment = full supplier due/);

 const empty=calcSandbox({kind:'purchase',items:[{name:'Demo P',price:35,sell:60,buy:35,discAmt:5,qty:30}],
  discount:0,discUnit:'৳',transport:0,transUnit:'৳',vat:0,vatUnit:'%',
  payment:'',paymentManual:true,paymentAuto:false,receive:0,receiveManual:false});
 let t=empty.calcDraft();
 assert.equal(t.bill,1050);assert.equal(t.enteredPayment,0);
 assert.equal(t.payment,0);assert.equal(t.due,1050);assert.equal(t.totalDue,1050);

 const manual=calcSandbox({kind:'purchase',items:[{name:'Demo P',price:35,sell:60,buy:35,discAmt:5,qty:30}],
  discount:0,discUnit:'৳',transport:0,transUnit:'৳',vat:0,vatUnit:'%',
  payment:400,paymentManual:true,paymentAuto:false,receive:0,receiveManual:false});
 t=manual.calcDraft();
 assert.equal(t.payment,400);assert.equal(t.due,650);

 const sale=calcSandbox({kind:'sale',items:[{name:'Demo P',price:55,sell:60,buy:35,discAmt:5,qty:2}],
  discount:0,discUnit:'৳',transport:0,transUnit:'৳',vat:0,vatUnit:'%',
  payment:0,paymentManual:false,paymentAuto:false,receive:0,receiveManual:false});
 t=sale.calcDraft();
 assert.equal(t.bill,110);assert.equal(t.payment,110);assert.equal(t.due,0);
});

test('purchase row price updates product master everywhere',()=>{
 // frontend local master + all-branch discount clamp (list/POS/barcode/reports read p.buy/p.sell)
 assert.match(html,/p\.buy=i\.price;if\(i\.sell\)p\.sell=i\.sell;/);
 assert.match(html,/p\.discountAmount=Math\.min\(_pmax,Math\.max\(0,\+p\.discountAmount\|\|0\)\)/);
 assert.match(html,/Object\.keys\(p\.shops\|\|\{\}\)\.forEach\(function\(bid\)\{var e=p\.shops\[bid\]/);
 assert.match(html,/price:bestPrice\(p,operatingShopId\(\)\),discount:discountAmount\(p,shopEntry\(p,operatingShopId\(\)\)\),originalPrice:\+p\.sell\|\|0/);
 // backend create: master update + clamp every branch discount
 assert.match(accounts,/UPDATE products SET buy_price=\?,sell_price=\? WHERE id=\?/);
 assert.match(accounts,/UPDATE branch_stock SET discount=LEAST\(discount,\?\) WHERE product_id=\?/);
 // backend purchase-edit price sync endpoint + frontend call
 assert.match(accounts,/app\.put\('\/purchases\/:id\/prices'/);
 assert.match(accounts,/UPDATE purchase_items SET buy_price=\?,sell_price=\?,discount=\?/);
 assert.match(accounts,/UPDATE purchases SET subtotal=\?,total_amount=\?,payment=\?,due=\? WHERE id=\?/);
 assert.match(apiClient,/path = isEdit \? "\/api\/purchases\/" \+ d\.editId/);
 // final price never below buy in bootstrap/barcode endpoints
 assert.match(bootstrap,/Math\.min\(cents\(p\.branch_discount\),maxDiscC\)/);
 assert.match(products,/LEAST\(COALESCE\(bs\.discount,0\)/);
 // stock value / profit read master buy_price
 assert.match(bootstrap,/SUM\(bs\.qty\*p\.buy_price\)/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('purchase save/print stays in Product Purchase with fresh form',()=>{
 assert.doesNotMatch(html,/location\.hash="#\/purchaseinvoicelist";\s*\}\},/);
 assert.match(html,/Stay in Product Purchase with the fresh form/);
 assert.match(html,/if\(currentRoute\(\)!=="purchase"\)location\.hash="#\/purchase";else render\(false\)/);
 assert.match(html,/else if\(mode==="print"\|\|mode==="printpos"\|\|mode==="save"\)\{\s*FOCUS_SCAN=true;render\(false\);printHtml/);
 assert.match(html,/DRAFT=newDraft\(kind\);/);
});
