'use strict';
/* Full server-side aggregates for bootstrap `totals`.
   Detail lists stay LIMIT 200 for display, but every card/footer total
   must sum ALL matching rows. These queries therefore have NO LIMIT:
   SQL SUM/COUNT over every row, grouped by the dimensions the UI
   filters on (date x branch x party/user/category/product), so the
   frontend can total any date range / branch / party synchronously
   without deriving totals from the limited detail rows.
   Cash comes from the single cash_ledger grouped by entry_date/type:
   a collection / supplier payment is ONE ledger row on its actual
   payment date, so receive / supplier payment / cash flow / statement
   / day closing all count it once, on that date — never again via the
   invoice/purchase `payment` column (which later collections raise).
   Return/exchange semantics (gross-minus-events, never backdated):
   totals.sales = GROSS original sale by sale_date + seller
   (completed AND returned invoices; current totals minus cumulative
   exchange diffs from Exchange audit-meta, so gross is pre-exchange);
   totals.returns = full return by return_date + returner, subtract;
   totals.exchanges = net exchange diff by exchange_date + exchanger,
   add. Net sales in a range = sales - returns + exchanges.diff;
   profit/vat/transport/points follow the same three legs. */
const D=col=>`DATE_FORMAT(${col},'%Y-%m-%d')`;
function totalsQueries(sc){
 const S=col=>sc(col);
 return{
  sales:[`SELECT ${D('i.sale_date')} date,i.branch_id,i.customer_id,i.customer_name customer,
    i.created_by user_id,
    COALESCE(u.full_name,u.username,'') user,COUNT(*) count,
    COALESCE(SUM(i.subtotal-COALESCE(ex.subtotal_diff,0)),0) line_total,
    COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0) total_bill,
    COALESCE(SUM(i.payment),0) payment,COALESCE(SUM(i.due),0) due,
    COALESCE(SUM(i.payment-COALESCE((SELECT SUM(ip.amount)
      FROM invoice_payments ip WHERE ip.invoice_id=i.id),0)),0)
     initial_payment,
    COALESCE(SUM(i.discount-COALESCE(ex.discount_diff,0)),0) discount,
    COALESCE(SUM(i.transport-COALESCE(ex.transport_diff,0)),0) transport,
    COALESCE(SUM(i.vat-COALESCE(ex.vat_diff,0)),0) vat,
    COALESCE(SUM(i.cost_total-COALESCE(ex.cost_diff,0)),0) cost,
    COALESCE(SUM((i.total_bill-COALESCE(ex.diff,0))
      -(i.cost_total-COALESCE(ex.cost_diff,0))),0) profit,
    0 points,
    0 points_used,
    COALESCE((SELECT SUM(CASE WHEN i2.status='returned' THEN ii.qty
       ELSE ii.qty-ii.returned_qty END)
      FROM invoice_items ii
      JOIN invoices i2 ON i2.id=ii.invoice_id
      WHERE i2.status IN ('completed','returned')
       AND i2.sale_date=i.sale_date
       AND i2.branch_id=i.branch_id
       AND i2.customer_name=i.customer_name
       AND COALESCE(i2.created_by,0)=COALESCE(i.created_by,0)),0) qty
   FROM invoices i LEFT JOIN users u ON u.id=i.created_by
   LEFT JOIN (SELECT
     CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.subtotal_diff')) AS DECIMAL(14,2))) subtotal_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.discount_diff')) AS DECIMAL(14,2))) discount_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.vat_diff')) AS DECIMAL(14,2))) vat_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.transport_diff')) AS DECIMAL(14,2))) transport_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.cost_diff')) AS DECIMAL(14,2))) cost_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.points_diff')) AS DECIMAL(14,2))) points_diff
    FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
    GROUP BY invoice_id) ex ON ex.invoice_id=i.id
   WHERE i.status IN ('completed','returned') AND ${S('i.branch_id').sql}
   GROUP BY i.sale_date,i.branch_id,i.customer_id,i.customer_name,i.created_by,u.full_name,u.username`,
   S('i.branch_id').params],
  returns:[`SELECT ${D('i.return_date')} date,${D('i.sale_date')} sale_date,
    i.branch_id,i.customer_id,i.customer_name customer,
    i.returned_by user_id,
    COALESCE(u.full_name,u.username,'') user,COUNT(*) count,
    COALESCE(SUM(i.subtotal),0) line_total,
    COALESCE(SUM(i.total_bill),0) total_bill,
    COALESCE(SUM(i.returned_amount),0) returned_amount,
    COALESCE(SUM(i.payment),0) payment,COALESCE(SUM(i.due),0) due,
    COALESCE(SUM(i.discount),0) discount,
    COALESCE(SUM(i.transport),0) transport,COALESCE(SUM(i.vat),0) vat,
    COALESCE(SUM(i.cost_total),0) cost,
    COALESCE(SUM(i.total_bill-i.cost_total),0) profit,
    0 points,
    0 points_used,
    COALESCE((SELECT SUM(ii.qty) FROM invoice_items ii
      JOIN invoices i2 ON i2.id=ii.invoice_id
      WHERE i2.status='returned' AND i2.return_date=i.return_date
       AND i2.sale_date=i.sale_date AND i2.branch_id=i.branch_id
       AND i2.customer_name=i.customer_name
       AND COALESCE(i2.returned_by,0)=COALESCE(i.returned_by,0)),0) qty
   FROM invoices i LEFT JOIN users u ON u.id=i.returned_by
   WHERE i.status='returned' AND ${S('i.branch_id').sql}
   GROUP BY i.return_date,i.sale_date,i.branch_id,i.customer_id,i.customer_name,
    i.returned_by,u.full_name,u.username`,S('i.branch_id').params],
  /* Exchange net diff by exchange_date + exchanger: exact audit-meta
     events, plus legacy cash-settled exchanges (ledger only, no meta
     event that day) at their cash diff. Legacy due-settled diffs were
     never persisted and cannot be reconstructed. */
  exchanges:[`SELECT date,branch_id,customer_id,customer,user_id,user,
    COUNT(*) count,COALESCE(SUM(diff),0) diff,
    COALESCE(SUM(diff),0) total_bill,
    COALESCE(SUM(cash_diff),0) cash_diff,
    COALESCE(SUM(returned_value),0) returned_value,
    COALESCE(SUM(new_value),0) new_value,
    COALESCE(SUM(vat_diff),0) vat,COALESCE(SUM(vat_diff),0) vat_diff,
    COALESCE(SUM(transport_diff),0) transport,
    COALESCE(SUM(transport_diff),0) transport_diff,
    COALESCE(SUM(cost_diff),0) cost,COALESCE(SUM(cost_diff),0) cost_diff,
    COALESCE(SUM(profit_diff),0) profit,
    COALESCE(SUM(profit_diff),0) profit_diff,
    0 points,
    0 points_diff,
    COALESCE(SUM(qty_diff),0) qty
   FROM (
    SELECT JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) date,
     l.branch_id,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.customer_id')) AS UNSIGNED) customer_id,
     JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.customer_name')) customer,
     l.user_id,COALESCE(u.full_name,u.username,'') user,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2)) diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.cash_diff')) AS DECIMAL(14,2)) cash_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.returned_value')) AS DECIMAL(14,2)) returned_value,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.new_value')) AS DECIMAL(14,2)) new_value,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.vat_diff')) AS DECIMAL(14,2)) vat_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.transport_diff')) AS DECIMAL(14,2)) transport_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.cost_diff')) AS DECIMAL(14,2)) cost_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.profit_diff')) AS DECIMAL(14,2)) profit_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.points_diff')) AS DECIMAL(14,2)) points_diff,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.qty_diff')) AS DECIMAL(14,3)) qty_diff
    FROM activity_logs l LEFT JOIN users u ON u.id=l.user_id
    JOIN invoices inv ON inv.id=
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
     AND inv.status IN ('completed','returned')
    WHERE l.action='Exchange' AND l.meta IS NOT NULL
     AND ${S('l.branch_id').sql}
    UNION ALL
    SELECT ${D('cl.entry_date')} date,cl.branch_id,i.customer_id,
     i.customer_name customer,cl.created_by user_id,
     COALESCE(u2.full_name,u2.username,'') user,
     cl.amount diff,cl.amount cash_diff,0 returned_value,0 new_value,
     0 vat_diff,0 transport_diff,0 cost_diff,cl.amount profit_diff,
     0 points_diff,0 qty_diff
    FROM cash_ledger cl JOIN invoices i ON i.id=cl.ref_id
    LEFT JOIN users u2 ON u2.id=cl.created_by
    WHERE cl.ref_type='invoice' AND i.status IN ('completed','returned')
     AND cl.type IN ('exchange_payment','exchange_refund')
     AND ${S('cl.branch_id').sql}
     AND NOT EXISTS (SELECT 1 FROM activity_logs l2
      WHERE l2.action='Exchange' AND l2.meta IS NOT NULL
       AND CAST(JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.invoice_id')) AS UNSIGNED)=cl.ref_id
       AND JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.exchange_date'))
        =DATE_FORMAT(cl.entry_date,'%Y-%m-%d'))
   ) ev GROUP BY date,branch_id,customer_id,customer,user_id,user`,
   [...S('l.branch_id').params,...S('cl.branch_id').params]],
  purchases:[`SELECT ${D('p.purchase_date')} date,p.branch_id,p.supplier_id,p.created_by user_id,
    COALESCE(p.supplier_name,'') supplier,
    COALESCE(u.full_name,u.username,'') user,COUNT(*) count,
    COALESCE(SUM(p.subtotal),0) line_total,
    COALESCE(SUM(p.total_amount),0) total_bill,
    COALESCE(SUM(p.payment),0) payment,COALESCE(SUM(p.due),0) due,
    COALESCE(SUM(COALESCE((SELECT -SUM(l.amount) FROM cash_ledger l
      WHERE l.ref_type='purchase' AND l.ref_id=p.id AND l.type='purchase'),0)),0)
     initial_payment,
    COALESCE(SUM(p.discount),0) discount,
    COALESCE(SUM(p.transport),0) transport,COALESCE(SUM(p.vat),0) vat,
    COALESCE((SELECT SUM(pi.sell_price*pi.qty) FROM purchase_items pi
      JOIN purchases p2 ON p2.id=pi.purchase_id
      WHERE p2.status='completed' AND p2.purchase_date=p.purchase_date
       AND p2.branch_id=p.branch_id
       AND COALESCE(p2.supplier_name,'')=COALESCE(p.supplier_name,'')
       AND COALESCE(p2.created_by,0)=COALESCE(p.created_by,0)),0) sell_total
   FROM purchases p LEFT JOIN users u ON u.id=p.created_by
   WHERE p.status='completed' AND ${S('p.branch_id').sql}
   GROUP BY p.purchase_date,p.branch_id,p.supplier_id,p.supplier_name,p.created_by,
    u.full_name,u.username`,S('p.branch_id').params],
  collections:[`SELECT ${D('c.collection_date')} date,c.branch_id,c.customer_id,c.created_by user_id,
    cu.name customer,'Due Collection' category,
    COALESCE(a.name,'Cash') account,
    COALESCE(u.full_name,u.username,'') user,
    COUNT(*) count,COALESCE(SUM(c.amount),0) amount
   FROM collections c JOIN customers cu ON cu.id=c.customer_id
   LEFT JOIN accounts a ON a.id=c.account_id
   LEFT JOIN users u ON u.id=c.created_by
   WHERE ${S('c.branch_id').sql}
   GROUP BY c.collection_date,c.branch_id,c.customer_id,cu.name,a.name,
    c.created_by,u.full_name,u.username`,S('c.branch_id').params],
  pay_channels:[`SELECT ${D('i.sale_date')} date,i.branch_id,
    i.account_id,COALESCE(a.name,'Cash') account,COUNT(*) count,
    COALESCE(SUM(i.total_bill),0) sales_amount,
    COALESCE(SUM(i.payment-COALESCE((SELECT SUM(ip.amount)
      FROM invoice_payments ip WHERE ip.invoice_id=i.id),0)),0)
     sale_payment
   FROM invoices i LEFT JOIN accounts a ON a.id=i.account_id
   WHERE i.status='completed' AND ${S('i.branch_id').sql}
   GROUP BY i.sale_date,i.branch_id,i.account_id,a.name`,
   S('i.branch_id').params],
  expenses:[`SELECT ${D('e.expense_date')} date,e.branch_id,e.created_by user_id,
    COALESCE(e.category,'') category,COALESCE(e.subcategory,'') subcategory,
    COALESCE(a.name,'Cash') account,COUNT(*) count,
    COALESCE(SUM(e.amount),0) amount
   FROM expenses e LEFT JOIN accounts a ON a.id=e.account_id
   WHERE e.status='active' AND ${S('e.branch_id').sql}
   GROUP BY e.expense_date,e.branch_id,e.created_by,e.category,e.subcategory,a.name`,
   S('e.branch_id').params],
  supplier_payments:[`SELECT ${D('sp.payment_date')} date,sp.branch_id,sp.supplier_id,sp.created_by user_id,
    s.company_name supplier,COALESCE(a.name,'Cash') account,
    COUNT(*) count,COALESCE(SUM(sp.amount),0) amount
   FROM supplier_payments sp JOIN suppliers s ON s.id=sp.supplier_id
   LEFT JOIN accounts a ON a.id=sp.account_id
   WHERE ${S('sp.branch_id').sql}
   GROUP BY sp.payment_date,sp.branch_id,sp.supplier_id,sp.created_by,s.company_name,a.name`,
   S('sp.branch_id').params],
  damages:[`SELECT ${D('d.damage_date')} date,d.branch_id,d.product_id,d.created_by user_id,
    p.name product,COUNT(*) count,COALESCE(SUM(d.qty),0) qty,
    COALESCE(SUM(d.loss_amount),0) loss
   FROM product_damage d JOIN products p ON p.id=d.product_id
   WHERE ${S('d.branch_id').sql}
   GROUP BY d.damage_date,d.branch_id,d.product_id,d.created_by,p.name`,S('d.branch_id').params],
  /* One row per day/branch/account/ledger-type over ALL ledger rows.
     Global (branch_id NULL) rows included like dashboard ledger_daily. */
  cash:[`SELECT ${D('l.entry_date')} date,l.branch_id,l.created_by user_id,
    COALESCE(a.name,'Cash') account,l.type,COUNT(*) count,
    COALESCE(SUM(CASE WHEN l.amount>0 THEN l.amount END),0) credit,
    COALESCE(SUM(CASE WHEN l.amount<0 THEN -l.amount END),0) debit,
    COALESCE(SUM(l.amount),0) net
   FROM cash_ledger l LEFT JOIN accounts a ON a.id=l.account_id
   WHERE l.type NOT IN ('advance_booking','advance_refund')
    AND (l.branch_id IS NULL OR ${S('l.branch_id').sql})
   GROUP BY l.entry_date,l.branch_id,l.created_by,a.name,l.type`,S('l.branch_id').params],
  sale_items:[`SELECT ${D('i.sale_date')} date,i.branch_id,ii.product_id,i.created_by user_id,
    ii.product_name product,COALESCE(p.barcode,'') code,
    COALESCE(p.group_name,'General') group_name,COALESCE(p.unit,'Pcs') unit,
    i.customer_name customer,COUNT(DISTINCT i.id) invoices,
    COALESCE(SUM(ii.qty-ii.returned_qty),0) qty,
    COALESCE(SUM(ii.qty),0) gross_qty,
    COALESCE(SUM(ii.returned_qty),0) returned_qty,
    COALESCE(SUM(ii.qty-ii.returned_qty),0) net_qty,
    COALESCE(SUM(ii.price*(ii.qty-ii.returned_qty)),0) line_net,
    COALESCE(SUM(ii.discount*(ii.qty-ii.returned_qty)),0) item_discount,
    COALESCE(SUM(COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)
      *(ii.qty-ii.returned_qty)),0) buy_total,
    COALESCE(SUM(ii.price*ii.qty),0) gross_line_net,
    COALESCE(SUM(ii.rate),0) rate_sum,COUNT(*) lines
   FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
   LEFT JOIN products p ON p.id=ii.product_id
   WHERE i.status IN ('completed','returned') AND ${S('i.branch_id').sql}
   GROUP BY i.sale_date,i.branch_id,ii.product_id,i.created_by,ii.product_name,p.barcode,
    p.group_name,p.unit,i.customer_name`,S('i.branch_id').params],
  return_items:[`SELECT ${D('i.return_date')} date,i.branch_id,ii.product_id,
    ii.product_name product,COALESCE(p.barcode,'') code,
    COALESCE(p.group_name,'General') group_name,COALESCE(p.unit,'Pcs') unit,
    i.returned_by user_id,
    i.customer_name customer,COUNT(DISTINCT i.id) invoices,
    COALESCE(SUM(ii.qty),0) qty,
    COALESCE(SUM(ii.price*ii.qty),0) line_net,
    COALESCE(SUM(COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)*ii.qty),0) buy_total
   FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
   LEFT JOIN products p ON p.id=ii.product_id
   WHERE i.status='returned' AND ${S('i.branch_id').sql}
   GROUP BY i.return_date,i.branch_id,ii.product_id,ii.product_name,p.barcode,
    p.group_name,p.unit,i.returned_by,i.customer_name`,S('i.branch_id').params],
  purchase_items:[`SELECT ${D('p.purchase_date')} date,p.branch_id,p.created_by user_id,
    pi.product_id,pi.product_name product,COALESCE(pr.barcode,'') code,
    COALESCE(pr.group_name,'General') group_name,
    COALESCE(pr.unit,'Pcs') unit,p.supplier_id,p.warehouse_id,
    COALESCE(p.supplier_name,'') supplier,COUNT(DISTINCT p.id) invoices,
    COALESCE(SUM(pi.qty),0) qty,
    COALESCE(SUM(pi.returned_qty),0) returned_qty,
    COALESCE(SUM(pi.buy_price*pi.qty),0) buy_total,
    COALESCE(SUM(pi.sell_price*pi.qty),0) sell_total
   FROM purchase_items pi JOIN purchases p ON p.id=pi.purchase_id
   LEFT JOIN products pr ON pr.id=pi.product_id
   WHERE p.status IN ('completed','returned') AND ${S('p.branch_id').sql}
   GROUP BY p.purchase_date,p.branch_id,p.created_by,pi.product_id,pi.product_name,pr.barcode,
    pr.group_name,pr.unit,p.supplier_id,p.warehouse_id,
    p.supplier_name`,S('p.branch_id').params],
  /* Purchase returns by actual return date (cumulative returned_qty
     on the purchase line; latest return date carries the total). */
  purchase_return_items:[`SELECT ${D('p.return_date')} date,p.branch_id,p.created_by user_id,
    pi.product_id,pi.product_name product,COALESCE(pr.barcode,'') code,
    p.supplier_id,p.warehouse_id,COALESCE(p.supplier_name,'') supplier,
    COUNT(DISTINCT p.id) invoices,
    COALESCE(SUM(pi.returned_qty),0) qty
   FROM purchase_items pi JOIN purchases p ON p.id=pi.purchase_id
   LEFT JOIN products pr ON pr.id=pi.product_id
   WHERE p.status IN ('completed','returned') AND p.return_date IS NOT NULL
    AND pi.returned_qty>0 AND ${S('p.branch_id').sql}
   GROUP BY p.return_date,p.branch_id,p.created_by,pi.product_id,pi.product_name,pr.barcode,
    p.supplier_id,p.warehouse_id,p.supplier_name`,S('p.branch_id').params],
  /* Exchange item legs by actual exchange date; invoice_date lets the
     UI move new items out of gross sales on the original sale date. */
  exchange_items:[`SELECT date,invoice_date,branch_id,product_id,product,user_id,
    kind,COALESCE(SUM(qty),0) qty FROM (
    SELECT JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) date,
     JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.sale_date')) invoice_date,
     l.branch_id,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.product_id')) AS UNSIGNED) product_id,
     JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.product_name')) product,
     l.user_id,'returned' kind,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.qty')) AS DECIMAL(14,3)) qty
    FROM activity_logs l
    JOIN JSON_TABLE(l.meta,'$.returned_items[*]'
      COLUMNS(item JSON PATH '$')) jt
    JOIN invoices inv ON inv.id=
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
     AND inv.status IN ('completed','returned')
    WHERE l.action='Exchange' AND l.meta IS NOT NULL
     AND ${S('l.branch_id').sql}
    UNION ALL
    SELECT JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')),
     JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.sale_date')),
     l.branch_id,
     CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.product_id')) AS UNSIGNED),
     JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.product_name')),
     l.user_id,'new',
     CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.qty')) AS DECIMAL(14,3))
    FROM activity_logs l
    JOIN JSON_TABLE(l.meta,'$.new_items[*]'
      COLUMNS(item JSON PATH '$')) jt
    JOIN invoices inv ON inv.id=
     CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
     AND inv.status IN ('completed','returned')
    WHERE l.action='Exchange' AND l.meta IS NOT NULL
     AND ${S('l.branch_id').sql}
   ) e GROUP BY date,invoice_date,branch_id,product_id,product,user_id,kind`,
   [...S('l.branch_id').params,...S('l.branch_id').params]],
  /* Deleted invoice amount by deletion date (initial invoice/due
     invoice delete only; permanent delete of the same invoice is not
     counted again). Dashboard card + Deleted Reports total. */
  deleted_invoices:[`SELECT ${D('d.deleted_at')} date,d.branch_id,d.deleted_by user_id,
    COUNT(*) count,COALESCE(SUM(d.amount),0) amount,
    COALESCE(SUM(d.due_amount),0) due
   FROM deleted_reports d
   WHERE d.record_type IN ('invoice','due_invoice')
    AND ${S('d.branch_id').sql}
   GROUP BY DATE(d.deleted_at),d.branch_id,d.deleted_by`,S('d.branch_id').params],
  /* Income Report: every cash-in source from the single ledger, signed
     so refunds/reversals net against their own head — a collection is
     counted once (ledger), never again via invoice payment. Advance
     booking cash is isolated and excluded; transfers/opening are not
     income. Category = income head shown in the report filter. */
  income:[`SELECT ${D('l.entry_date')} date,l.branch_id,l.created_by user_id,
    CASE l.type WHEN 'sale' THEN 'Sale'
     WHEN 'collection' THEN 'Due Collection'
     WHEN 'collection_delete' THEN 'Due Collection'
     WHEN 'invoice_delete' THEN 'Sale'
     WHEN 'invoice_restore' THEN 'Sale'
     WHEN 'supplier_refund' THEN 'Supplier Refund'
     WHEN 'sale_return_delete' THEN 'Sales Return Refund'
     WHEN 'exchange_payment' THEN 'Exchange'
     WHEN 'exchange_refund' THEN 'Exchange'
     WHEN 'sale_return' THEN 'Sales Return Refund'
     WHEN 'purchase_return' THEN 'Purchase Return'
     ELSE l.type END category,
    COALESCE(a.name,'Cash') account,COUNT(*) count,
    COALESCE(SUM(l.amount),0) amount
   FROM cash_ledger l LEFT JOIN accounts a ON a.id=l.account_id
   WHERE l.type IN ('sale','collection','collection_delete',
     'invoice_delete','invoice_restore','exchange_payment','exchange_refund',
     'sale_return','sale_return_delete','purchase_return','supplier_refund')
    AND (l.branch_id IS NULL OR ${S('l.branch_id').sql})
   GROUP BY l.entry_date,l.branch_id,l.created_by,category,a.name`,S('l.branch_id').params],
  /* Stock movements the purchase/sale legs miss: transfer in (received
     qty at destination branch), transfer out (dispatched qty from
     source branch; warehouse legs are not branch stock) and manual
     stock update delta (signed). Opening + in - out = Closing. */
  stock_movements:[`SELECT date,branch_id,product,kind,
    COALESCE(SUM(qty),0) qty FROM (
    SELECT COALESCE(t.transfer_date,DATE(t.created_at)) date,
     t.to_branch_id branch_id,p.name product,'transfer_in' kind,
     COALESCE(i.received_qty,i.qty) qty
    FROM stock_transfer_items i JOIN stock_transfers t ON t.id=i.transfer_id
    JOIN products p ON p.id=i.product_id
    WHERE t.status IN ('received','completed') AND t.to_warehouse_id IS NULL
     AND ${S('t.to_branch_id').sql}
    UNION ALL
    SELECT COALESCE(t.transfer_date,DATE(t.created_at)),
     t.from_branch_id,p.name,'transfer_out',i.qty
    FROM stock_transfer_items i JOIN stock_transfers t ON t.id=i.transfer_id
    JOIN products p ON p.id=i.product_id
    WHERE t.status IN ('in_transit','received','completed')
     AND t.from_warehouse_id IS NULL AND ${S('t.from_branch_id').sql}
    UNION ALL
    SELECT DATE(su.created_at),su.branch_id,p.name,'manual',su.qty_added
    FROM stock_updates su JOIN products p ON p.id=su.product_id
    WHERE ${S('su.branch_id').sql}
   ) m GROUP BY date,branch_id,product,kind`,
   [...S('t.to_branch_id').params,...S('t.from_branch_id').params,
    ...S('su.branch_id').params]],
  /* Outstanding due over ALL completed invoices/purchases, per party
     and branch; opening due is global and travels on the party row. */
  customer_due:[`SELECT customer_id,customer,branch_id,COUNT(*) count,
    COALESCE(SUM(due),0) due,COALESCE(SUM(total_bill),0) total_bill,
    COALESCE(SUM(payment),0) payment,COALESCE(SUM(line_total),0) line_total,
    COALESCE(SUM(opening_due),0) opening_due FROM (
    SELECT i.customer_id,i.customer_name customer,i.branch_id,i.due,
     i.total_bill,i.payment,i.subtotal line_total,0 opening_due
    FROM invoices i WHERE i.status='completed' AND ${S('i.branch_id').sql}
    UNION ALL
    SELECT c.id,c.name,c.branch_id,c.opening_due,0,0,0,c.opening_due
    FROM customers c WHERE c.status='active' AND c.opening_due<>0
     AND (c.branch_id IS NULL OR ${S('c.branch_id').sql})
   ) d GROUP BY customer_id,customer,branch_id`,
   [...S('i.branch_id').params,...S('c.branch_id').params]],
  supplier_due:[`SELECT supplier_id,supplier,branch_id,COUNT(*) count,
    COALESCE(SUM(due),0) due,COALESCE(SUM(total_bill),0) total_bill,
    COALESCE(SUM(payment),0) payment,COALESCE(SUM(line_total),0) line_total,
    COALESCE(SUM(opening_due),0) opening_due FROM (
    SELECT p.supplier_id,COALESCE(p.supplier_name,'') supplier,p.branch_id,
     p.due,p.total_amount total_bill,p.payment,p.subtotal line_total,
     0 opening_due
    FROM purchases p WHERE p.status='completed' AND ${S('p.branch_id').sql}
    UNION ALL
    SELECT s.id,s.company_name,s.branch_id,s.opening_due,0,0,0,s.opening_due
    FROM suppliers s WHERE s.status='active' AND s.opening_due<>0
     AND (s.branch_id IS NULL OR ${S('s.branch_id').sql})
   ) d GROUP BY supplier_id,supplier,branch_id`,
   [...S('p.branch_id').params,...S('s.branch_id').params]],
  advance_bookings:[`SELECT ${D('ab.created_at')} date,ab.branch_id,ab.created_by user_id,
    ab.status,COUNT(*) count,COALESCE(SUM(ab.total),0) total,
    COALESCE(SUM(ab.advance),0) advance,COALESCE(SUM(ab.due),0) due,
    COALESCE(SUM(CASE WHEN ab.status='booked' THEN ab.advance END),0)
     active_advance,
    COALESCE(SUM(CASE WHEN ab.status='booked' THEN ab.total END),0)
     active_total
   FROM advance_bookings ab WHERE ${S('ab.branch_id').sql}
   GROUP BY DATE(ab.created_at),ab.branch_id,ab.created_by,ab.status`,
   S('ab.branch_id').params],
  /* Booking cash report lines: advance held (active only in
     active_advance), cancel refund and converted-invoice return as
     separate lines with invoice number. Cancelled/converted never
     count in the active total. */
  booking_cash:[`SELECT date,branch_id,booking_no,user_id,customer,kind,status,
    invoice_no,COUNT(*) count,COALESCE(SUM(amount),0) amount,
    COALESCE(SUM(active_amount),0) active_amount FROM (
    SELECT ${D('ab.created_at')} date,ab.branch_id,ab.booking_no,ab.created_by user_id,
     ab.customer_name customer,'advance' kind,ab.status,
     COALESCE(i.invoice_no,'') invoice_no,ab.advance amount,
     CASE WHEN ab.status='booked' THEN ab.advance ELSE 0 END active_amount
    FROM advance_bookings ab LEFT JOIN invoices i ON i.id=ab.invoice_id
    WHERE ${S('ab.branch_id').sql}
    UNION ALL
    SELECT ${D('ab.updated_at')},ab.branch_id,ab.booking_no,ab.created_by,
     ab.customer_name,'refund',ab.status,'',-ab.advance,0
    FROM advance_bookings ab
    WHERE ab.status='cancelled' AND ${S('ab.branch_id').sql}
    UNION ALL
    SELECT ${D('i.return_date')},ab.branch_id,ab.booking_no,i.returned_by,
     ab.customer_name,'return',ab.status,i.invoice_no,-i.payment,0
    FROM advance_bookings ab JOIN invoices i ON i.id=ab.invoice_id
    WHERE i.status='returned' AND ${S('ab.branch_id').sql}
   ) bc GROUP BY date,branch_id,booking_no,user_id,customer,kind,status,invoice_no`,
   [...S('ab.branch_id').params,...S('ab.branch_id').params,
    ...S('ab.branch_id').params]],
  /* Supplier refund/advance money: Supplier category, separate from
     POS sale/income. */
  supplier_refunds:[`SELECT ${D('l.entry_date')} date,l.branch_id,l.created_by user_id,
    p.supplier_id,COALESCE(p.supplier_name,'') supplier,
    'Supplier' category,l.type,COUNT(*) count,
    COALESCE(SUM(l.amount),0) amount
   FROM cash_ledger l JOIN purchases p ON p.id=l.ref_id
   WHERE l.ref_type='purchase'
    AND l.type IN ('purchase_return','supplier_refund')
    AND ${S('l.branch_id').sql}
   GROUP BY l.entry_date,l.branch_id,l.created_by,p.supplier_id,p.supplier_name,l.type`,
   S('l.branch_id').params],
  employees:[`SELECT e.branch_id,e.status,
    COALESCE(e.department,'') department,COUNT(*) count,
    COALESCE(SUM(e.salary),0) salary
   FROM employees e WHERE ${S('e.branch_id').sql}
   GROUP BY e.branch_id,e.status,e.department`,S('e.branch_id').params],
  attendance:[`SELECT ${D('a.att_date')} date,a.branch_id,
    a.employee_id,e.name employee,a.status,COUNT(*) count,
    COALESCE(SUM(a.overtime_minutes),0) overtime_minutes,
    COALESCE(SUM(a.working_minutes),0) working_minutes
   FROM employee_attendance a JOIN employees e ON e.id=a.employee_id
   WHERE ${S('a.branch_id').sql}
   GROUP BY a.att_date,a.branch_id,a.employee_id,e.name,a.status`,
   S('a.branch_id').params],
  salary_payments:[`SELECT ${D('sp.payment_date')} date,sp.branch_id,
    sp.employee_id,e.name employee,sp.month_label month,
    COUNT(*) count,COALESCE(SUM(sp.amount),0) amount
   FROM salary_payments sp JOIN employees e ON e.id=sp.employee_id
   WHERE ${S('sp.branch_id').sql}
   GROUP BY sp.payment_date,sp.branch_id,sp.employee_id,e.name,
    sp.month_label`,S('sp.branch_id').params],
  payrolls:[`SELECT p.branch_id,p.month_label month,p.cycle,p.status,
    COUNT(*) count,COALESCE(SUM(p.total_gross),0) gross,
    COALESCE(SUM(p.total_additions),0) additions,
    COALESCE(SUM(p.total_deductions),0) deductions,
    COALESCE(SUM(p.total_net),0) net,
    COALESCE(SUM(p.total_paid),0) paid
   FROM payrolls p WHERE ${S('p.branch_id').sql}
   GROUP BY p.branch_id,p.month_label,p.cycle,p.status`,
   S('p.branch_id').params],
  payroll_items:[`SELECT i.branch_id,i.payroll_id,i.status,
    COUNT(*) count,COALESCE(SUM(i.gross),0) gross,
    COALESCE(SUM(i.additions),0) additions,
    COALESCE(SUM(i.deductions),0) deductions,
    COALESCE(SUM(i.net),0) net,COALESCE(SUM(i.paid_amount),0) paid,
    COALESCE(SUM(i.present_days),0) present,
    COALESCE(SUM(i.late_days),0) late,
    COALESCE(SUM(i.absent_days),0) absent,
    COALESCE(SUM(i.leave_days),0) leave_days,
    COALESCE(SUM(i.overtime_hours),0) overtime
   FROM payroll_items i WHERE ${S('i.branch_id').sql}
   GROUP BY i.branch_id,i.payroll_id,i.status`,S('i.branch_id').params],
  employee_advances:[`SELECT a.branch_id,a.employee_id,e.name employee,
    a.status,COUNT(*) count,COALESCE(SUM(a.amount),0) amount,
    COALESCE(SUM(a.paid_amount),0) paid,
    COALESCE(SUM(a.amount-a.paid_amount),0) balance
   FROM employee_advances a JOIN employees e ON e.id=a.employee_id
   WHERE ${S('a.branch_id').sql}
   GROUP BY a.branch_id,a.employee_id,e.name,a.status`,
   S('a.branch_id').params]};}
module.exports={totalsQueries};
