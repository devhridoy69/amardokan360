'use strict';
// Auto-migration: on startup, before listen.
// Fresh DB  -> schema.sql + (demo allowed ? seed.sql + demo users
//              : essential branch/Cash account + Admin from env only).
// Demo is allowed ONLY on explicit SEED_DEMO=1 AND never in production:
// a leftover SEED_DEMO=1 on the live cPanel env must not seed known demo
// credentials into a production database (B4 guard).
//              current migrations marked applied.
// Existing  -> pending database/migrations/*.sql in filename order, once each.
// Tracked in schema_migrations; GET_LOCK prevents concurrent runners (Passenger
// may start several workers). DDL in MariaDB implicit-commits, so each file is
// wrapped in a transaction where possible but must itself be idempotent
// (ADD COLUMN IF NOT EXISTS etc.) — a crash mid-file is retried next start.
// On failure state.failed=true: app still listens, /api/health db:false and
// all /api/* return 503 so the frontend shows API DOWN (safe exit, no writes).
const fs=require('fs');const path=require('path');const crypto=require('crypto');
const mysql=require('mysql2/promise');
const cfg=require('./config');
const state={done:false,failed:false,error:null,applied:[]};

function databaseDir(){
 const candidates=[process.env.DATABASE_DIR,
  path.join(__dirname,'../../database'), // repo: backend/src -> database/
  path.join(__dirname,'../database'),    // cPanel: src/ -> database/
  path.join(process.cwd(),'database')].filter(Boolean);
 return candidates.find(d=>fs.existsSync(path.join(d,'schema.sql')))||null;
}
// cPanel DB name differs (lokman_amardokan360): never CREATE/USE a hardcoded DB.
function cleanSql(sql){
 return sql.replace(/^\s*CREATE DATABASE[^;]*;/gim,'')
           .replace(/^\s*USE\s+`?[\w]+`?\s*;/gim,'');
}
const checksum=s=>crypto.createHash('sha256').update(s).digest('hex').slice(0,16);
const demoSeedAllowed=(env=process.env)=>
 env.SEED_DEMO==='1'&&env.NODE_ENV!=='production';

async function runFile(conn,dir,file,log){
 const sql=cleanSql(fs.readFileSync(path.join(dir,file),'utf8'));
 log.info(`migration: applying ${file}`);
 try{await conn.beginTransaction();await conn.query(sql);await conn.commit();}
 catch(e){try{await conn.rollback();}catch{} throw e;}
 await conn.execute(
  'INSERT INTO schema_migrations(name,checksum) VALUES(?,?) ON DUPLICATE KEY UPDATE checksum=VALUES(checksum),applied_at=CURRENT_TIMESTAMP',
  [file,checksum(sql)]);
 state.applied.push(file);
}

// Minimal non-demo essentials for a fresh production DB (SEED_DEMO!=1):
// one branch + one Cash account + default account setting, so the first
// Admin can log in and sell without demo products/customers/users.
async function seedEssential(conn,log){
 await conn.execute(
  `INSERT IGNORE INTO branches(id,name) VALUES(1,'Main Branch')`);
 await conn.execute(
  `INSERT IGNORE INTO accounts(id,name,type,opening_balance)
   VALUES(1,'Cash','cash',0)`);
 await conn.execute(
  `INSERT IGNORE INTO settings(k,v) VALUES('default_account_id','1')`);
 await conn.execute(
  `INSERT IGNORE INTO product_units(name) VALUES
   ('KG'),('Pcs'),('Grams'),('Packet'),('Bag'),('Box'),('ML'),('L')`);
 log.info('migration: essential branch + Cash account seeded (no demo data)');
}

async function seedUsersIfEmpty(conn,log){
 const [[{n}]]=await conn.query('SELECT COUNT(*) n FROM users');
 if(n>0)return; // existing/live DB: never touch users
 const {hashPassword,passwordError}=require('./auth');
 const {preset}=require('./permissions');
 const username=(process.env.ADMIN_USERNAME||'admin').toLowerCase();
 let users;
 if(demoSeedAllowed()){
  // Demo users ONLY on explicit non-production opt-in. The demo
  // password is never written to the log.
  const password=process.env.ADMIN_PASSWORD||'admin123';
  if(!process.env.ADMIN_PASSWORD)
   log.warn('migration: SEED_DEMO=1 seeded demo users with the default demo password — never use this database in production');
  users=[[username,password,'Owner Admin','superadmin',null,null],
   ['manager1','manager123','Demo Manager','manager',1,'manager'],
   ['staff1','staff123','Demo Staff','staff',2,'staff']];
 }else{
  if(process.env.SEED_DEMO==='1')
   log.error('migration: SEED_DEMO=1 ignored in production — demo users were NOT seeded');
  // Safe fresh install: initial Admin only from env, with a strong
  // password. No hardcoded weak demo users. If ADMIN_PASSWORD is missing
  // or weak, create nobody — set it in the env and restart, this runs
  // again while the users table is still empty.
  const password=process.env.ADMIN_PASSWORD||'';
  const pwErr=passwordError(password,username);
  if(pwErr){
   log.error('migration: no users exist and ADMIN_PASSWORD is '+
    (password?'too weak ('+pwErr+')':'not set')+
    ' — no Admin created. Set ADMIN_USERNAME/ADMIN_PASSWORD in the env and restart.');
   return;}
  users=[[username,password,'Owner Admin','superadmin',null,null]];
 }
 for(const [u,p,name,role,branchId,presetName]of users){
  const hash=await hashPassword(p);
  const [r]=await conn.execute(
   'INSERT INTO users(username,password_hash,full_name,role,branch_id) VALUES(?,?,?,?,?)',
   [u,hash,name,role,branchId]);
  if(branchId)await conn.execute(
   'INSERT IGNORE INTO user_branches(user_id,branch_id) VALUES(?,?)',[r.insertId,branchId]);
  if(presetName)for(const [page,acts]of Object.entries(preset(presetName)))
   await conn.execute('INSERT INTO user_permissions(user_id,page,actions) VALUES(?,?,?)',
    [r.insertId,page,JSON.stringify(acts)]);
 }
 log.info(demoSeedAllowed()
  ?'migration: demo users seeded'
  :'migration: initial Admin created from ADMIN_USERNAME/ADMIN_PASSWORD');
}

