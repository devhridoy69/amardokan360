'use strict';
const test=require('node:test');const assert=require('node:assert');
const {cents,taka}=require('../src/money');
const {preset,sanitizePerms,can}=require('../src/permissions');
test('money integer paisa',()=>{assert.equal(cents(10.005),1001);assert.equal(taka(643800),6438);});
test('manager preset has no admin panel/delete',()=>{
 const m=preset('manager');assert.equal(m.adminpanel,undefined);
 assert.ok(!Object.values(m).flat().includes('delete'));});
test('new module pages: manager all-but-delete, staff shift+booking',()=>{
 const m=preset('manager');
 for(const pg of['warehouses','stocktransfer','rackmanagement','cashiershift',
  'employees','attendance','salary','advancebooking']){
  assert.ok(m[pg]?.includes('view'),pg);assert.ok(!m[pg].includes('delete'),pg);}
 const st=preset('staff');
 assert.deepEqual(st.cashiershift,['view','create']);
 assert.deepEqual(st.advancebooking,['view','create']);
 assert.equal(st.warehouses,undefined);});
test('sanitize perms drops unknown + adminpanel for staff',()=>{
 assert.deepEqual(sanitizePerms({adminpanel:['view'],home:['view','hack'],nope:['view']},'staff'),
  {home:['view']});});
test('sanitize perms: prototype pages dropped, no crash/pollution',()=>{
 const input=JSON.parse('{"__proto__":["view"],"constructor":["view"],'
  +'"toString":["view"],"hasOwnProperty":["view"],"serverinfo":["view"],'
  +'"adminpanel":["view"],"home":["view"]}');
 assert.deepEqual(sanitizePerms(input,'staff'),{home:['view']});
 assert.deepEqual(sanitizePerms(input,'manager'),{home:['view']});
 assert.equal({}.view,undefined);
 const {excessPerms}=require('../src/permissions');
 assert.deepEqual(excessPerms(JSON.parse('{"constructor":["view"]}'),{}),
  ['constructor:view']);
 assert.equal(can({role:'staff',permissions:{}},'constructor','view'),false);
 assert.equal(can({role:'staff',
  permissions:JSON.parse('{"__proto__":["view"]}')},'__proto__','view'),false);});
test('crossbranch: grantable action, staff preset lacks it',()=>{
 assert.deepEqual(sanitizePerms({stocktransfer:['view','create','crossbranch','hack']},'staff'),
  {stocktransfer:['view','create','crossbranch']});
 assert.ok(!preset('staff').stocktransfer);
 assert.ok(preset('manager').stocktransfer.includes('crossbranch'));
 assert.ok(can({role:'staff',permissions:{stocktransfer:['crossbranch']}},
  'stocktransfer','crossbranch'));});
test('customer due pay: create grantable, staff preset can pay',()=>{
 assert.deepEqual(sanitizePerms({customerdue:['view','create','print','delete']},'staff'),
  {customerdue:['view','create','print','delete']});
 assert.ok(preset('staff').customerdue.includes('create'));
 assert.ok(preset('staff').customerlist.includes('create'));
 assert.ok(can({role:'staff',permissions:{customerdue:['create']}},'customerdue','create'));});
