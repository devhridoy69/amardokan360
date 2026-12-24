'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');

test('shop logo larger in sidebar/topbar, contain only, responsive',()=>{
 assert.equal(html,appHtml,'index.html and app.html identical');
 // no distortion/clipping: contain + centered, auto aspect, never cover on logo img
 assert.match(html,/\.brand-logo-img\{display:block;object-fit:contain;object-position:center;max-width:100%;width:auto;height:auto/);
 assert.doesNotMatch(html,/\.brand-logo-img\{[^}]*object-fit:cover/);
 assert.doesNotMatch(html,/\.logo-(?:side|compact|mark) \.brand-logo-img\{[^}]*object-fit:cover/);
 // sidebar: 68x200 -> 104 x min(232,100%); topbar: 36x160 -> 48 x min(220,30vw)
 assert.match(html,/\.logo-side \.brand-logo-img\{max-height:104px;max-width:min\(232px,100%\)\}/);
 assert.match(html,/\.logo-compact \.brand-logo-img\{max-height:48px;max-width:min\(220px,30vw\)\}/);
 // uploaded-logo-only padding trim; default text logo sizes untouched
 assert.match(html,/\.side-logo:has\(\.brand-logo-img\)\{padding:10px 12px\}/);
 assert.match(html,/\.brandpill:has\(\.brand-logo-img\)\{padding-top:3px;padding-bottom:3px\}/);
 assert.match(html,/\.logo-side\{font-size:31px\}/);
 assert.match(html,/\.logo-compact\{flex-direction:row;align-items:center;gap:7px;font-size:25px/);
 // collapsed rail mark 52 -> 62 inside 78px rail, img contained with inset
 assert.match(html,/@media screen and \(min-width:861px\) and \(max-width:1280px\)\{\s*html body aside#sidebar\.side:not\(\.open\) \.logo-mark\{width:62px!important;height:62px!important/);
 assert.match(html,/\.logo-mark \.brand-logo-img\{width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;object-position:center;padding:3px;box-sizing:border-box/);
 // zoom/small-laptop + mobile caps shrink fluidly, never overflow pill/card
 assert.match(html,/@media screen and \(max-width:1100px\)\{\s*\.logo-compact \.brand-logo-img\{max-height:46px;max-width:min\(180px,26vw\)\}/);
 assert.match(html,/@media screen and \(max-width:860px\)\{\s*\.logo-compact \.brand-logo-img\{max-height:44px;max-width:min\(176px,50vw\)\}\s*\.logo-side \.brand-logo-img\{max-height:96px;max-width:min\(232px,100%\)\}/);
 assert.match(html,/@media screen and \(max-width:480px\)\{\s*\.logo-compact \.brand-logo-img\{max-height:40px;max-width:min\(148px,44vw\)\}/);
 assert.match(html,/@media screen and \(max-width:360px\)\{\s*\.logo-compact \.brand-logo-img\{max-width:min\(128px,42vw\)\}/);
 // logo still rendered in sidebar + topbar + collapsed mark from custom upload
 assert.match(html,/logoHtml\("logo-side"\)\+logoMarkHtml\(\)/);
 assert.match(html,/h\.innerHTML=logoHtml\("logo-compact"\)/);
});
