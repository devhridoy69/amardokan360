'use strict';
const { pool } = require('../db');
const { fail, requireAuth, requireRole } = require('../middleware');

module.exports = async function branchRoutes(app) {
  app.addHook('preHandler', requireAuth);

  app.get('/branches', async (request) => {
    if (request.user.role === 'admin') {
      const [rows] = await pool.query('SELECT * FROM branches ORDER BY id');
      return { branches: rows };
    }
    const [rows] = await pool.query('SELECT * FROM branches WHERE id = ?', [request.user.branch_id]);
    return { branches: rows };
  });

  const body = { type: 'object', required: ['name'], properties: {
    name: { type: 'string', minLength: 1 }, address: { type: 'string' },
    mobile: { type: 'string' }, status: { type: 'string', enum: ['active', 'inactive'] } } };

  app.post('/branches', { preHandler: requireRole('admin'), schema: { body } },
    async (request, reply) => {
      const { name, address = null, mobile = null, status = 'active' } = request.body;
      const [r] = await pool.query(
        'INSERT INTO branches (name, address, mobile, status) VALUES (?,?,?,?)',
        [name, address, mobile, status]);
      reply.code(201);
      return { id: r.insertId };
    });

  app.put('/branches/:id', { preHandler: requireRole('admin'), schema: { body } },
    async (request, reply) => {
      const { name, address = null, mobile = null, status = 'active' } = request.body;
      const [r] = await pool.query(
        'UPDATE branches SET name=?, address=?, mobile=?, status=? WHERE id=?',
        [name, address, mobile, status, request.params.id]);
      if (!r.affectedRows) return fail(reply, 404, 'NOT_FOUND', 'Branch not found');
      return { ok: true };
    });

  app.delete('/branches/:id', { preHandler: requireRole('admin') },
    async (request, reply) => {
      const id = Number(request.params.id);
      const [[{ c }]] = await pool.query('SELECT COUNT(*) c FROM branches');
      if (c <= 1) return fail(reply, 400, 'LAST_BRANCH', 'Cannot delete the last branch');
      const [[{ u }]] = await pool.query('SELECT COUNT(*) u FROM users WHERE branch_id = ?', [id]);
      if (u > 0) return fail(reply, 400, 'BRANCH_IN_USE', 'Branch has users — set it Inactive instead');
      try {
        await pool.query('DELETE FROM branches WHERE id = ?', [id]);
      } catch {
        return fail(reply, 400, 'BRANCH_IN_USE', 'Branch has data — set it Inactive instead');
      }
      return { ok: true };
    });
};
