'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const perms=fs.readFileSync(path.join(root,'backend/src/permissions.js'),'utf8');
const boot=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const mods=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
test('Stock category: Stock Transfer branch-to-branch + Report, arrows removed',()=>{
 assert.equal(html,app);
 assert.match(html,/\{label:"Stock",icon:"box",items:\[\["Stock","stock"\],\["Stock Transfer","stocktransfer"\],\["Stock Transfer Report","stocktransferreport"\]/);
 assert.match(html,/stock:\[\["stock","Stock","vp"\],\["stocktransfer","Stock Transfer","vcepx"\],\["stocktransferreport","Stock Transfer Report","vp"\]/);
 assert.match(perms,/stock:\{stock:'vp',stocktransfer:'vcepx',stocktransferreport:'vp'/);
 // saved layout migration into Stock category
 assert.match(html,/Stock Transfer \+ Report always live under Stock category/);
 // sidebar: no chevron on category button or submenu items
 assert.doesNotMatch(html,/slabel">'\+esc\(m\.label\)\+'<\/span><span class="chev">/);
 assert.doesNotMatch(html,/App\.sidePick\('\+i\+'\)">'\+ic\("chev"\)/);
 // report A4 + POS print + totals
 assert.match(html,/function renderStockTransferReport\(\)/);
 assert.match(html,/reportPrint\(\\'stocktransferreport\\',\\'pdf\\'\)">Print PDF \(A4\)/);
 assert.match(html,/reportPrint\(\\'stocktransferreport\\',\\'pos\\'\)">POS Print \(80mm\)/);
 assert.match(html,/"From Branch","To Branch","Delivery Man","Vehicle Number","Product","Qty","Received Qty"/);
 // bootstrap/report permission gates
 assert.match(boot,/OPT\('stock_transfers',view\('stocktransfer'\)\|\|view\('stocktransferreport'\)/);
 assert.match(mods,/requireAnyPerm\(\[\['stocktransfer','view'\],\['stocktransferreport','view'\]\]\)/);
 // branch stock: dispatch minus source, receive plus destination
 assert.match(mods,/else await addBranchStock\(conn,t\.from_branch_id,it\.product_id,-Number\(it\.qty\)\)/);
 assert.match(mods,/else await addBranchStock\(conn,t\.to_branch_id,it\.product_id,qty\)/);
});
