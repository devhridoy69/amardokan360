'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const mods=fs.readFileSync(path.join(root,'backend/src/routes/modules.js'),'utf8');
const boot=fs.readFileSync(path.join(root,'backend/src/routes/bootstrap.js'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const schema=fs.readFileSync(path.join(root,'database/schema.sql'),'utf8');
const mig=fs.readFileSync(path.join(root,'database/migrations/2026-12-28-delivery-men.sql'),'utf8');
test('Stock Transfer two-column form + Delivery Man DB master',()=>{
 assert.equal(html,app);
 // two aligned sides, responsive collapse, no long one-column form
 assert.match(html,/\.st-form\{display:grid;grid-template-columns:1fr 1fr/);
 assert.match(html,/@media\(max-width:820px\)\{\.st-form\{grid-template-columns:1fr\}\}/);
 assert.match(html,/'<div class="st-form">'\+/);
 assert.match(html,/modField\("Delivery Man",stDeliveryFieldHtml\(\)\)/);
 // plus button beside field, search/select typeahead, selected persists
 assert.match(html,/title="Add delivery man"[^>]*onclick="App\.stDeliveryAdd\(\)">\+<\/button>/);
 assert.match(html,/placeholder="Search delivery man"/);
 assert.match(html,/App\.stDeliverySearch=function/);
 assert.match(html,/App\.stDeliveryPick=function/);
 assert.match(html,/localStorage\.setItem\("ad360-st-delivery-man"/);
 assert.match(html,/Selected: /);
 // add modal saves to DB API, then auto-selects
 assert.match(html,/openModal\("Add Delivery Man"/);
 assert.match(html,/modApi\("\/api\/delivery-men",body\)/);
 // transfer create sends id, keeps selection after create
 assert.match(html,/delivery_man_id:dman\?\+dman\.id:null/);
 assert.doesNotMatch(html,/stSetDeliveryMan\(null\);[^}]*Stock transfer created/);
 // DB: master table + FK column + migration backfill
 assert.match(schema,/CREATE TABLE IF NOT EXISTS delivery_men\(/);
 assert.match(schema,/delivery_man_id BIGINT UNSIGNED NULL/);
 assert.match(schema,/fk_st_delivery_man FOREIGN KEY\(delivery_man_id\) REFERENCES delivery_men\(id\)/);
 assert.match(mig,/CREATE TABLE IF NOT EXISTS delivery_men\(/);
 assert.match(mig,/ADD COLUMN IF NOT EXISTS delivery_man_id/);
 assert.match(mig,/INSERT INTO delivery_men\(name,vehicle_no\)/);
 // API routes + validation + snapshot name on transfer
 assert.match(mods,/app\.get\('\/delivery-men'/);
 assert.match(mods,/app\.post\('\/delivery-men',\{preHandler:requirePerm\('stocktransfer','create'\)\}/);
 assert.match(mods,/async function resolveDeliveryMan/);
 assert.match(mods,/Delivery man not found/);
 assert.match(mods,/reference_no,delivery_man_id,driver_name,vehicle_id,\s*vehicle_no/);
 // bootstrap + api-client mapping
 assert.match(boot,/OPT\('delivery_men',view\('stocktransfer'\)\|\|view\('stocktransferreport'\)/);
 assert.match(boot,/delivery_men:deliveryMen/);
 assert.match(boot,/LEFT JOIN delivery_men dm ON dm\.id=t\.delivery_man_id/);
 assert.match(api,/if \(b\.delivery_men\) S\.deliveryMen/);
 assert.match(api,/deliveryMan: t\.delivery_man_name \|\| t\.driver_name/);
 // report/history/print include delivery man
 assert.match(html,/"To Branch","Delivery Man","Vehicle Number","Product"/);
 assert.match(html,/Delivery Man: "\+esc\(t\.deliveryMan\|\|t\.driver\)/);
 assert.match(html,/\["Delivery Man",\(t\.deliveryMan\|\|t\.driver/);
 // branch stock movement unchanged: dispatch minus, receive plus
 assert.match(mods,/else await addBranchStock\(conn,t\.from_branch_id,it\.product_id,-Number\(it\.qty\)\)/);
 assert.match(mods,/else await addBranchStock\(conn,t\.to_branch_id,it\.product_id,qty\)/);
});
test('Vehicle Number same pattern: + add, search/select, DB, report/print',()=>{
 assert.match(html,/modField\("Vehicle Number",stVehicleFieldHtml\(\)\)/);
 assert.match(html,/title="Add vehicle"[^>]*onclick="App\.stVehicleAdd\(\)">\+<\/button>/);
 assert.match(html,/placeholder="Search vehicle number"/);
 assert.match(html,/App\.stVehicleSearch=function/);
 assert.match(html,/App\.stVehiclePick=function/);
 assert.match(html,/localStorage\.setItem\("ad360-st-vehicle"/);
 assert.match(html,/openModal\("Add Vehicle"/);
 assert.match(html,/modApi\("\/api\/vehicles",body\)/);
 assert.match(html,/vehicle_id:veh\?\+veh\.id:null/);
 assert.match(schema,/CREATE TABLE IF NOT EXISTS vehicles\(/);
 assert.match(schema,/fk_st_vehicle FOREIGN KEY\(vehicle_id\) REFERENCES vehicles\(id\)/);
 assert.match(mig,/CREATE TABLE IF NOT EXISTS vehicles\(/);
 assert.match(mig,/ADD COLUMN IF NOT EXISTS vehicle_id/);
 assert.match(mods,/app\.get\('\/vehicles'/);
 assert.match(mods,/app\.post\('\/vehicles',\{preHandler:requirePerm\('stocktransfer','create'\)\}/);
 assert.match(mods,/async function resolveVehicle/);
 assert.match(mods,/Vehicle not found/);
 assert.match(boot,/OPT\('vehicles',view\('stocktransfer'\)\|\|view\('stocktransferreport'\)/);
 assert.match(api,/if \(b\.vehicles\) S\.vehicles/);
 assert.match(html,/"Delivery Man","Vehicle Number","Product"/);
 assert.match(html,/\["Vehicle Number",t\.vehicle/);
});
