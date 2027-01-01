'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const accounts=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');
test('product purchase form spec + discount floor + history/print',()=>{
 assert.strictEqual(html,appHtml);
 for(const label of ['Challan Number','Invoice Number','Search supplier',
  'App.addSupplierModal()','>Barcode Machine</label>','>Product</label>','Search product',
  '"Product","Qty","Buy Price","Total Buy Price","Sell Price","Total Sell Price","Discount","Barcode"',
  'pur-barcode-cell','pur-totalrow','aria-label="Remove item"',
  '>Discount</label>','>Select Account</label>','>Category</label>','>Group</label>','catTypeHtml("inv-group"','catTypeHtml("inv-category"','>Payment</label>',
  '>Line Total :</span>','>Discount :</span>','>Transport</span>','>Previous Due :</span>','>Vat</span>','>Total Bill :</span>','>Payment :</span>','>Current Due :</span>','>Total Due :</span>','Product Purchase Report','_defStart=today()','def:_defStart',
  '(sale?"Perform Sale":"Purchase")','(sale?"Perform Sale + POS Print":"A4 Print")','>POS Print</button>','>Save as Draft</button>',
  '"Challan No"','Total Buy: ','Total Sell: '])
  assert.ok(html.includes(label),label);
 assert.ok(html.includes('Discount cannot take Sell Price below Purchase Price'));
 // per-product sell discount: auto-fill existing, editable, final=sell-disc,
 // buy total unchanged; Purchase save auto-prints after success only
 assert.ok(html.includes('aria-label="Discount" placeholder="Discount"'));
 assert.ok(html.includes('discAmt:disc,sell:p.sell'));
 assert.ok(html.includes('Final Sell: '));
 assert.ok(html.includes('kind==="purchase"&&mode==="save"'));
 assert.ok(accounts.includes('addBranchStock(conn,branchId,l.product_id,l.qty,l.discount)'));
 assert.ok(api.includes('discount: num(i.discAmt)'));
 assert.ok(html.includes('route==="purchase"?"printpos":"print"'));
 assert.ok(accounts.includes('Discount cannot take Sell Price below Purchase Price'));
 assert.ok(accounts.includes('LEAST(discount'));
 assert.ok(api.includes('note: i.note || i.desc || undefined'));
 assert.ok(fs.existsSync(path.join(root,
  'database/migrations/2026-12-23-product-purchase.sql')));
 assert.ok(fs.existsSync(path.join(root,
  'database/migrations/2026-12-24-purchase-group.sql')));
 assert.ok(accounts.includes('purchase_group'));
 assert.ok(api.includes('purchase_group: d.group'));
 // screenshot order: challan, invoice, date, supplier, barcode, product
 assert.ok(html.indexOf('challanCol+invoiceCol+dateCol+partyCol+barcodeCol+productCol')>0);
 // invoice number system-generated readonly, date selectable default today
 assert.ok(html.includes('readonly value="'));
 assert.ok(html.includes('id="inv-date" type="date"'));
 assert.ok(html.includes('deletedreports'),'Deleted Reports preserved');
});

test('POS summary MRP/Final Bill no Transport/Vat; purchase summary restored',()=>{
 const saleStart=html.indexOf('var summary=sale?');
 const purStart=html.indexOf('aria-label="Purchase summary"',saleStart);
 const formRoute=html.indexOf('var formRoute=sale?',purStart);
 assert.ok(saleStart>0&&purStart>saleStart&&formRoute>purStart);
 const sale=html.slice(saleStart,purStart),pur=html.slice(purStart,formRoute);
 const saleOrder=['MRP Total :','Item Discount :','>Discount</span>','Previous Due :','Final Bill :','Payment Amount','Current Due :','Total Due :'];
 let at=-1;for(const label of saleOrder){const next=sale.indexOf(label,at+1);assert.ok(next>at,'POS order '+label);at=next}
 assert.ok(!sale.includes('>Transport</span>')&&!sale.includes('Vat :'),'POS no transport/vat rows');
 assert.ok(!html.slice(html.indexOf('var left=sale?'),saleStart).includes('id="inv-vat"'),'POS no vat field');
 const purOrder=['Line Total :','Discount :','>Transport</span>','Previous Due :','>Vat</span>','Total Bill :','Payment :','Current Due :','Total Due :'];
 at=-1;for(const label of purOrder){const next=pur.indexOf(label,at+1);assert.ok(next>at,'Purchase order '+label);at=next}
 assert.ok(pur.includes('id="inv-transport"')&&pur.includes('id="inv-vat"'));
 assert.ok(html.includes('var mrpTotal=DRAFT.items.reduce'));
 assert.ok(html.includes('var trans=_pur?Math.max(0'));
 assert.ok(html.includes('var vat=_pur?Math.max(0'));
 assert.ok(api.includes('transport_value: 0')&&api.includes('vat: 0'));
});

