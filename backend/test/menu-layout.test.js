"use strict";
const test=require("node:test"),assert=require("node:assert");
const fs=require("node:fs"),path=require("node:path");
const ROOT=path.join(__dirname,"..","..");
const html=fs.readFileSync(path.join(ROOT,"index.html"),"utf8");
const app=fs.readFileSync(path.join(ROOT,"frontend/public/app.html"),"utf8");
const api=fs.readFileSync(path.join(ROOT,"frontend/public/api-client.js"),"utf8");
test("menu layout: index=app, drag UI, save/reset wired",()=>{
 assert.equal(html,app);
 for(const s of ["renderMenuLayout","menuDragStart","menuDrop","menuAddCategory",
  "menuMoveTo","Save Layout","Reset to Default","applyMenuLayout",
  "Menu Category Layout"])assert.ok(html.includes(s),s);
 assert.ok(api.includes("/api/settings/menu_layout"));
 assert.ok(api.includes("applyMenuLayout(st.menu_layout"));
});
test("menu layout: backend permission + validation + all-user bootstrap",()=>{
 const perm=fs.readFileSync(path.join(ROOT,"backend/src/permissions.js"),"utf8");
 const rep=fs.readFileSync(path.join(ROOT,"backend/src/routes/reports.js"),"utf8");
 const boot=fs.readFileSync(path.join(ROOT,"backend/src/routes/bootstrap.js"),"utf8");
 assert.ok(perm.includes("menulayout:'ve'"));
 assert.ok(rep.includes("menu_layout:'menulayout'"));
 assert.ok(rep.includes("Invalid menu layout"));
 assert.ok(boot.includes("'menu_layout'"));
});