async function migrate(log=console){
 if(process.env.AUTO_MIGRATE==='0'){log.info('migration: AUTO_MIGRATE=0, skipped');state.done=true;return state;}
 const dir=databaseDir();
 if(!dir)throw new Error('database/ folder not found (set DATABASE_DIR)');
 const conn=await mysql.createConnection({...cfg.db,multipleStatements:true,
  charset:'utf8mb4',connectTimeout:10000});
 try{
  const [[lock]]=await conn.query("SELECT GET_LOCK('amardokan360_migrate',30) ok");
  if(!lock||lock.ok!==1)throw new Error('migration lock timeout (another worker migrating)');
  try{
   await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations(
     name VARCHAR(190) PRIMARY KEY, checksum VARCHAR(32) NULL,
     applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB`);
   const [doneRows]=await conn.query('SELECT name,checksum FROM schema_migrations');
   const done=new Map(doneRows.map(r=>[r.name,r.checksum]));
   const migDir=path.join(dir,'migrations');
   const migrations=fs.existsSync(migDir)
     ?fs.readdirSync(migDir).filter(f=>f.endsWith('.sql')).sort():[];
   const coreTables=['branches','users','products','invoices','settings'];
   const [coreRows]=await conn.query(
     `SELECT table_name FROM information_schema.tables
      WHERE table_schema=DATABASE() AND table_name IN (?)`,[coreTables]);
   const existingCore=coreRows.map(r=>r.table_name);
   const fresh=existingCore.length===0;
   log.info(`migration: db=${cfg.db.database} host=${cfg.db.host} `+
     `${fresh?'fresh':'existing'} (core tables: ${existingCore.join(',')||'none'}), `+
     `demo seed ${demoSeedAllowed()?'allowed (non-production opt-in)':'blocked'}`);
   if(fresh){ // fresh DB: no core table exists at all
     await runFile(conn,dir,'schema.sql',log);
     // Demo data only when allowed (SEED_DEMO=1, non-production);
     // otherwise essentials only.
     if(process.env.SEED_DEMO==='1'&&!demoSeedAllowed())
       log.error('migration: SEED_DEMO=1 ignored in production — demo data and demo users were NOT seeded');
     if(demoSeedAllowed())await runFile(conn,dir,'seed.sql',log);
     else await seedEssential(conn,log);
     // schema.sql already includes every current migration: mark, don't rerun.
     for(const f of migrations)if(!done.has(f)){
       const sql=cleanSql(fs.readFileSync(path.join(migDir,f),'utf8'));
       await conn.execute('INSERT IGNORE INTO schema_migrations(name,checksum) VALUES(?,?)',
         [f,checksum(sql)]);}
     await seedUsersIfEmpty(conn,log);
   }else{
     for(const f of migrations){
       if(done.has(f)){
         const sql=cleanSql(fs.readFileSync(path.join(migDir,f),'utf8'));
         if(done.get(f)&&done.get(f)!==checksum(sql))
           log.warn(`migration: ${f} changed after apply — create a NEW migration file instead`);
         continue;}
       await runFile(conn,migDir,f,log);
     }
     await seedUsersIfEmpty(conn,log);
   }
   state.done=true;
   log.info(state.applied.length
     ?`migration: applied ${state.applied.join(', ')}`
     :'migration: database up to date');
   return state;
  }finally{await conn.query("SELECT RELEASE_LOCK('amardokan360_migrate')").catch(()=>{});}
 }catch(e){
  state.failed=true;state.error=e.message;
  log.error(`migration FAILED: ${e.message} — API DOWN mode (503) until fixed`);
  return state;
 }finally{await conn.end().catch(()=>{});}
}
module.exports={migrate,state,databaseDir,seedUsersIfEmpty,seedEssential,demoSeedAllowed,
 isFreshCoreTables:(existing)=>!existing||existing.length===0};
