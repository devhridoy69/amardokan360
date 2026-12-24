'use strict';
// Phantom Opening Balance entry: a legacy account-opening anchor row
// (applied=1 / carried from closing, salesman/shift blank, amount 0)
// showed in Opening Entries and blocked the salesman at POS with
// "Counter opening already submitted". Counter opening is only a
// salesman cash-in-hand row; legacy anchors stay boss account data.
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const index=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const modules=fs.readFileSync(
 path.join(root,'backend/src/routes/modules.js'),'utf8');
const bootstrap=fs.readFileSync(
 path.join(root,'backend/src/routes/bootstrap.js'),'utf8');

test('frontend: POS chip + forms only treat true counter rows as opening',()=>{
 assert.equal(index,app,'index.html = frontend/public/app.html');
 assert.match(index,/function isCounterOpeningRow\(r\)/);
 assert.match(index,/!!r\.salesmanId&&!!r\.shiftName&&!r\.sourceClosingId/);
 assert.match(index,/r\.applied===false/);
 // POS own rows go through the predicate (legacy anchor never blocks)
 assert.match(index,/if\(!isCounterOpeningRow\(r\)\)return false/);
 // Opening Entries: invalid/phantom rows filtered, legacy labelled
 assert.match(index,/\.filter\(function\(r\)\{return r\.id&&r\.date&&r\.type\}\)/);
 assert.match(index,/"Account Opening"/);
 // edit forms never convert legacy <-> counter
 assert.match(index,/var ed=isCounterOpeningRow\(picked\)\?\{\}:picked/);
 assert.match(index,/var ced=isCounterOpeningRow\(picked\)\?picked:\{\}/);
 assert.match(index,/var id=picked&&!isCounterOpeningRow\(picked\)\?picked\.id:""/);
 assert.match(index,/var id=isCounterOpeningRow\(picked\)\?picked\.id:""/);
});

test('backend: dup/lookup/scope use counter predicate, legacy normalized',()=>{
 assert.match(modules,/const isCounterOpening=row=>/);
 assert.match(modules,/const counterOpeningSql=alias=>/);
 assert.match(modules,/source_closing_id IS NULL AND \$\{alias\}\.applied=0/);
 // staff list scope: own counter rows only, no created_by legacy leak
 assert.match(modules,/const ownOpeningScope=req=>/);
 assert.match(modules,/o\.salesman_user_id=\? AND \$\{counterOpeningSql\('o'\)\}/);
 assert.doesNotMatch(modules,
  /ownScope\(req,'o\.salesman_user_id','o\.created_by'\)/);
 // duplicate check + closing lookup only count counter rows
 assert.ok((modules.match(/counterOpeningSql\('o'\)/g)||[]).length>=3,
  'dup check, edit dup check, counter lookup');
 // legacy collision normalized before insert (unique key cannot block)
 assert.match(modules,/SET salesman_user_id=NULL,shift_name=NULL/);
 assert.match(modules,/applied=1 OR source_closing_id IS NOT NULL/);
 // editing never converts row kind
 assert.match(modules,/const counter=cur\.id\?isCounterOpening\(cur\)/);
 // salesman name falls back to username (never blank for manager)
 assert.match(modules,/COALESCE\(su\.full_name,su\.username\) salesman_name/);
});

test('bootstrap: staff/POS user gets only own counter rows',()=>{
 assert.match(bootstrap,/o\.salesman_user_id=\? AND o\.shift_name IS NOT NULL/);
 assert.match(bootstrap,/o\.source_closing_id IS NULL AND o\.applied=0/);
 assert.match(bootstrap,/COALESCE\(su\.full_name,su\.username\) salesman_name/);
});

test('migration clears salesman/shift from legacy anchor rows only',()=>{
 const mig=fs.readFileSync(path.join(root,
  'database/migrations/2026-12-24-opening-counter-legacy-fix.sql'),'utf8');
 assert.match(mig,/SET salesman_user_id=NULL, shift_name=NULL/);
 assert.match(mig,/applied=1 OR source_closing_id IS NOT NULL/);
 assert.match(mig,/balance_type<>'cash'/);
});