test('can: admin explicit ticks only, staff granular',()=>{
 assert.ok(!can({role:'admin',permissions:{}},'users','delete'));
 assert.ok(can({role:'admin',permissions:{users:['delete']}},'users','delete'));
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
 // Body-less DELETE with JSON content-type (browser api()): must reach
 // auth (401), never 400 "Something went wrong" from the body parser.
 const del=await app.inject({method:'DELETE',url:'/api/drafts/1',
  headers:{'content-type':'application/json'}});
 assert.equal(del.statusCode,401);
 // Full delete audit: EVERY delete route, browser-style body-less
 // JSON content-type, must reach auth (401) — never parser 400.
 for(const url of['/api/customers/1','/api/suppliers/1','/api/products/1',
  '/api/product-groups/1','/api/product-units/1','/api/customer-groups/1',
  '/api/supplier-groups/Test','/api/income-heads/Test','/api/expense-heads/Test',
  '/api/expense-subheads/Test','/api/invoices/1','/api/invoices/1/permanent',
  '/api/purchases/1','/api/collections/1','/api/supplier-payments/1',
  '/api/expenses/1','/api/transfers/1','/api/accounts/1','/api/branches/1',
  '/api/users/1','/api/roles/1','/api/warehouses/1','/api/racks/1',
  '/api/product-racks','/api/employees/1','/api/salary-payments/1',
  '/api/custom-barcodes/1']){
  const d=await app.inject({method:'DELETE',url,
   headers:{'content-type':'application/json'}});
  assert.equal(d.statusCode,401,url+' -> '+d.statusCode+' '+d.body);}
 const badJson=await app.inject({method:'POST',url:'/api/auth/login',
  headers:{'content-type':'application/json'},payload:'{bad'});
 assert.equal(badJson.statusCode,400);
 assert.match(badJson.json().error.message,/Invalid request body/);
 const cors=await app.inject({method:'GET',url:'/health',headers:{origin:'https://evil.example'}});
 assert.notEqual(cors.headers['access-control-allow-origin'],'https://evil.example');
 await app.close();await require('../src/db').pool.end();});

// ---- Critical-fix regressions (2026-12-21) ----
const {execFileSync}=require('node:child_process');
const configLoads=env=>{try{execFileSync(process.execPath,
 ['-e',"require('./src/config')"],{cwd:require('path').join(__dirname,'..'),
  env:{PATH:process.env.PATH,...env},stdio:'pipe'});return true;}catch{return false;}};
test('JWT secret fail-closed in every environment',()=>{
 assert.equal(configLoads({}),false); // NODE_ENV unset, no secret
 assert.equal(configLoads({NODE_ENV:'development'}),false);
 assert.equal(configLoads({NODE_ENV:'production',DB_PASSWORD:'x'}),false);
 assert.equal(configLoads({JWT_SECRET:'short'}),false); // weak anywhere
 assert.equal(configLoads({JWT_SECRET:'dev-only-local-secret-do-not-use-in-production'}),false);
 assert.equal(configLoads({NODE_ENV:'test'}),true); // explicit test: ephemeral
 assert.equal(configLoads({JWT_SECRET:'a'.repeat(48)}),true);});
test('ledger: non-zero movement without account fails, zero is a no-op',async()=>{
 const {ledger}=require('../src/helpers');
 await assert.rejects(()=>ledger(null,{accountId:null,branchId:1,type:'sale',
  amount:100,refType:'invoice',refId:1}),/No active cash account/);
 await ledger(null,{accountId:null,branchId:1,type:'sale',amount:0,
  refType:'invoice',refId:1});});
test('password policy: any non-empty password up to 128 chars',()=>{
 const {passwordError}=require('../src/auth');
 for(const pw of ['a','abc','123456','password','admin','OWNER','x'.repeat(128)])
  assert.equal(passwordError(pw,'owner'),null,pw);
 assert.match(passwordError('','owner'),/required/);
 assert.match(passwordError('x'.repeat(129),'owner'),/too long/);});
test('login rate limit: 100/5min per IP, account lockout kept',()=>{
 const fs=require('node:fs');const path=require('node:path');
 const src=fs.readFileSync(path.join(__dirname,'../src/routes/auth.js'),'utf8');
 // Many POS terminals share one shop IP: 100 logins per 5 minutes.
 assert.ok(src.includes("rateLimit:{max:100,timeWindow:'5 minutes'}"));
 // Per-account lockout security is unchanged.
 assert.ok(src.includes('cfg.loginMaxFails'));
 assert.ok(src.includes('locked_until'));});
