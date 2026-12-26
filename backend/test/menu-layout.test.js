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

test("menu layout: admin delete module with password, protected, no restore",()=>{
 const html2=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","..","index.html"),"utf8");
 const reports=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","src","routes","reports.js"),"utf8");
 for(const t of ["menuDeleteModule","menuPasswordModal","Deleted Modules","MENU_DELETED","History only","cannot be restored"])
  assert.ok(html2.includes(t),t);
 assert.ok(reports.includes("Incorrect password — menu layout was not saved"));
 assert.ok(reports.includes("This module cannot be deleted"));
 assert.ok(reports.includes("Only Admin can delete a module"));
 assert.ok(reports.includes("Deleted modules cannot be restored"));
 assert.ok(!html2.includes("menuRestoreModule"),"no restore UI");
 assert.ok(!html2.includes("Restore brings the module back"));
 // reset preserves deleted history, never restores
 assert.ok(html2.includes("_def.deleted=((MENU_LAYOUT&&MENU_LAYOUT.deleted)||[]).slice()"));
 assert.ok(reports.includes("req.body.value={categories:[],deleted:curDeleted}"));
});

test("menu layout: every Save Layout asks password, wrong/no password no save",()=>{
 const api2=fs.readFileSync(path.join(ROOT,"frontend/public/api-client.js"),"utf8");
 const rep=fs.readFileSync(path.join(ROOT,"backend/src/routes/reports.js"),"utf8");
 // Save always opens password modal (untick/rename/drag/delete)
 assert.ok(html.includes('App.menuPasswordModal("Save Menu Layout"'));
 assert.ok(html.includes("Enter your password to save this menu layout for every user."));
 assert.ok(html.includes('App.menuPasswordModal("Reset Menu Layout"'));
 // no direct save without password from menuSave/reset
 assert.ok(!html.includes("AD360.saveMenuLayout(clean);"));
 assert.ok(!html.includes("AD360.saveMenuLayout(null);"));
 // backend requires + verifies password on every menu_layout write
 assert.ok(rep.includes("Password is required to save the menu layout"));
 assert.ok(rep.includes("Incorrect password — menu layout was not saved"));
 assert.ok((rep.match(/checkPassword\(pw,u\.password_hash\)/g)||[]).length>=2);
 // failed save keeps draft so untick is not lost; delete rolls back
 assert.ok(!api2.includes('MENU_DRAFT = null;\n      if (window.render) render(false);\n      if (window.toast) toast("Menu layout was not saved'));
 assert.ok(html.includes("menuSaveWithPassword(pw,before)"));
});

test("menu layout: category Direct Open module, unset returns submenu",()=>{
 for(const s of ["menuDirectOpen","Direct Open","Submenu (default)",
  "direct:direct||null","route:c.direct||null",
  "will show its submenu again"])assert.ok(html.includes(s),s);
 // sidebar + topnav direct click, permission fallback to submenu
 assert.ok(html.includes("if(m.route&&canAccessRoute(m.route))"));
 const rep=fs.readFileSync(path.join(ROOT,"backend/src/routes/reports.js"),"utf8");
 assert.ok(rep.includes("Invalid direct open module"));
 // save still password-gated (existing flow covers direct changes)
 assert.ok(html.includes('App.menuPasswordModal("Save Menu Layout"'));
});

test("menu layout: Direct Sidebar promote/icon/remove returns category",()=>{
 for(const s of ["menuPromoteDirect","menuRemoveDirect","menuDirectIcon",
  "menuDropDirect","Direct Sidebar","Make Direct Sidebar module",
  "Remove from Direct Sidebar (returns to category)","Sidebar icon",
  "directModules:directModules"])assert.ok(html.includes(s),s);
 const rep=fs.readFileSync(path.join(ROOT,"backend/src/routes/reports.js"),"utf8");
 assert.ok(rep.includes("Invalid direct sidebar module"));
});
