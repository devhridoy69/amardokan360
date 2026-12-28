'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const mods=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
test('Warehouse module disabled/deleted: Stock Transfer branch only, API rejects warehouse',()=>{
 assert.equal(html,app);
 // frontend: MENU_INACTIVE carries unticked + deleted routes
 assert.match(html,/function warehouseModuleOn\(\)\{return !MENU_INACTIVE\.warehouses\}/);
 assert.match(html,/var whs=!warehouseModuleOn\(\)\?"":modArr\("warehouses"\)/);
 assert.match(html,/\(whs\?'<optgroup label="Warehouse">'\+whs\+'<\/optgroup>':""\)/);
 // stale w: selection cannot sneak a warehouse back in
 assert.match(html,/if\(v\.indexOf\("w:"\)===0&&!warehouseModuleOn\(\)\)/);
 assert.match(html,/Warehouse module is disabled — transfer branch to branch/);
 // backend: layout deleted/inactive/unticked all disable, direct sidebar keeps it on
 assert.match(mods,/async function warehouseModuleEnabled\(\)/);
 assert.match(mods,/layout\.deleted\.map\(String\)\.includes\('warehouses'\)/);
 assert.match(mods,/for\(const k of\['inactive','disabled','hidden'\]\)/);
 assert.match(mods,/String\(dm\.route\)==='warehouses'/);
 assert.match(mods,/if\(flag===0\|\|flag===false\|\|flag==='0'\)return false/);
 // create transfer + direct-send both guarded; branch-only create untouched
 assert.match(mods,/if\(fromWhId\|\|toWhId\)await assertWarehouseModuleEnabled\(\);/);
 assert.match(mods,/const wid=reqId\(req\.params\.id,'Warehouse'\);\n   await assertWarehouseModuleEnabled\(\);/);
 assert.match(mods,/Warehouse module is disabled — warehouse transfer is not available/);
});
