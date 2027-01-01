const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
test('no unguarded calcBtn listener blocks shortcut registration',()=>{
 assert.ok(!html.includes('document.getElementById("calcBtn").addEventListener'));
 assert.ok(!html.includes('id="calc"'));
 for(const k of ['F2','F4','F7','F8','F9'])assert.ok(html.includes('"'+k+'"')||html.includes("'"+k+"'"),k);
});
test('POS hint exact and no due collection date field',()=>{
 assert.ok(html.includes('F2 search · F7 hold draft · F4 resume draft · F8 last invoice reprint · F9 perform sale + print · Fast Sale By GolangAPI'));
 assert.ok(!html.includes('Customer Due Collection Date'));
 assert.ok(!html.includes('id="inv-duedate"'));
});
