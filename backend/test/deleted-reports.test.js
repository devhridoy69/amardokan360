'use strict';
/* Deleted Reports unit test: Cause of Delete validation + permission page. */
process.env.JWT_SECRET=process.env.JWT_SECRET||'test-secret-at-least-32-characters-long';
const test=require('node:test');const assert=require('node:assert');
const {after}=require('node:test');
after(async()=>{await require('../src/db').pool.end();});
const {deleteCause}=require('../src/helpers');
const {ALL,can,sanitizePerms}=require('../src/permissions');

test('delete without cause is blocked',()=>{
 assert.throws(()=>deleteCause({body:{}}),/Cause of Delete is required/);
 assert.throws(()=>deleteCause({body:{cause:'   '}}),/Cause of Delete is required/);
 assert.throws(()=>deleteCause({}),/Cause of Delete is required/);});
test('delete cause is trimmed and kept',()=>{
 assert.equal(deleteCause({body:{cause:'  Wrong entry  '}}),'Wrong entry');});
test('deletedreports permission page exists (view/print)',()=>{
 assert.deepEqual(ALL.deletedreports,['view','print']);
 assert.equal(can({role:'admin'},'deletedreports','view'),true);
 assert.equal(can({role:'staff',permissions:{}},'deletedreports','view'),false);
 assert.equal(can({role:'staff',permissions:{deletedreports:['view']}},
  'deletedreports','view'),true);
 assert.deepEqual(sanitizePerms({deletedreports:['view','delete']},'staff'),
  {deletedreports:['view']});});
