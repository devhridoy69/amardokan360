'use strict';
const test=require('node:test');const assert=require('node:assert');
const {cents,taka}=require('../src/money');
const {preset,sanitizePerms,can}=require('../src/permissions');
test('money integer paisa',()=>{assert.equal(cents(10.005),1001);assert.equal(taka(643800),6438);});
test('manager preset has no admin panel/delete',()=>{
 const m=preset('manager');assert.equal(m.adminpanel,undefined);
 assert.ok(!Object.values(m).flat().includes('delete'));});
test('sanitize perms drops unknown + adminpanel for staff',()=>{
 assert.deepEqual(sanitizePerms({adminpanel:['view'],home:['view','hack'],nope:['view']},'staff'),
  {home:['view']});});
test('can: admin all, staff granular',()=>{
 assert.ok(can({role:'admin'},'users','delete'));
 assert.ok(can({role:'staff',permissions:{home:['view']}},'home','view'));
 assert.ok(!can({role:'staff',permissions:{home:['view']}},'users','view'));});
test('app inject: health, 404, 401, validation',async()=>{
 const {buildApp}=require('../src/app');
 const app=buildApp({logger:false});
 const h=await app.inject({method:'GET',url:'/health'});
 assert.equal(h.statusCode,200);assert.equal(h.json().database,'MariaDB');
 assert.equal((await app.inject({method:'GET',url:'/nope'})).statusCode,404);
 assert.equal((await app.inject({method:'GET',url:'/api/products'})).statusCode,401);
 const bad=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'x'}});
 assert.equal(bad.statusCode,400);
 const cors=await app.inject({method:'GET',url:'/health',headers:{origin:'https://evil.example'}});
 assert.notEqual(cors.headers['access-control-allow-origin'],'https://evil.example');
 await app.close();await require('../src/db').pool.end();});
