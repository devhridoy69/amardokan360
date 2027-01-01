const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
function fn(name){const i=html.indexOf('function '+name);assert.ok(i>=0,name);let d=0;for(let j=html.indexOf('{',i);j<html.length;j++){if(html[j]==='{')d++;if(html[j]==='}'&&--d===0)return html.slice(i,j+1)}throw new Error(name)}
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;');
const api=new Function('esc',html.match(/var C128_PATTERNS=[\s\S]*?;\n/)[0]+fn('code128Values')+fn('barsHtml')+';return{code128Values,barsHtml}')(esc);
test('odd 13-digit barcode uses subset C pairs: far fewer modules, thicker bars',()=>{
 const v=api.code128Values('8940001275170');
 assert.deepEqual(v.slice(0,8),[105,89,40,0,12,75,17,100]);assert.equal(v[8],16); // last digit 0 in subset B
 const svg=api.barsHtml('8940001275170','100%');const total=+svg.match(/viewBox="0 0 (\d+) 100"/)[1];
 assert.ok(total<150,'total modules '+total+' (was ~198 in subset B)');
 assert.match(svg,/x="12"/); // 12-module quiet zone
});
test('even numeric + alphanumeric still encode',()=>{
 assert.deepEqual(api.code128Values('1213').slice(0,3),[105,12,13]);
 assert.equal(api.code128Values('ABC')[0],104);
});
test('barcode digit centered on screen and print, taller bar reserve',()=>{
 assert.match(html,/\.label\.sized \.lcode\{align-self:center;text-align:center/);
 assert.match(html,/\.plabel \.label \.lcode\{[^}]*align-self:center;text-align:center/);
 assert.match(html,/H\*0\.42/);
});

test('print auto-fits selected label paper size full width/height',()=>{
 assert.match(html,/@page\{size:'\+z\.w\+'mm '\+z\.h\+'mm;margin:0\}/);
 assert.match(html,/\.plabel\{width:'\+z\.w\+'mm;height:'\+\(z\.h-0\.2\)\+'mm/);
 assert.match(html,/\.plabel \.label\{[^}]*width:100%!important;height:100%!important/);
});
