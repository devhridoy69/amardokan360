'use strict';
const { pool } = require('../db');
const { fail, requireAuth } = require('../middleware');

// Saved customers for the POS customer picker. Previous due is always
// computed from completed invoices, never stored as a stale number.
const CUSTOMER_SELECT = `
  SELECT c.*,
         COALESCE(SUM(CASE WHEN i.status = 'completed' THEN i.due ELSE 0 END), 0) AS previous_due
  FROM customers c
  LEFT JOIN invoices i ON i.customer_id = c.id`;

module.exports = async function customerRoutes(app) {
  app.addHook('preHandler', requireAuth);

  // GET /customers?search=  (name or mobile)
  app.get('/customers', async (request) => {
    const search = request.query.search ? `%${request.query.search}%` : null;
    const [rows] = await pool.query(
      `${CUSTOMER_SELECT}
       ${search ? 'WHERE c.name LIKE ? OR c.mobile LIKE ?' : ''}
       GROUP BY c.id ORDER BY c.name LIMIT 50`,
      search ? [search, search] : []);
    return { customers: rows };
  });

  app.get('/customers/:id', async (request, reply) => {
    const [rows] = await pool.query(
      `${CUSTOMER_SELECT} WHERE c.id = ? GROUP BY c.id`, [request.params.id]);
    if (!rows[0]) return fail(reply, 404, 'NOT_FOUND', 'Customer not found');
    return { customer: rows[0] };
  });

  app.post('/customers', {
    schema: { body: { type: 'object', required: ['name'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        mobile: { type: 'string', maxLength: 30 },
        address: { type: 'string', maxLength: 255 } } } },
  }, async (request, reply) => {
    const b = request.body;
    const [r] = await pool.query(
      'INSERT INTO customers (name, mobile, address) VALUES (?,?,?)',
      [b.name.trim(), b.mobile || null, b.address || null]);
    reply.code(201);
    return { customer: { id: r.insertId, name: b.name.trim(),
      mobile: b.mobile || null, address: b.address || null, points: 0, previous_due: 0 } };
  });
};
