'use strict';
const {q,one}=require('../db');
const {requireAuth,requirePerm,resolveBranch,branchScope}=require('../middleware');
const {dateRange}=require('../helpers');const {cents,taka}=require('../money');
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/dashboard',{preHandler:requirePerm('home','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const{from,to}=req.query.from||req.query.to?dateRange(req.query)
   :{from:new Date().toISOString().slice(0,10),to:new Date().toISOString().slice(0,10)};
  const invScope=branchScope(req,'branch_id');
  const sales=await one(`SELECT COALESCE(SUM(total_bill),0) sales,
    COALESCE(SUM(payment),0) received,COALESCE(SUM(due),0) due,COUNT(*) invoices,
    COALESCE(SUM(total_bill-cost_total),0) profit
   FROM invoices WHERE status='completed' AND sale_date BETWEEN ? AND ? AND ${invScope.sql}`,
   [from,to,...invScope.params]);
  const sold=await one(`SELECT COALESCE(SUM(ii.qty-ii.returned_qty),0) qty
   FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
   WHERE i.status='completed' AND i.sale_date BETWEEN ? AND ? AND ${branchScope(req,'i.branch_id').sql}`,
   [from,to,...branchScope(req,'i.branch_id').params]);
  const purchase=await one(`SELECT COALESCE(SUM(total_amount),0) total,
    COALESCE(SUM(payment),0) paid FROM purchases
   WHERE status='completed' AND purchase_date BETWEEN ? AND ? AND ${invScope.sql}`,
   [from,to,...invScope.params]);
  const expense=await one(`SELECT COALESCE(SUM(amount),0) total FROM expenses
   WHERE status='active' AND expense_date BETWEEN ? AND ? AND ${invScope.sql}`,
   [from,to,...invScope.params]);
  const damage=await one(`SELECT COALESCE(SUM(loss_amount),0) total FROM product_damage
   WHERE damage_date BETWEEN ? AND ? AND ${invScope.sql}`,[from,to,...invScope.params]);
  const collection=await one(`SELECT COALESCE(SUM(amount),0) total FROM collections
   WHERE collection_date BETWEEN ? AND ? AND ${invScope.sql}`,[from,to,...invScope.params]);
  const supplierPay=await one(`SELECT COALESCE(SUM(amount),0) total FROM supplier_payments
   WHERE payment_date BETWEEN ? AND ? AND ${invScope.sql}`,[from,to,...invScope.params]);
  const cash=await one(`SELECT COALESCE(SUM(amount),0) net,
    COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) total_in,
    COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) total_out,
    -- Purchase isolation: cash_flow excludes purchase/supplier-payment
    -- ledger rows; balance (net) keeps the full account ledger.
    COALESCE(SUM(CASE WHEN type NOT IN ('purchase','purchase_delete','purchase_return','supplier_payment','supplier_payment_delete') THEN amount END),0) flow_net
   FROM cash_ledger WHERE type NOT IN ('advance_booking','advance_refund') AND entry_date BETWEEN ? AND ? AND ${invScope.sql}`,
   [from,to,...invScope.params]);
  const advancePay=await one(`SELECT COALESCE(SUM(advance),0) total
   FROM advance_bookings WHERE status='booked'
   AND DATE(created_at) BETWEEN ? AND ? AND ${invScope.sql}`,
   [from,to,...invScope.params]);
  const stockScope=branchScope(req,'bs.branch_id');
  const stock=await one(`SELECT COALESCE(SUM(bs.qty),0) qty,
    COALESCE(SUM(bs.qty*p.buy_price),0) value,COUNT(DISTINCT p.id) products,
    SUM(CASE WHEN bs.qty<=p.alert_qty THEN 1 ELSE 0 END) warnings
   FROM branch_stock bs JOIN products p ON p.id=bs.product_id
   WHERE p.status='active' AND ${stockScope.sql}`,stockScope.params);
  const branches=await q(`SELECT b.id,b.name,
    COALESCE(SUM(i.total_bill),0) today_sales,COUNT(i.id) today_invoices
   FROM branches b LEFT JOIN invoices i ON i.branch_id=b.id
     AND i.status='completed' AND i.sale_date BETWEEN ? AND ?
   ${req.branchId?'WHERE b.id=?':req.user.role==='admin'?''
     :req.user.branch_ids.length
      ?`WHERE b.id IN (${req.user.branch_ids.map(()=>'?').join(',')})`:'WHERE 1=0'}
   GROUP BY b.id,b.name ORDER BY b.id`,
   [from,to,...(req.branchId?[req.branchId]
     :req.user.role!=='admin'?req.user.branch_ids:[])]);
  const profit=taka(cents(sales.profit)-cents(damage.total));
  return{from,to,
   today:{sales:Number(sales.sales),received:Number(sales.received),due:Number(sales.due),
    invoices:Number(sales.invoices),expenses:Number(expense.total),profit,
    purchase:Number(purchase.total),sold_qty:Number(sold.qty),
    due_collection:Number(collection.total),supplier_payment:Number(supplierPay.total),
    advance_payment:Number(advancePay.total),
    cash_flow:Number(cash.flow_net),balance:Number(cash.net)},
   stock,branches};});
};
