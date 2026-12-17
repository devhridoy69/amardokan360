'use strict';
const { pool } = require('../db');
const { hashPassword } = require('../auth');
const { fail, requireAuth, requireRole } = require('../middleware');

module.exports = async function userRoutes(app) {
  app.addHook('preHandler', requireAuth);
  app.addHook('preHandler', requireRole('admin', 'manager'));

  app.get('/users', async (request) => {
    const sql = `SELECT u.id, u.username, u.full_name, u.role, u.branch_id, u.status,
                        b.name AS branch_name
                 FROM users u LEFT JOIN branches b ON b.id = u.branch_id`;
    if (request.user.role === 'admin') {
      const [rows] = await pool.query(sql + ' ORDER BY u.id');
      return { users: rows };
    }
    const [rows] = await pool.query(sql + ' WHERE u.branch_id = ? ORDER BY u.id',
      [request.user.branch_id]);
    return { users: rows };
  });

  app.post('/users', {
    schema: { body: { type: 'object', required: ['username', 'password', 'full_name', 'role'],
      properties: {
        username: { type: 'string', minLength: 3 }, password: { type: 'string', minLength: 6 },
        full_name: { type: 'string', minLength: 1 },
        role: { type: 'string', enum: ['admin', 'manager', 'staff'] },
        branch_id: { type: ['integer', 'null'] } } } },
  }, async (request, reply) => {
    const { username, password, full_name, role } = request.body;
    let branchId = request.body.branch_id ?? null;
    if (role === 'admin') branchId = null;               // admin = all branches
    if (role !== 'admin' && !branchId) {
      return fail(reply, 400, 'BRANCH_REQUIRED', 'Select a branch for this user');
    }
    if (request.user.role === 'manager') {               // manager stays in own branch
      if (role === 'admin') return fail(reply, 403, 'FORBIDDEN', 'Manager cannot create Admin');
      branchId = request.user.branch_id;
    }
    try {
      const [r] = await pool.query(
        'INSERT INTO users (username, password_hash, full_name, role, branch_id) VALUES (?,?,?,?,?)',
        [username, await hashPassword(password), full_name, role, branchId]);
      reply.code(201);
      return { id: r.insertId };
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return fail(reply, 409, 'DUPLICATE', 'Username already exists');
      throw e;
    }
  });

  app.put('/users/:id', async (request, reply) => {
    const b = request.body || {};
    const [rows] = await pool.query('SELECT * FROM users WHERE id = ?', [request.params.id]);
    const target = rows[0];
    if (!target) return fail(reply, 404, 'NOT_FOUND', 'User not found');

    const fullName = b.full_name ?? target.full_name;
    const role = b.role ?? target.role;
    const status = b.status ?? target.status;
    if (!['admin', 'manager', 'staff'].includes(role)) {
      return fail(reply, 400, 'VALIDATION', 'Invalid role');
    }
    if (!['active', 'inactive'].includes(status)) {
      return fail(reply, 400, 'VALIDATION', 'Invalid status');
    }
    let branchId = b.branch_id ?? target.branch_id;
    if (role === 'admin') branchId = null;               // admin = all branches
    if (role !== 'admin' && !branchId) {
      return fail(reply, 400, 'BRANCH_REQUIRED', 'Select a branch for this user');
    }
    if (request.user.role === 'manager') {
      // Manager stays in own branch: cannot edit Admin or another branch's
      // user, and cannot promote anyone (including themselves) to Admin.
      if (target.role === 'admin' || Number(target.branch_id) !== Number(request.user.branch_id)) {
        return fail(reply, 403, 'FORBIDDEN', 'You can only edit users in your own branch');
      }
      if (role === 'admin') return fail(reply, 403, 'FORBIDDEN', 'Manager cannot create Admin');
      branchId = request.user.branch_id;
    }
    await pool.query(
      'UPDATE users SET full_name=?, role=?, branch_id=?, status=? WHERE id=?',
      [fullName, role, branchId, status, request.params.id]);
    if (b.password) {
      await pool.query('UPDATE users SET password_hash=? WHERE id=?',
        [await hashPassword(b.password), request.params.id]);
    }
    return { ok: true };
  });

  app.delete('/users/:id', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (Number(request.params.id) === Number(request.user.sub)) {
      return fail(reply, 400, 'SELF_DELETE', 'You cannot delete your own account');
    }
    const [r] = await pool.query('DELETE FROM users WHERE id = ?', [request.params.id]);
    if (!r.affectedRows) return fail(reply, 404, 'NOT_FOUND', 'User not found');
    return { ok: true };
  });
};
