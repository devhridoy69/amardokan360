const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
test('rail module click explicitly navigates and renders',()=>{
 assert.ok(html.includes("return App.sidePick('+i+','+jsArg(it[1])+')"));
 assert.ok(html.includes('sidePick:function(i,r)'));
 assert.ok(html.includes('if(currentRoute()!==r)location.hash="#/"+r;render(true)}return false'));
 assert.ok(html.includes('App.railHideAfterPick()'));
});
test('direct module and hashchange render sync',()=>{
 assert.ok(html.includes('sideGo:function(r,fromSide)'));
 assert.ok(html.includes('window.addEventListener("hashchange",function(){try{stopScanner()}catch(e){}render(true)})'));
});
