'use strict';
const { pool } = require('../db');
const { fail, requireAuth, requireRole, resolveBranch } = require('../middleware');

module.exports = async function productRoutes(app) {
  app.addHook('preHandler', requireAuth);

  // List products with per-branch stock/discount.
  // Admin: all branches (or ?branch_id=). Others: own branch only.
  app.get('/products', async (request, reply) => {
    const { branchId, error } = resolveBranch(request, request.query.branch_id);
    if (error) return fail(reply, ...error);
    const search = request.query.search ? `%${request.query.search}%` : null;
    const [products] = await pool.query(
      `SELECT * FROM products WHERE status='active'
       ${search ? 'AND (name LIKE ? OR barcode LIKE ?)' : ''} ORDER BY name`,
      search ? [search, search] : []);
    const [stock] = branchId
      ? await pool.query('SELECT * FROM branch_stock WHERE branch_id = ?', [branchId])
      : await pool.query('SELECT * FROM branch_stock');
    const byProduct = {};
    for (const s of stock) (byProduct[s.product_id] ||= []).push(s);
    return { products: products.map((p) => ({ ...p, stock: byProduct[p.id] || [] })) };
  });

  // Barcode lookup for POS scanning.
  app.get('/products/barcode/:code', async (request, reply) => {
    const { branchId, error } = resolveBranch(request, request.query.branch_id);
    if (error) return fail(reply, ...error);
    if (!branchId) return fail(reply, 400, 'BRANCH_REQUIRED', 'Select a branch first');
    const [rows] = await pool.query(
      `SELECT p.*, COALESCE(bs.qty,0) AS branch_qty, COALESCE(bs.discount,0) AS branch_discount
       FROM products p
       LEFT JOIN branch_stock bs ON bs.product_id = p.id AND bs.branch_id = ?
       WHERE p.barcode = ? AND p.status='active'`,
      [branchId, request.params.code]);
    if (!rows[0]) return fail(reply, 404, 'NOT_FOUND', 'Product not found');
    return { product: rows[0] };
  });

  // Create product with stock in one / several / all branches.
  // body.stocks = [{ branch_id, qty, discount }]
  app.post('/products', {
    preHandler: requireRole('admin', 'manager'),
    schema: { body: { type: 'object', required: ['name', 'barcode', 'stocks'],
      properties: {
        name: { type: 'string', minLength: 1 }, barcode: { type: 'string', minLength: 1 },
        group_name: { type: 'string' }, buy_price: { type: 'number', minimum: 0 },
        sell_price: { type: 'number', minimum: 0 },
        stocks: { type: 'array', minItems: 1, items: { type: 'object',
          required: ['branch_id'], properties: {
            branch_id: { type: 'integer' }, qty: { type: 'integer', minimum: 0 },
            discount: { type: 'number', minimum: 0 } } } } } } },
  }, async (request, reply) => {
    const b = request.body;
    let stocks = b.stocks;
    if (request.user.role !== 'admin') {
      stocks = stocks.filter((s) => Number(s.branch_id) === Number(request.user.branch_id));
      if (!stocks.length) return fail(reply, 403, 'FORBIDDEN', 'You can only add stock to your own branch');
    }
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [r] = await conn.query(
        'INSERT INTO products (name, barcode, group_name, buy_price, sell_price) VALUES (?,?,?,?,?)',
        [b.name, b.barcode, b.group_name || 'General', b.buy_price || 0, b.sell_price || 0]);
      for (const s of stocks) {
        await conn.query(
          'INSERT INTO branch_stock (branch_id, product_id, qty, discount) VALUES (?,?,?,?)',
          [s.branch_id, r.insertId, s.qty || 0, s.discount || 0]);
      }
      await conn.commit();
      reply.code(201);
      return { id: r.insertId };
    } catch (e) {
      await conn.rollback();
      if (e.code === 'ER_DUP_ENTRY') return fail(reply, 409, 'DUPLICATE', 'Barcode already exists');
      throw e;
    } finally { conn.release(); }
  });

  app.put('/products/:id', { preHandler: requireRole('admin', 'manager') },
    async (request, reply) => {
      const b = request.body || {};
      const [r] = await pool.query(
        'UPDATE products SET name=?, group_name=?, buy_price=?, sell_price=? WHERE id=?',
        [b.name, b.group_name || 'General', b.buy_price || 0, b.sell_price || 0, request.params.id]);
      if (!r.affectedRows) return fail(reply, 404, 'NOT_FOUND', 'Product not found');
      return { ok: true };
    });

  // Set qty/discount for one branch (multi-shop stock & discount screens call this per shop).
  app.put('/products/:id/stock', { preHandler: requireRole('admin', 'manager') },
    async (request, reply) => {
      const { branchId, error } = resolveBranch(request, request.body.branch_id);
      if (error) return fail(reply, ...error);
      if (!branchId) return fail(reply, 400, 'BRANCH_REQUIRED', 'Select a branch');
      await pool.query(
        `INSERT INTO branch_stock (branch_id, product_id, qty, discount) VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE qty = VALUES(qty), discount = VALUES(discount)`,
        [branchId, request.params.id, request.body.qty || 0, request.body.discount || 0]);
      return { ok: true };
    });

  app.delete('/products/:id', { preHandler: requireRole('admin') }, async (request) => {
    await pool.query("UPDATE products SET status='inactive' WHERE id=?", [request.params.id]);
    return { ok: true };
  });
};
