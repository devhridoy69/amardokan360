'use strict';
// Salesman counter workflow: UI markers, staff preset, migration shape.
// Behaviour (opening/closing math, scope, handover) is covered against
// real MariaDB in test/integration.js (counter scenario).
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const index=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const {preset}=require('../src/permissions');
test('salesman counter UI: opening giver, day close handover, print',()=>{
 assert.equal(index,app,'index.html = frontend/public/app.html');
 for(const m of ['Counter Opening (Salesman)','Cash in Hand',
  'Received From (Owner / Manager)','Submit Counter Opening',
  'Salesman Day Closing','Submit To (Owner / Manager)',
  'Accept Handover','Handover: ','Print POS','Print A4',
  'Day Closing Slip','Opening Received From',
  'Expected Closing = Counter Opening + Sales + Collection'])
  assert.ok(index.includes(m),'marker: '+m);
});
test('staff preset can run counter opening/closing (no delete)',()=>{
 const p=preset('staff');
 for(const page of ['openingbalance','closingbalance']){
  assert.ok(p[page].includes('view')&&p[page].includes('create')
   &&p[page].includes('edit')&&p[page].includes('print'),page);
  assert.ok(!p[page].includes('delete'),page+' no delete');}
});
test('migration: salesman/shift/giver/handover columns, idempotent',()=>{
 const mig=fs.readFileSync(path.join(root,
  'database/migrations/2026-12-23-salesman-counter.sql'),'utf8');
 for(const m of ['salesman_user_id','shift_name','received_from',
  'submitted_to','handover_status','uq_counter_opening',
  'ADD COLUMN IF NOT EXISTS'])
  assert.ok(mig.includes(m),'migration: '+m);
});
