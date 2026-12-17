'use strict';
const crypto = require('crypto');
const { pool } = require('../db');
const { fail, requireAuth, resolveBranch } = require('../middleware');

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;
// value with unit: 'tk' = flat amount, '%' = percent of base.
const amountOf = (value, unit, base) =>
  round2(unit === '%' ? (base * Number(value || 0)) / 100 : Number(value || 0));

module.exports = async function salesRoutes(app) {
  app.addHook('preHandler', requireAuth);

  // Next invoice number for display on the POS screen (read-only there).
  // It is an estimate: with several POS terminals selling at once the
  // final number is fixed only when the sale is saved.
  app.get('/sales/next-invoice', async (request, reply) => {
    const { error } = resolveBranch(request, request.query.branch_id);
    if (error) return fail(reply, ...error);
    const [[row]] = await pool.query(
      'SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM invoices');
    return { next_invoice_no: `INV-${1000 + Number(row.next_id)}` };
  });

  /**
   * POS sale / draft. One transaction:
   *  - completed: lock branch_stock rows, reject oversell, deduct stock
   *  - draft: prices recorded, NO stock deduction, no points change
   * Prices/discounts are read from the database, never trusted from the client.
   * Bill discount / transport accept flat ৳ or %; VAT accepts %.
   */
  app.post('/sales', {
    schema: { body: { type: 'object', required: ['items'],
      properties: {
        branch_id: { type: 'integer' },
        status: { type: 'string', enum: ['completed', 'draft'] },
        customer_id: { type: ['integer', 'null'] },
        customer_name: { type: 'string', maxLength: 120 },
        customer_mobile: { type: 'string', maxLength: 30 },
        customer_address: { type: 'string', maxLength: 255 },
        account: { type: 'string', maxLength: 60 },
        payment_method: { type: 'string', maxLength: 60 },
        customer_note: { type: 'string', maxLength: 500 },
        due_collection_date: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        sale_date: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        bill_discount: { type: 'number', minimum: 0 },
        discount_value: { type: 'number', minimum: 0 },
        discount_unit: { type: 'string', enum: ['tk', '%'] },
        vat: { type: 'number', minimum: 0 },
        vat_percent: { type: 'number', minimum: 0 },
        transport: { type: 'number', minimum: 0 },
        transport_value: { type: 'number', minimum: 0 },
        transport_unit: { type: 'string', enum: ['tk', '%'] },
        points_used: { type: 'integer', minimum: 0 },
        payment: { type: 'number', minimum: 0 },
        receive: { type: 'number', minimum: 0 },
        items: { type: 'array', minItems: 1, items: { type: 'object',
          required: ['product_id', 'qty'], properties: {
            product_id: { type: 'integer' }, qty: { type: 'integer', minimum: 1 },
            description: { type: 'string', maxLength: 255 } } } } } } },
  }, async (request, reply) => {
    const { branchId, error } = resolveBranch(request, request.body.branch_id);
    if (error) return fail(reply, ...error);
    if (!branchId) return fail(reply, 400, 'BRANCH_REQUIRED', 'Select a branch for this sale');
    const b = request.body;
    const isDraft = b.status === 'draft';

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      // Saved customer: identity, points and previous due come from the DB.
      let customer = null;
      let previousDue = 0;
      if (b.customer_id) {
        const [rows] = await conn.query(
          'SELECT * FROM customers WHERE id = ? FOR UPDATE', [b.customer_id]);
        customer = rows[0];
        if (!customer) {
          await conn.rollback();
          return fail(reply, 400, 'CUSTOMER_NOT_FOUND', 'Selected customer not found');
        }
        const [[dueRow]] = await conn.query(
          `SELECT COALESCE(SUM(due),0) AS due FROM invoices
           WHERE customer_id = ? AND status = 'completed'`, [customer.id]);
        previousDue = round2(dueRow.due);
      }
      const pointsUsed = isDraft ? 0 : (b.points_used || 0);
      if (pointsUsed > 0 && (!customer || pointsUsed > customer.points)) {
        await conn.rollback();
        return fail(reply, 400, 'INSUFFICIENT_POINTS', 'Customer does not have that many points');
      }

      const lines = [];
      let subtotal = 0;
      for (const item of b.items) {
        const [rows] = await conn.query(
          `SELECT p.name, p.sell_price, bs.qty, bs.discount
           FROM products p
           ${isDraft ? 'LEFT' : ''} JOIN branch_stock bs
             ON bs.product_id = p.id AND bs.branch_id = ?
           WHERE p.id = ? ${isDraft ? '' : 'FOR UPDATE'}`,
          [branchId, item.product_id]);
        const row = rows[0];
        if (!row || (!isDraft && row.qty === null)) {
          await conn.rollback();
          return fail(reply, 400, 'NOT_IN_BRANCH', 'A product is not available in this branch');
        }
        if (!isDraft && row.qty < item.qty) {
          await conn.rollback();
          return fail(reply, 400, 'INSUFFICIENT_STOCK',
            `Not enough stock for ${row.name} (available ${row.qty})`);
        }
        const discount = row.discount || 0;
        const price = Math.max(0, row.sell_price - discount);
        lines.push({ ...item, name: row.name, rate: row.sell_price,
                     discount, price, line_total: round2(price * item.qty) });
        subtotal += price * item.qty;
        if (!isDraft) {
          await conn.query(
            'UPDATE branch_stock SET qty = qty - ? WHERE branch_id = ? AND product_id = ?',
            [item.qty, branchId, item.product_id]);
        }
      }
      subtotal = round2(subtotal);

      const billDiscount = b.discount_value !== undefined
        ? amountOf(b.discount_value, b.discount_unit, subtotal)
        : round2(b.bill_discount || 0);
      const transport = b.transport_value !== undefined
        ? amountOf(b.transport_value, b.transport_unit, subtotal)
        : round2(b.transport || 0);
      const vat = b.vat_percent !== undefined
        ? amountOf(b.vat_percent, '%', Math.max(0, subtotal - billDiscount))
        : round2(b.vat || 0);
      const totalBill = Math.max(0, round2(
        subtotal - billDiscount + vat + transport - pointsUsed));
      const payment = round2(b.payment ?? totalBill);
      const due = Math.max(0, round2(totalBill - payment));
      const receive = round2(b.receive || 0);
      const change = Math.max(0, round2(receive - payment));
      const pointsEarned = isDraft ? 0 : Math.floor(totalBill / 100);
      const customerName = customer?.name || b.customer_name || 'Walking Customer';
      const customerMobile = customer?.mobile || b.customer_mobile || null;
      const customerAddress = customer?.address || b.customer_address || null;

      const [inv] = await conn.query(
        `INSERT INTO invoices
           (invoice_no, branch_id, customer_id, customer_name, customer_mobile,
            customer_address, created_by, subtotal, discount, vat, transport,
            total_bill, payment, due, receive, change_amount, points_earned,
            points_used, previous_due, account, payment_method, customer_note,
            due_collection_date, sale_date, status)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        // Unique placeholder: a shared 'PENDING' collides on the UNIQUE
        // invoice_no when several POS terminals sell at the same moment.
        [`TMP-${crypto.randomBytes(10).toString('hex')}`,
         branchId, customer?.id || null, customerName, customerMobile,
         customerAddress, request.user.sub, subtotal, billDiscount,
         vat, transport, totalBill, payment, due, receive, change, pointsEarned,
         pointsUsed, previousDue, b.account || 'cash',
         b.payment_method || 'COD', b.customer_note || null,
         b.due_collection_date || null, b.sale_date || null,
         isDraft ? 'draft' : 'completed']);
      const invoiceNo = `INV-${1000 + inv.insertId}`;
      await conn.query('UPDATE invoices SET invoice_no = ? WHERE id = ?', [invoiceNo, inv.insertId]);

      for (const l of lines) {
        await conn.query(
          `INSERT INTO invoice_items
             (invoice_id, product_id, product_name, description, rate, discount,
              price, qty, line_total)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [inv.insertId, l.product_id, l.name, l.description || null, l.rate,
           l.discount, l.price, l.qty, l.line_total]);
      }
      let customerPoints = customer ? customer.points : 0;
      if (customer && !isDraft) {
        customerPoints = customer.points - pointsUsed + pointsEarned;
        await conn.query('UPDATE customers SET points = ? WHERE id = ?',
          [customerPoints, customer.id]);
      }
      await conn.query(
        'INSERT INTO activity_logs (user_id, branch_id, action, details) VALUES (?,?,?,?)',
        [request.user.sub, branchId, isDraft ? 'sale_draft' : 'sale', invoiceNo]);
      await conn.commit();

      reply.code(201);
      return { invoice: { id: inv.insertId, invoice_no: invoiceNo, branch_id: branchId,
        status: isDraft ? 'draft' : 'completed',
        customer_id: customer?.id || null, customer_name: customerName,
        customer_mobile: customerMobile || '', customer_address: customerAddress || '',
        subtotal, discount: billDiscount, vat, transport,
        total_bill: totalBill, payment, due, previous_due: previousDue,
        total_due: round2(previousDue + due),
        receive, change_amount: change, points_earned: pointsEarned,
        points_used: pointsUsed, customer_points: customerPoints,
        account: b.account || 'cash', payment_method: b.payment_method || 'COD',
        customer_note: b.customer_note || '',
        due_collection_date: b.due_collection_date || null,
        sale_date: b.sale_date || null,
        items: lines, created_at: new Date().toISOString() } };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally { conn.release(); }
  });

  app.get('/invoices', async (request, reply) => {
    const { branchId, error } = resolveBranch(request, request.query.branch_id);
    if (error) return fail(reply, ...error);
    const limit = Math.min(Number(request.query.limit || 100), 500);
    const status = ['completed', 'draft', 'returned'].includes(request.query.status)
      ? request.query.status : null;
    const where = ['i.status != \'deleted\''];
    const args = [];
    if (branchId) { where.push('i.branch_id = ?'); args.push(branchId); }
    if (status) { where.push('i.status = ?'); args.push(status); }
    const [rows] = await pool.query(
      `SELECT i.*, b.name AS branch_name FROM invoices i
       JOIN branches b ON b.id = i.branch_id
       WHERE ${where.join(' AND ')} ORDER BY i.id DESC LIMIT ?`,
      [...args, limit]);
    return { invoices: rows };
  });

  app.get('/invoices/:id', async (request, reply) => {
    const [rows] = await pool.query('SELECT * FROM invoices WHERE id = ?', [request.params.id]);
    const invoice = rows[0];
    if (!invoice) return fail(reply, 404, 'NOT_FOUND', 'Invoice not found');
    const { error } = resolveBranch(request, invoice.branch_id);
    if (error) return fail(reply, ...error);
    const [items] = await pool.query(
      'SELECT * FROM invoice_items WHERE invoice_id = ?', [invoice.id]);
    return { invoice: { ...invoice, items } };
  });
};
