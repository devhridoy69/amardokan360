'use strict';
const mysql=require('mysql2/promise'); // MariaDB driver (wire-compatible), MariaDB server only
const cfg=require('./config');
// One tuned MariaDB pool, flexible POS count. execute() = server-side
// prepared statements (SQLi-safe + plan reuse), keep-alive, bounded queue
// so a burst fails fast instead of hanging every terminal.
const pool=mysql.createPool({...cfg.db,waitForConnections:true,charset:'utf8mb4',
 decimalNumbers:true,enableKeepAlive:true,keepAliveInitialDelay:10000,
 maxIdle:Math.min(10,cfg.db.connectionLimit),idleTimeout:60000,dateStrings:['DATE']});
async function q(sql,params=[],conn){const ex=conn||pool;
 const [rows]=await ex.execute({sql,timeout:cfg.queryTimeoutMs},params);return rows;}
async function one(sql,params=[],conn){const r=await q(sql,params,conn);return r[0]||null;}
async function tx(fn){const conn=await pool.getConnection();
 try{await conn.beginTransaction();const out=await fn(conn);await conn.commit();return out;}
 catch(e){try{await conn.rollback();}catch{} throw e;} finally{conn.release();}}
async function pingDb(){try{await pool.query({sql:'SELECT 1',timeout:2000});return true;}catch{return false;}}
module.exports={pool,q,one,tx,pingDb};