test('seed users: SEED_DEMO=0 never creates demo users',async()=>{
 const {seedUsersIfEmpty}=require('../src/migrate');
 const log={info(){},warn(){},error(){}};
 const fakeConn=()=>{const inserts=[];
  return{inserts,
   query:async()=>[ [{n:0}] ],
   execute:async(sql,params)=>{inserts.push([sql,params]);return[{insertId:inserts.length}];}};};
 const saved={...process.env};
 try{
  // No ADMIN_PASSWORD: nobody created.
  delete process.env.ADMIN_PASSWORD;process.env.SEED_DEMO='0';
  let conn=fakeConn();await seedUsersIfEmpty(conn,log);
  assert.equal(conn.inserts.length,0);
  // Any non-empty ADMIN_PASSWORD works, even a single character.
  process.env.ADMIN_USERNAME='owner';process.env.ADMIN_PASSWORD='a';
  conn=fakeConn();await seedUsersIfEmpty(conn,log);
  const userInserts=conn.inserts.filter(([sql])=>sql.includes('INSERT INTO users'));
  assert.equal(userInserts.length,1);
  assert.equal(userInserts[0][1][0],'owner');
  assert.equal(userInserts[0][1][3],'superadmin');
  // Explicit SEED_DEMO=1 still seeds the three demo users.
  process.env.SEED_DEMO='1';delete process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_USERNAME;
  conn=fakeConn();await seedUsersIfEmpty(conn,log);
  assert.equal(conn.inserts.filter(([sql])=>sql.includes('INSERT INTO users')).length,3);
 }finally{process.env={...saved};}});
test('api-client: no ?api=/localStorage API override',()=>{
 const fs=require('node:fs');const path=require('node:path');
 const src=fs.readFileSync(path.join(__dirname,
  '../../frontend/public/api-client.js'),'utf8');
 assert.ok(!src.includes('qs.get("api")'));
 assert.ok(!src.includes('localStorage.getItem("ad360-api-base")'));
 assert.ok(!src.includes('setApiBase'));
 assert.ok(src.includes('localStorage.removeItem("ad360-api-base")'));});
test('security headers + CORS deny + static traversal boundary',async()=>{
 const {buildApp}=require('../src/app');
 const app=buildApp({logger:false});
 const h=await app.inject({method:'GET',url:'/health'});
 assert.match(h.headers['content-security-policy']||'',/frame-ancestors 'self'/);
 assert.match(h.headers['content-security-policy']||'',/object-src 'none'/);
 assert.equal(h.headers['x-content-type-options'],'nosniff');
 const cors=await app.inject({method:'GET',url:'/health',
  headers:{origin:'https://evil.example'}});
 assert.equal(cors.statusCode,200); // clean deny, not 500
 assert.notEqual(cors.headers['access-control-allow-origin'],'https://evil.example');
 for(const url of['/../backend/src/config.js','/%2e%2e/backend/src/config.js',
  '/..%2fbackend%2fsrc%2fconfig.js']){
  const r=await app.inject({method:'GET',url});
  assert.ok(!r.body.includes('jwtSecret'),url+' leaked config');}
 await app.close();await require('../src/db').pool.end();});
test('login enumeration: dummy bcrypt timing + no locked response',async()=>{
 const {checkPassword,hashPassword}=require('../src/auth');
 const hash=await hashPassword('CorrectPass123');
 assert.equal(await checkPassword('CorrectPass123',hash),true);
 assert.equal(await checkPassword('WrongPass123',hash),false);
 // Unknown user: dummy compare must do real bcrypt work, not return
 // instantly (that timing gap would reveal the User ID does not exist).
 const t0=Date.now();
 assert.equal(await checkPassword('WrongPass123',null),false);
 assert.ok(Date.now()-t0>=50,'dummy compare too fast: '+(Date.now()-t0)+'ms');
 // Locked account: route must not have a distinct locked response.
 const fs=require('node:fs');const path=require('node:path');
 const src=fs.readFileSync(path.join(__dirname,'../src/routes/auth.js'),'utf8');
 assert.ok(!src.includes('Too many failed attempts'));
 assert.ok(!src.includes("'LOCKED'"));
 assert.ok(src.includes("message:'Invalid User ID or password'"));});
test('seed-users script refuses production / non-demo env',()=>{
 const {execFileSync}=require('node:child_process');
 const run=env=>{try{execFileSync(process.execPath,
   ['scripts/seed-users.js'],{cwd:require('path').join(__dirname,'..'),
   env:{PATH:process.env.PATH,...env},stdio:'pipe'});return 0;}
  catch(e){return e.status;}};
 assert.notEqual(run({NODE_ENV:'production',SEED_DEMO:'1'}),0);
 assert.notEqual(run({NODE_ENV:'development'}),0);});
