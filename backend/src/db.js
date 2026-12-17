'use strict';
const mysql = require('mysql2/promise');

// Single shared pool. 15 POS terminals -> pool of 20 is plenty.
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'amardokan360',
  waitForConnections: true,
  connectionLimit: 20,
  charset: 'utf8mb4',
  decimalNumbers: true,
});

async function pingDb() {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

module.exports = { pool, pingDb };