test('purchase invoice view: screenshot style, supplier totals, words, edit/print/POS',()=>{
 const vm=require('node:vm');
 for(const label of ['Purchase Invoice View','PURCHASE INVOICE','Supplier ID:','Supplier Name',
  'ID No.','Invoice No.','Purchase Date','SL No.','Return Quantity','Rate','Amount',
  'Supplier Total Bill','Supplier Total Payment','Supplier Total Due',
  'Subtotal','Vat','Transport','Discount','Total (In words) :',
  'function purchaseInvoiceHtml','if(pur)return purchaseInvoiceHtml(r)',
  ' POS Print</button>','App.invPrintPos(',
  'App.closeModal();App.invEdit(',
  'This Software Developed By AmarDokan360  01780-960370'])
  assert.ok(html.includes(label),label);
 const start=html.indexOf('function fmtDateLong');
 const end=html.indexOf('function invoiceHtml',start);
 assert.ok(start>0&&end>start);
 const sandbox={
  S:{business:{name:'Test Shop',address:'Dhaka',mobile:'01700000000',email:'a@b.com',invNote:''},
   suppliers:[{id:'1427',name:'MD Mim',address:'0',mobile:'01706689514',opening:0}],
   purchases:[{id:'45263',no:'116',supplier:'MD Mim',totalBill:1050,payment:0,due:1050},
              {id:'1',no:'1',supplier:'MD Mim',totalBill:1000,payment:400,due:600}],
   supplierPayments:[]},
  esc:s=>String(s==null?'':s),money:n=>(+n||0).toFixed(2),num:n=>String(+n||0),
  r2:n=>Math.round((+n||0)*100)/100,sum:(rows,k)=>rows.reduce((a,r)=>a+(+r[k]||0),0),
  supplierDue:()=>1650,shopById:()=>({name:'Test Shop',address:'Dhaka',mobile:'01700000000'}),
  logoHtml:()=>'LOGO'};
 vm.createContext(sandbox);
 vm.runInContext(html.slice(start,end),sandbox);
 assert.strictEqual(sandbox.amountInWords(1050),'One Thousand Fifty Taka Only');
 assert.strictEqual(sandbox.amountInWords(1320567),
  'Thirteen Lakh Twenty Thousand Five Hundred Sixty Seven Taka Only');
 const tot=sandbox.supplierTotals('MD Mim');
 assert.strictEqual(tot.bill,2050);assert.strictEqual(tot.payment,400);
 assert.strictEqual(tot.due,1650);assert.strictEqual(tot.bill-tot.payment,tot.due);
 const out=sandbox.purchaseInvoiceHtml({id:'45263',no:'116',challan:'02546',date:'2026-12-24',
  supplier:'MD Mim',shopId:'s1',items:[{name:'Demo P',qty:30,returnedQty:0,price:35}],
  lineTotal:1050,vat:0,transport:0,discount:0,totalBill:1050,payment:0,due:1050,note:''});
 for(const label of ['PURCHASE INVOICE','1427','MD Mim','45263','116','24 December 2026',
  'Demo P','Return Quantity','1,050.00'.replace(',',''),'One Thousand Fifty Taka Only',
  'Supplier Total Bill','2,050.00'.replace(',','')])
  assert.ok(out.includes(label),label);
 assert.ok(!out.includes('@page{size:auto'),'fluid print + A4 footer not blocked');
});
