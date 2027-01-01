const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..','..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const html=read('index.html'),app=read('frontend/public/app.html');

test('POS invoice totals center has scannable invoice barcode',()=>{
  assert.match(html,/var invCode=String\(r\.no\|\|r\.id\|\|""\)\.trim\(\)/);
  assert.match(html,/rcpt-inv-barcode/);
  assert.match(html,/barsHtml\(invCode,bcHeight\)/);
  assert.match(html,/transform:translate\(-50%,-50%\)/);
});

test('POS invoice credit default is small right Inventory360',()=>{
  assert.match(html,/credit:"Powered by Inventory360\\n01780-960370\\n01811-752662"/);
  assert.match(html,/credit:\{align:"right",size:64\}/);
});

test('Settings Invoice Edit has On Off toggles for every option',()=>{
  assert.match(html,/\["invoiceedit","Invoice Edit","vep"\]/);
  assert.match(html,/invoiceedit:renderInvoiceEdit/);
  for(const p of ['"options.show."+x[0]','"options.columns."+x[0]','"options.totals."+x[0]','options.show.logo','options.show.shop','options.show.phone',
   'options.show.branch','options.show.address','options.show.meta',
   'options.show.points','options.show.barcode','options.show.footer',
   'options.show.credit','options.columns.name','options.columns.rate',
   'options.columns.pcs','options.columns.total','options.columns.discount',
   'options.columns.totalDiscount','options.columns.totalPrice',
   'options.totals.subtotal','options.totals.discount','options.totals.vat',
   'options.totals.transport','options.totals.previousDue',
   'options.totals.totalBill','options.totals.payment','options.totals.due',
   'options.totals.receive','options.totals.change','options.barcode.label',
   'options.font.bold'])assert.ok(html.includes(p)||html.includes('"'+p.split('.').pop()+'"'),p);
  assert.match(html,/block\."\+b\.id\+"\.show/);
  assert.match(html,/Live Preview/);
  assert.match(html,/invoiceEditPreview/);
  assert.match(html,/Save Invoice Design/);
});

test('Invoice design saves DB and loads bootstrap',()=>{
  assert.match(read('frontend/public/api-client.js'),/settings\/invoice_template/);
  assert.match(read('frontend/public/api-client.js'),/S\.invoiceTemplate = st\.invoice_template/);
  assert.match(read('backend/src/routes/reports.js'),/invoice_template:'invoiceedit'/);
  assert.match(read('backend/src/routes/bootstrap.js'),/'invoice_template'\]/);
  assert.match(read('backend/src/permissions.js'),/invoiceedit:'vep'/);
  assert.ok(fs.existsSync(path.join(root,'database/migrations/2027-01-02-invoice-edit.sql')));
});

test('Opening helper text removed and frontend copies identical',()=>{
  assert.ok(!html.includes('Who did you pay, how much'));
  assert.ok(!html.includes('Example: Rahim'));
  assert.equal(html,app);
});
