'use strict';
const { pool } = require('../db');
const { signToken, checkPassword } = require('../auth');
const { fail, requireAuth } = require('../middleware');

module.exports = async function authRoutes(app) {
  app.post('/auth/login', {
    schema: { body: { type: 'object', required: ['username', 'password'],
      properties: { username: { type: 'string', minLength: 1 }, password: { type: 'string', minLength: 1 } } } },
  }, async (request, reply) => {
    const { username, password } = request.body;
    const [rows] = await pool.query(
      'SELECT * FROM users WHERE username = ? AND status = "active"', [username]);
    const user = rows[0];
    if (!user || !(await checkPassword(password, user.password_hash))) {
      return fail(reply, 401, 'INVALID_CREDENTIALS', 'Wrong username or password');
    }
    await pool.query(
      'INSERT INTO activity_logs (user_id, branch_id, action) VALUES (?,?,?)',
      [user.id, user.branch_id, 'login']);
    return {
      token: signToken(user),
      user: { id: user.id, username: user.username, full_name: user.full_name,
              role: user.role, branch_id: user.branch_id },
    };
  });

  app.get('/auth/me', { preHandler: requireAuth }, async (request) => {
    const [rows] = await pool.query(
      'SELECT id, username, full_name, role, branch_id FROM users WHERE id = ?',
      [request.user.sub]);
    return { user: rows[0] || null };
  });
};
