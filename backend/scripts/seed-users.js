'use strict';
// Creates demo users with real bcrypt hashes. Run after schema.sql + seed.sql:
//   cd backend && cp .env.example .env  (fill DB values) && npm run seed:users
// Demo passwords — CHANGE before production:
//   admin / admin123 · manager1 / manager123 · staff1 / staff123
require('dotenv').config();
const { pool } = require('../src/db');
const { hashPassword } = require('../src/auth');

const users = [
  ['admin', 'admin123', 'Owner Admin', 'admin', null],
  ['manager1', 'manager123', 'Demo Manager', 'manager', 1],
  ['staff1', 'staff123', 'Demo Staff', 'staff', 2],
];

(async () => {
  for (const [username, password, fullName, role, branchId] of users) {
    await pool.query(
      `INSERT INTO users (username, password_hash, full_name, role, branch_id)
       VALUES (?,?,?,?,?)
       ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash)`,
      [username, await hashPassword(password), fullName, role, branchId]);
    console.log('seeded user:', username);
  }
  await pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
