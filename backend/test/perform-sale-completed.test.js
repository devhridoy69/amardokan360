'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
test('Perform Sale button + Completed status label, internal values preserved',()=>{
 assert.strictEqual(html,appHtml);
 assert.ok(html.includes('(sale?"Perform Sale":"Purchase")'));
 assert.ok(html.includes('(sale?"Perform Sale + POS Print":"A4 Print")'));
 assert.ok(!html.includes('Confirm Sale'));
 assert.ok(!html.includes('"Save Sale"'));
 // display mapping only: confirmed/completed shown as Completed
 assert.ok(html.includes('if(v==="confirmed"||v==="completed"||v==="converted")return "Completed"'));
 assert.ok(html.includes('esc(statusLabel(s))'));
 // internal status value unchanged
 assert.ok(html.includes('status==="completed"'));
 assert.ok(html.includes('>Perform Sale</button>'));
 assert.ok(html.includes('button.printbtn{background:#000!important;color:#fff!important'));
 assert.ok(html.includes('button.printbtn:hover{background:#fff!important;color:#000!important'));
});
