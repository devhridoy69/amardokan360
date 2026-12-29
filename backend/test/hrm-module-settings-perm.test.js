'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'../..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const modules=read('backend/src/routes/modules.js');
const boot=read('backend/src/routes/bootstrap.js');
const app=read('backend/src/app.js');
const reports=read('backend/src/routes/reports.js');
const html=read('index.html'),api=read('frontend/public/api-client.js');

test('HRM holiday branch leak closed',()=>{
 assert.match(modules,/entityScope\(req,'h\.branch_id'\)/);
 assert.match(modules,/newEntityBranch\(req,req\.body\.branch_id,'Holiday'\)/);
 assert.match(modules,/Only Admin can delete an all-branch holiday/);
 assert.match(boot,/entityScope\(req,'branch_id'\)\.sql\} ORDER BY holiday_date/);
 assert.match(html,/hols=modArr\("holidays"\)\.filter/);});

test('leave days server-derived and capped',()=>{
 assert.match(modules,/days=Math\.round\(\(Date\.parse\(to\)-Date\.parse\(from\)\)\/86400000\)\+1/);
 assert.match(modules,/days>366/);
 assert.doesNotMatch(modules,/req\.body\.days!==undefined\?Number\(req\.body\.days\)/);});

test('payroll regenerate preserves adjustments, advance not double',()=>{
 assert.match(modules,/savedAdj=await q\(`SELECT i\.employee_id,a\.kind/);
 assert.match(modules,/myAdj=savedAdj\.filter/);
 assert.match(modules,/cycleDays=cycle==='Monthly'\?30:cycle==='Weekly'\?7:1/);
 assert.match(modules,/alreadyC\+=cents\(bd\.advance_installment/);
 assert.match(modules,/advC=Math\.max\(0,advC-alreadyC\)/);});

test('weekly/daily payroll unique collision migration',()=>{
 const mig=read('database/migrations/2026-12-25-hrm-payroll-cycle.sql');
 assert.match(mig,/MODIFY month_label VARCHAR\(40\)/);
 assert.match(mig,/uq_payroll_branch_cycle_period\s*\n \(branch_id,cycle,month_label\)/);});

test('employee form tab/focus preserve + payroll branch display',()=>{
 assert.match(html,/data-preserve-form="hrm:employee"/);
 assert.match(html,/payBranch=String\(u\.f\.branch\|\|operatingShopId\(\)\)/);
 assert.match(html,/String\(p\.shopId\)===payBranch/);
 assert.match(html,/App\.hrmFilter\(\\'salary\\',\\'branch\\',this\.value\)/);});

test('module DB error isolates, only connection loss is API DOWN',()=>{
 assert.match(app,/code:'MODULE_ERROR'/);
 assert.match(app,/Other modules keep working; press Retry/);
 assert.match(app,/ER_ACCESS_DENIED_ERROR/);});

test('settings concurrent overwrite blocked, no false saved toast',()=>{
 assert.match(reports,/base_updated_at/);
 assert.match(reports,/Settings were changed by another user/);
 assert.match(boot,/settings_versions:settingsVersions/);
 assert.match(api,/AD360_SETTINGS_VERSIONS/);
 assert.match(api,/Suppress the local "saved" toast until the server confirms/);
 assert.match(api,/held\.forEach/);});

test('permission checkbox/custom role mismatch',()=>{
 assert.match(html,/if\(!a\.disabled\)a\.checked=cb\.checked/);
 assert.match(html,/if\(cb\.disabled\)return; \/\* locked existing tick stays as shown \*\//);
 assert.match(html,/permissions\.adminpanel=\[\];permissions\.serverinfo=\[\]/);
 assert.match(html,/route==="adminpanel"\|\|route==="serverinfo"\)[\s\S]{0,80}!\(r&&\["Admin","Super Admin"\]\.includes\(r\.role\)\)/);
 // frontend/backend page catalogs match (except legacy openingclosing)
 const {PAGES}=require('../src/permissions');
 const fe=[...html.matchAll(/\["([a-z_]+)","[^"]+","[vcedpxgt]+"\]/g)].map(m=>m[1]);
 const be=Object.values(PAGES).flatMap(o=>Object.keys(o)).filter(p=>p!=='openingclosing');
 for(const p of be)assert.ok(fe.includes(p),'frontend missing '+p);});

test('index = app.html',()=>{
 assert.equal(html,read('frontend/public/app.html'));});

test('rate limit per authenticated user, static excluded',()=>{
 assert.match(app,/allowList:req=>!String\(req\.url\|\|''\)\.startsWith\('\/api\/'\)/);
 assert.match(app,/verifyToken\(h\.slice\(7\)\)/);
 assert.match(app,/return `u\$\{payload\.sub\}`/);});
