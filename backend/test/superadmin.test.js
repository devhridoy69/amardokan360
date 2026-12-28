'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('fs');const path=require('path');
const {can,sanitizePerms}=require('../src/permissions');
test('superadmin has full access like admin',()=>{
 assert.equal(can({role:'superadmin',permissions:{}},'adminpanel','view'),true);
 assert.equal(can({role:'superadmin',permissions:{}},'serverinfo','view'),true);
 assert.ok(sanitizePerms({adminpanel:['view']},'superadmin').adminpanel);
 assert.equal(sanitizePerms({adminpanel:['view']},'manager').adminpanel,undefined);});
test('migration makes admin id superadmin',()=>{
 const sql=fs.readFileSync(path.join(__dirname,'../../database/migrations/2026-12-25-superadmin.sql'),'utf8');
 assert.match(sql,/UPDATE users SET role='superadmin' WHERE username='admin'/);});
test('add user role search shows custom role names, not generic Custom',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
 assert.match(html,/x\.slug!=="custom"/);
 assert.match(html,/id="uf-role-search"/);
 assert.match(html,/App\.roleSearch/);});
