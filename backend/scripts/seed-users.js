'use strict';
// Demo users + branch access + permission presets. CHANGE passwords before production.
// admin/admin123 · manager1/manager123 (Branch 1) · staff1/staff123 (Branch 2)
require('dotenv').config();
const {pool,q,tx}=require('../src/db');
const {hashPassword}=require('../src/auth');
const {preset}=require('../src/permissions');
const users=[
 ['admin','admin123','Owner Admin','admin',null,null],
 ['manager1','manager123','Demo Manager','manager',1,'manager'],
 ['staff1','staff123','Demo Staff','staff',2,'staff']];
(async()=>{
 for(const [username,password,fullName,role,branchId,presetName]of users){
  const hash=await hashPassword(password);
  await tx(async conn=>{
   await q(`INSERT INTO users(username,password_hash,full_name,role,branch_id)
     VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash),
     full_name=VALUES(full_name),role=VALUES(role),branch_id=VALUES(branch_id),
     status='active',failed_attempts=0,locked_until=NULL`,
    [username,hash,fullName,role,branchId],conn);
   const [rows]=await conn.execute(`SELECT id FROM users WHERE username=?`,[username]);
   const uid=rows[0].id;
   await q(`DELETE FROM user_branches WHERE user_id=?`,[uid],conn);
   await q(`DELETE FROM user_permissions WHERE user_id=?`,[uid],conn);
   if(branchId)await q(`INSERT INTO user_branches(user_id,branch_id) VALUES(?,?)`,[uid,branchId],conn);
   if(presetName)for(const [page,acts]of Object.entries(preset(presetName)))
    await q(`INSERT INTO user_permissions(user_id,page,actions) VALUES(?,?,?)`,
     [uid,page,JSON.stringify(acts)],conn);});
  console.log('seeded user:',username);}
 await pool.end();
})().catch(e=>{console.error(e.message);process.exit(1);});
