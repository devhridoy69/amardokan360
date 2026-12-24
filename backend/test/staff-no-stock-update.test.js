'use strict';
// Staff default role must not update stock: no Stock Update and no
// Multi Shop Stock Update (both hit PUT /products/:id/stock).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const products=fs.readFileSync(path.join(root,'backend/src/routes/products.js'),'utf8');
const {preset,can}=require('../src/permissions');

test('staff preset has no stock update pages; manager/admin keep them',()=>{
 const st=preset('staff');
 assert.equal(st.stockupdate,undefined);
 assert.equal(st.multishopstock,undefined);
 assert.deepEqual(st.stock,['view'],'staff can still view stock');
 assert.ok(preset('manager').stockupdate.includes('create'));
 assert.ok(preset('all').multishopstock.includes('create'));
 // frontend staff preset matches backend
 const staffBlock=html.slice(html.indexOf('/* staff preset */'),
  html.indexOf('function modulesFromPerms'));
 assert.doesNotMatch(staffBlock,/stockupdate|multishopstock/);
 assert.equal(html,appHtml,'index.html = frontend/public/app.html');
});

test('backend blocks stock endpoint without an explicit grant',()=>{
 const staff={role:'staff',permissions:preset('staff')};
 for(const page of ['stockupdate','multishopstock'])
  for(const action of ['view','create','edit','delete','print'])
   assert.equal(can(staff,page,action),false,page+':'+action);
 // endpoint still requires one of the two grants (admin re-grant works)
 assert.match(products,/app\.put\('\/products\/:id\/stock',\{preHandler:requireAnyPerm\(\s*\[\['multishopstock','create'\],\['multishopstock','edit'\],\s*\['stockupdate','create'\],\['stockupdate','edit'\]\]\)\}/);
 const granted={role:'staff',permissions:{stockupdate:['view','create']}};
 assert.equal(can(granted,'stockupdate','create'),true,'admin re-grant works');
});

test('frontend: multishopstock grant no longer implies Stock Update',()=>{
 assert.doesNotMatch(html,/route==="stockupdate"\)\{var mp=/);
});

test('migration removes grants from existing staff users and roles',()=>{
 const mig=fs.readFileSync(path.join(root,
  'database/migrations/2026-12-24-staff-no-stock-update.sql'),'utf8');
 assert.match(mig,/DELETE up FROM user_permissions up[\s\S]*u\.role='staff'[\s\S]*up\.page IN \('stockupdate','multishopstock'\)/);
 assert.match(mig,/JSON_REMOVE\(permissions,'\$\.stockupdate','\$\.multishopstock'\)[\s\S]*base_role='staff'/);
});
