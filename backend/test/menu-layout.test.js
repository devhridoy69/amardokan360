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

test("menu layout: module rename + active/inactive",()=>{
 for(const s of ["menuRenameModule","menuToggleModule","MENU_INACTIVE",
  "MENU_PROTECTED","Module Inactive","Rename module",
  "This module cannot be switched off"])assert.ok(html.includes(s),s);
 // inactive hidden from nav build + route blocked in canAccessRoute
 assert.ok(html.includes("filter(function(it){return it[2]!==0})"));
 assert.ok(html.includes("MENU_INACTIVE[route])return false"));
 const rep=fs.readFileSync(path.join(ROOT,"backend/src/routes/reports.js"),"utf8");
 assert.ok(rep.includes("Invalid menu item status"));
 assert.ok(rep.includes("['home','menulayout','logout']"));
});

test("menu layout: admin delete module with password, protected, restore",()=>{
 const html2=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","..","index.html"),"utf8");
 const reports=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","src","routes","reports.js"),"utf8");
 for(const t of ["menuDeleteModule","menuRestoreModule","menuPasswordModal","Deleted Modules","MENU_DELETED"])
  assert.ok(html2.includes(t),t);
 assert.ok(reports.includes("Incorrect password — module was not deleted or restored"));
 assert.ok(reports.includes("This module cannot be deleted"));
 assert.ok(reports.includes("Only Admin can delete or restore a module"));
});
