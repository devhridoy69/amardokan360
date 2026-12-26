"use strict";
const test=require("node:test"),assert=require("node:assert");
const fs=require("node:fs"),path=require("node:path");
const ROOT=path.join(__dirname,"..","..");
const read=f=>fs.readFileSync(path.join(ROOT,f),"utf8");
const UNITS=["KG","Pcs","Grams","Packet","Bag","Box","ML","L"];
test("product units: migration seeds defaults idempotently",()=>{
 const mig=read("database/migrations/2026-12-26-product-units.sql");
 assert.ok(mig.includes("INSERT IGNORE INTO product_units"));
 for(const u of UNITS)assert.ok(mig.includes(`('${u}')`),u);
 assert.ok(!/DELETE|UPDATE|DROP/i.test(mig),"existing units preserved");
 const seed=read("database/seed.sql"),mig2=read("backend/src/migrate.js");
 for(const u of UNITS){assert.ok(seed.includes(`('${u}')`),u);assert.ok(mig2.includes(`('${u}')`),u);}
});
test("product units: frontend defaults + bootstrap for product/purchase/POS users",()=>{
 const html=read("index.html");assert.equal(html,read("frontend/public/app.html"));
 for(const u of UNITS)assert.ok(html.includes(`name:"${u}"`),u);
 assert.ok(html.includes('options:function(){return S.units}'));
 const boot=read("backend/src/routes/bootstrap.js");
 assert.ok(boot.includes("OPT('product_units',view('productunit')||canProducts||view('purchase')"));
});
test("product units: weight/volume decimal qty in schema + POS cart",()=>{
 const schema=read("database/schema.sql"),html=read("index.html");
 assert.ok((schema.match(/qty DECIMAL\(12,3\)/g)||[]).length>=3);
 assert.ok(/step="any"[^>]*esc\(i\.qty\)[^>]*App\.qtField/.test(html));
});
