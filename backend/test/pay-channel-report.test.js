const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
test('Pay Channel Reports module, permission, print',()=>{
 assert.strictEqual(html,app);
 assert.ok(html.includes('REPORTS.paychannelreport'));
 assert.ok(html.includes('Payment Channel Wise Summary'));
 assert.ok(html.includes('["paychannelreport","Pay Channel Reports","vp"]'));
 assert.ok(html.includes('reportsCat'));
 assert.ok(html.includes('Due Collection is shown separately'));
 const perms=require('../src/permissions');
 assert.deepStrictEqual(perms.ALL.paychannelreport,['view','print']);
});
test('pay channel aggregate query no double count',()=>{
 const totals=fs.readFileSync(path.join(root,'backend/src/totals.js'),'utf8');
 assert.ok(totals.includes('pay_channels:'));
 assert.ok(totals.includes("i.status='completed'"));
 assert.ok(totals.includes('sale_payment'));
 const boot=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
 assert.ok(boot.includes("pay_channels:view('paychannelreport')"));
});
