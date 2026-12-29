'use strict';
const {dhakaToday}=require('../dhaka-date');
const {q,one}=require('../db');
const {requireAuth,requirePerm,resolveBranch,branchScope}=require('../middleware');
const {dateRange}=require('../helpers');const {cents,taka}=require('../money');
const {can,dashCard,dashboardScope}=require('../permissions');
// Cost/profit visibility: Super Admin or explicit Buy/Cost Price
// tick only (migration backfilled legacy cost viewers once).
const canSeeCost=u=>u.role==='superadmin'||can(u,'costprice','view');
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/dashboard',{preHandler:requirePerm('home','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const{from,to}=req.query.from||req.query.to?dateRange(req.query)
   :{from:dhakaToday(),to:dhakaToday()};
  const invScope=branchScope(req,'branch_id');
  const dashScope=dashboardScope(req.user);
  const selfOnly=dashScope.self&&!dashScope.branch;
  const selfId=Number(req.user.id)||0;
  const sPred=col=>selfOnly?` AND ${col}=${selfId}`:'';
  // Net sales/profit: gross original sale by sale_date (completed +
  // returned, minus cumulative exchange diff) MINUS full returns by
  // return_date PLUS exchange net diff by exchange_date. A return
  // today of an older sale minuses today, never backdates.
  const gross=await one(`SELECT
    COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0) sales,
    COALESCE(SUM(i.payment),0) received,COALESCE(SUM(i.due),0) due,
    COUNT(*) invoices,
    COALESCE(SUM((i.total_bill-COALESCE(ex.diff,0))
      -(i.cost_total-COALESCE(ex.cost_diff,0))),0) profit,
    COALESCE(SUM(i.vat-COALESCE(ex.vat_diff,0)),0) vat,
    COALESCE(SUM(i.transport-COALESCE(ex.transport_diff,0)),0) transport,
    0 points
   FROM invoices i LEFT JOIN (SELECT
     CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.vat_diff')) AS DECIMAL(14,2))) vat_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.transport_diff')) AS DECIMAL(14,2))) transport_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.cost_diff')) AS DECIMAL(14,2))) cost_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.points_diff')) AS DECIMAL(14,2))) points_diff
    FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
    GROUP BY invoice_id) ex ON ex.invoice_id=i.id
   WHERE i.status IN ('completed','returned')
    AND i.sale_date BETWEEN ? AND ? AND ${branchScope(req,'i.branch_id').sql}${sPred('i.created_by')}`,
   [from,to,...branchScope(req,'i.branch_id').params]);
  const ret=await one(`SELECT COALESCE(SUM(total_bill),0) sales,
    COALESCE(SUM(total_bill-cost_total),0) profit,COUNT(*) invoices,
    COALESCE(SUM(vat),0) vat,COALESCE(SUM(transport),0) transport,
    0 points
   FROM invoices WHERE status='returned'
    AND return_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('returned_by')}`,
   [from,to,...invScope.params]);
  const exchScope=branchScope(req,'l.branch_id');
  const exch=await one(`SELECT COALESCE(SUM(diff),0) diff,
    COALESCE(SUM(profit_diff),0) profit,COUNT(*) exchanges,
    COALESCE(SUM(vat_diff),0) vat,COALESCE(SUM(transport_diff),0) transport,
    0 points FROM (
    SELECT CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2)) diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.profit_diff')) AS DECIMAL(14,2)) profit_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.vat_diff')) AS DECIMAL(14,2)) vat_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.transport_diff')) AS DECIMAL(14,2)) transport_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.points_diff')) AS DECIMAL(14,2)) points_diff
    FROM activity_logs l
    JOIN invoices inv ON inv.id=
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
     AND inv.status IN ('completed','returned')
    WHERE l.action='Exchange' AND l.meta IS NOT NULL
     AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) BETWEEN ? AND ?
     AND ${exchScope.sql}${sPred('l.user_id')}
    UNION ALL
    SELECT cl.amount,cl.amount,0,0,0 FROM cash_ledger cl
    JOIN invoices i ON i.id=cl.ref_id
     AND i.status IN ('completed','returned')
    WHERE cl.ref_type='invoice'
     AND cl.type IN ('exchange_payment','exchange_refund')
     AND cl.entry_date BETWEEN ? AND ?
     AND ${branchScope(req,'cl.branch_id').sql}${sPred('cl.created_by')}
     AND NOT EXISTS (SELECT 1 FROM activity_logs l2
      WHERE l2.action='Exchange' AND l2.meta IS NOT NULL
       AND CAST(JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.invoice_id')) AS UNSIGNED)=cl.ref_id
       AND JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.exchange_date'))
        =DATE_FORMAT(cl.entry_date,'%Y-%m-%d'))
   ) ev`,[from,to,...exchScope.params,from,to,
    ...branchScope(req,'cl.branch_id').params]);
  const sales={sales:taka(cents(gross.sales)-cents(ret.sales)+cents(exch.diff)),
   gross_sales:Number(gross.sales),return_sales:Number(ret.sales),
   exchange_diff:Number(exch.diff),
   received:gross.received,due:gross.due,invoices:gross.invoices,
   profit:taka(cents(gross.profit)-cents(ret.profit)+cents(exch.profit)),
   vat:taka(cents(gross.vat)-cents(ret.vat)+cents(exch.vat)),
   transport:taka(cents(gross.transport)-cents(ret.transport)
    +cents(exch.transport)),
   points:Number(gross.points)-Number(ret.points)+Number(exch.points)};
  const sold=await one(`SELECT
    COALESCE(SUM(CASE WHEN i.status='returned' THEN ii.qty
      ELSE ii.qty-ii.returned_qty END),0)
    -COALESCE((SELECT SUM(ii2.qty) FROM invoice_items ii2
       JOIN invoices i2 ON i2.id=ii2.invoice_id
       WHERE i2.status='returned' AND i2.return_date BETWEEN ? AND ?
        AND ${branchScope(req,'i2.branch_id').sql}${sPred('i2.returned_by')}),0) qty
   FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
   WHERE i.status IN ('completed','returned')
    AND i.sale_date BETWEEN ? AND ? AND ${branchScope(req,'i.branch_id').sql}${sPred('i.created_by')}`,
   [from,to,...branchScope(req,'i2.branch_id').params,
    from,to,...branchScope(req,'i.branch_id').params]);
  const purchase=await one(`SELECT COALESCE(SUM(total_amount),0) total,
    COALESCE(SUM(payment),0) paid FROM purchases
   WHERE status='completed' AND purchase_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,
   [from,to,...invScope.params]);
  const expense=await one(`SELECT COALESCE(SUM(amount),0) total FROM expenses
   WHERE status='active' AND expense_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,
   [from,to,...invScope.params]);
  const damage=await one(`SELECT COALESCE(SUM(loss_amount),0) total FROM product_damage
   WHERE damage_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,[from,to,...invScope.params]);
  const collection=await one(`SELECT COALESCE(SUM(amount),0) total FROM collections
   WHERE collection_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,[from,to,...invScope.params]);
  const supplierPay=await one(`SELECT COALESCE(SUM(amount),0) total FROM supplier_payments
   WHERE payment_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,[from,to,...invScope.params]);
  const cash=await one(`SELECT COALESCE(SUM(amount),0) net,
    COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) total_in,
    COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) total_out,
    -- Purchase isolation: cash_flow excludes purchase/supplier-payment
    -- ledger rows; balance (net) keeps the full account ledger.
    COALESCE(SUM(CASE WHEN type NOT IN ('purchase','purchase_delete','purchase_return','supplier_payment','supplier_payment_delete','supplier_refund') THEN amount END),0) flow_net
   FROM cash_ledger WHERE type NOT IN ('advance_booking','advance_refund') AND entry_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,
   [from,to,...invScope.params]);
  const advancePay=await one(`SELECT COALESCE(SUM(advance),0) total
   FROM advance_bookings WHERE status='booked'
   AND DATE(created_at) BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,
   [from,to,...invScope.params]);
  const stockScope=branchScope(req,'bs.branch_id');
  const stock=await one(`SELECT COALESCE(SUM(bs.qty),0) qty,
    COALESCE(SUM(bs.qty),0) branch_qty,
    COALESCE(SUM(bs.qty*p.buy_price),0) value,
    COALESCE(SUM(bs.qty*p.buy_price),0) branch_value,
    COUNT(DISTINCT p.id) products,
    SUM(CASE WHEN bs.qty<=p.alert_qty THEN 1 ELSE 0 END) warnings
   FROM branch_stock bs JOIN products p ON p.id=bs.product_id
   WHERE p.status='active' AND ${stockScope.sql}`,stockScope.params);
  const whScope=branchScope(req,'ws.branch_id');
  const whStock=await one(`SELECT COALESCE(SUM(ws.qty),0) qty,
    COALESCE(SUM(ws.qty*p.buy_price),0) value
   FROM warehouse_stock ws JOIN products p ON p.id=ws.product_id
   WHERE p.status='active' AND ${whScope.sql}`,whScope.params)
   .catch(()=>({qty:0,value:0}));
  if(stock){stock.warehouse_qty=Number(whStock.qty||0);
   stock.warehouse_value=canSeeCost(req.user)?Number(whStock.value||0):0;
   stock.total_qty=Number(stock.branch_qty||0)+stock.warehouse_qty;
   stock.total_value=Number(stock.branch_value||0)+stock.warehouse_value;}
  const branches=await q(`SELECT b.id,b.name,
    COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0)
     -COALESCE((SELECT SUM(r.total_bill) FROM invoices r
        WHERE r.branch_id=b.id AND r.status='returned'
         AND r.return_date BETWEEN ? AND ?${sPred('r.returned_by')}),0)
     +COALESCE((SELECT SUM(CAST(JSON_UNQUOTE(
        JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2)))
        FROM activity_logs l
        JOIN invoices inv ON inv.id=
         CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
         AND inv.status IN ('completed','returned')
        WHERE l.action='Exchange'
         AND l.meta IS NOT NULL AND l.branch_id=b.id
         AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
          BETWEEN ? AND ?${sPred('l.user_id')}),0) today_sales,
    COUNT(i.id) today_invoices
   FROM branches b LEFT JOIN invoices i ON i.branch_id=b.id
     AND i.status IN ('completed','returned')
     AND i.sale_date BETWEEN ? AND ?${sPred('i.created_by')}
   LEFT JOIN (SELECT
     CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff
    FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
    GROUP BY invoice_id) ex ON ex.invoice_id=i.id
   ${req.branchId?'WHERE b.id=?':['admin','superadmin'].includes(req.user.role)?''
     :req.user.branch_ids.length
      ?`WHERE b.id IN (${req.user.branch_ids.map(()=>'?').join(',')})`:'WHERE 1=0'}
   GROUP BY b.id,b.name ORDER BY b.id`,
   [from,to,from,to,from,to,...(req.branchId?[req.branchId]
     :!['admin','superadmin'].includes(req.user.role)?req.user.branch_ids:[])]);
  /* RECEIVE / purchase PAID = cash actually moved in range, from the
     single ledger on entry_date. SUM(invoices.payment) by sale_date
     counted a later due collection on the sale day (and again as a
     collection); same for supplier payment vs purchase_date. */
  const cashRecv=await one(`SELECT COALESCE(SUM(amount),0) total
   FROM cash_ledger WHERE type IN ('sale','collection','exchange_payment',
    'sale_return','exchange_refund','invoice_delete','invoice_restore',
    'collection_delete','sale_return_delete')
   AND entry_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,
   [from,to,...invScope.params]);
  const cashPaid=await one(`SELECT COALESCE(-SUM(amount),0) total
   FROM cash_ledger WHERE type IN ('purchase','supplier_payment',
    'purchase_delete','purchase_return','supplier_payment_delete',
    'supplier_refund')
   AND entry_date BETWEEN ? AND ? AND ${invScope.sql}${sPred('created_by')}`,
   [from,to,...invScope.params]);
  const costOk=canSeeCost(req.user);
  const profit=costOk?taka(cents(sales.profit)-cents(damage.total)):0;
  if(!costOk&&stock){stock.value=0;stock.branch_value=0;stock.warehouse_value=0;stock.total_value=0;}
  // Dashboard card permissions: unselected card data is not sent.
  const dc=k=>dashCard(req.user,k);
  if(stock){
   if(!dc('stockqty')){stock.qty=0;stock.branch_qty=0;stock.warehouse_qty=0;stock.total_qty=0;}
   if(!dc('stockvalue')){stock.value=0;stock.branch_value=0;stock.warehouse_value=0;stock.total_value=0;}
   if(!dc('totalproduct'))stock.products=0;
   if(!dc('stockwarning'))stock.warnings=0;}
  for(const b of branches){
   if(!dc('sales'))b.today_sales=0;
   if(!dc('invoice'))b.today_invoices=0;}
  return{from,to,
   today:{sales:dc('sales')?Number(sales.sales):0,
    gross_sales:dc('sales')?sales.gross_sales:0,
    return_sales:(dc('return')||dc('sales'))?sales.return_sales:0,
    exchange_diff:dc('sales')?sales.exchange_diff:0,
    vat:dc('sales')?sales.vat:0,transport:dc('sales')?sales.transport:0,
    points:0,
    received:dc('receive')?Number(cashRecv.total):0,
    invoice_payment:dc('receive')?Number(sales.received):0,
    due:dc('duecollection')?Number(sales.due):0,
    invoices:dc('invoice')?Number(sales.invoices):0,
    expenses:dc('expense')?Number(expense.total):0,
    profit:dc('profit')?profit:0,
    purchase:dc('purchase')?Number(purchase.total):0,
    purchase_paid:dc('supplierpayment')?Number(cashPaid.total):0,
    sold_qty:dc('soldqty')?Number(sold.qty):0,
    due_collection:dc('duecollection')?Number(collection.total):0,
    supplier_payment:dc('supplierpayment')?Number(supplierPay.total):0,
    advance_payment:dc('advance')?Number(advancePay.total):0,
    return_amount:dc('return')?sales.return_sales:0,
    cash_flow:dc('cashflow')?Number(cash.flow_net):0,
    balance:(dc('cashflow')||dc('closing'))?Number(cash.net):0},
   stock,branches};});
};
