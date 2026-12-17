'use strict';
const { pool } = require('../db');
const { fail, requireAuth, resolveBranch } = require('../middleware');

module.exports = async function dashboardRoutes(app) {
  app.addHook('preHandler', requireAuth);

  app.get('/dashboard', async (request, reply) => {
    const { branchId, error } = resolveBranch(request, request.query.branch_id);
    if (error) return fail(reply, ...error);
    const where = branchId ? 'AND branch_id = ?' : '';
    const args = branchId ? [branchId] : [];

    const [[sales]] = await pool.query(
      `SELECT COALESCE(SUM(total_bill),0) total, COALESCE(SUM(payment),0) received,
              COALESCE(SUM(due),0) due, COUNT(*) invoices
       FROM invoices WHERE DATE(created_at) = CURDATE() AND status='completed' ${where}`, args);
    const [[expenses]] = await pool.query(
      `SELECT COALESCE(SUM(amount),0) total FROM expenses
       WHERE DATE(created_at) = CURDATE() ${where}`, args);
    const [[stock]] = await pool.query(
      `SELECT COALESCE(SUM(bs.qty),0) qty,
              COALESCE(SUM(bs.qty * p.buy_price),0) value
       FROM branch_stock bs JOIN products p ON p.id = bs.product_id
       ${branchId ? 'WHERE bs.branch_id = ?' : ''}`, args);
    const [branchSummary] = await pool.query(
      `SELECT b.id, b.name,
              COALESCE(SUM(i.total_bill),0) today_sales, COUNT(i.id) today_invoices
       FROM branches b
       LEFT JOIN invoices i ON i.branch_id = b.id
         AND DATE(i.created_at) = CURDATE() AND i.status='completed'
       ${branchId ? 'WHERE b.id = ?' : ''}
       GROUP BY b.id, b.name ORDER BY b.id`, args);

    return {
      today: { sales: sales.total, received: sales.received, due: sales.due,
               invoices: sales.invoices, expenses: expenses.total,
               balance: sales.received - expenses.total },
      stock, branches: branchSummary,
    };
  });
};
