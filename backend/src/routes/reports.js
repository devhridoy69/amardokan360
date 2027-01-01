'use strict';
const {dhakaToday}=require('../dhaka-date');
const {q,one}=require('../db');
const {requireAuth,requirePerm,resolveBranch,branchScope,entityScope}=require('../middleware');
const {id,like,paging,pageOut,dateRange,audit,clean,bad,forbidden,conflict}=require('../helpers');
const {can}=require('../permissions');
const {checkPassword}=require('../auth');
const {cents,taka}=require('../money');
// Cost strict: admin/manager, purchase(-list) view, newproduct
// create/edit, or salesprofit view only.
const canSeeCost=u=>u.role==='superadmin'||can(u,'costprice','view');
const maskCost=(req,rows,keys)=>{if(!canSeeCost(req.user))
 for(const r of [].concat(rows||[]))for(const k of keys)if(k in r)r[k]=0;
 return rows;};
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 const invWhere=(req,alias='i')=>{
  resolveBranch(req,req.query.branch_id);
  const scope=branchScope(req,`${alias}.branch_id`);
  const{from,to}=dateRange(req.query);
  const where=[`${alias}.status='completed'`,`${alias}.sale_date BETWEEN ? AND ?`,scope.sql];
  const args=[from,to,...scope.params];
  if(id(req.query.user_id)){where.push(`${alias}.created_by=?`);args.push(id(req.query.user_id));}
  if(id(req.query.customer_id)){where.push(`${alias}.customer_id=?`);args.push(id(req.query.customer_id));}
  return{where:where.join(' AND '),args,from,to};};
 // Return/exchange legs for net totals: return by return_date +
 // returner, exchange diff by exchange_date + exchanger. User filter
 // attributes each leg to its actor; customer/branch filters apply.
 const netLegs=async(req,from,to)=>{
  const scope=branchScope(req,'i.branch_id');
  const rw=[`i.status='returned'`,`i.return_date BETWEEN ? AND ?`,scope.sql];
  const ra=[from,to,...scope.params];
  if(id(req.query.user_id)){rw.push('i.returned_by=?');
   ra.push(id(req.query.user_id));}
  if(id(req.query.customer_id)){rw.push('i.customer_id=?');
   ra.push(id(req.query.customer_id));}
  const ret=await one(`SELECT COUNT(*) invoices,
    COALESCE(SUM(i.total_bill),0) total_bill,
    COALESCE(SUM(i.payment),0) payment,COALESCE(SUM(i.due),0) due,
    COALESCE(SUM(i.discount),0) discount,
    COALESCE(SUM(i.transport),0) transport,COALESCE(SUM(i.vat),0) vat,
    0 points,
    COALESCE(SUM(i.total_bill-i.cost_total),0) profit
   FROM invoices i WHERE ${rw.join(' AND ')}`,ra);
  const es=branchScope(req,'l.branch_id');
  const ew=[`l.action='Exchange'`,`l.meta IS NOT NULL`,
   `JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) BETWEEN ? AND ?`,
   es.sql];const ea=[from,to,...es.params];
  if(id(req.query.user_id)){ew.push('l.user_id=?');
   ea.push(id(req.query.user_id));}
  if(id(req.query.customer_id)){
   ew.push(`CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.customer_id'))
     AS UNSIGNED)=?`);ea.push(id(req.query.customer_id));}
  const exch=await one(`SELECT COUNT(*) exchanges,
    COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.cash_diff'))
     AS DECIMAL(14,2))),0) cash_diff,
    COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.diff'))
     AS DECIMAL(14,2))),0) diff,
    COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.vat_diff'))
     AS DECIMAL(14,2))),0) vat,
    COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.transport_diff'))
     AS DECIMAL(14,2))),0) transport,
    0 points,
    COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.profit_diff'))
     AS DECIMAL(14,2))),0) profit
   FROM activity_logs l
   JOIN invoices inv ON inv.id=
    CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
    AND inv.status IN ('completed','returned')
   WHERE ${ew.join(' AND ')}`,ea);
  // Legacy cash-settled exchange diff (no meta event that day).
  const cs=branchScope(req,'cl.branch_id');
  const cw=[`cl.ref_type='invoice'`,
   `cl.type IN ('exchange_payment','exchange_refund')`,
   `cl.entry_date BETWEEN ? AND ?`,cs.sql,
   `NOT EXISTS (SELECT 1 FROM activity_logs l2
     WHERE l2.action='Exchange' AND l2.meta IS NOT NULL
      AND CAST(JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.invoice_id'))
       AS UNSIGNED)=cl.ref_id
      AND JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.exchange_date'))
       =DATE_FORMAT(cl.entry_date,'%Y-%m-%d'))`];
  const ca=[from,to,...cs.params];
  if(id(req.query.user_id)){cw.push('cl.created_by=?');
   ca.push(id(req.query.user_id));}
  if(id(req.query.customer_id)){cw.push('i.customer_id=?');
   ca.push(id(req.query.customer_id));}
  const legacy=await one(`SELECT COALESCE(SUM(cl.amount),0) diff
   FROM cash_ledger cl JOIN invoices i ON i.id=cl.ref_id
   WHERE i.status IN ('completed','returned') AND ${cw.join(' AND ')}`,ca);
  exch.diff=taka(cents(exch.diff)+cents(legacy.diff));
  exch.cash_diff=taka(cents(exch.cash_diff||0)+cents(legacy.diff));
  exch.profit=taka(cents(exch.profit)+cents(legacy.diff));
  return{ret,exch};};
 app.get('/reports/sales',{preHandler:requirePerm('salesreport','view')},async req=>{
  const{where,args,from,to}=invWhere(req);const p=paging(req.query);
  const rows=await q(`SELECT i.id,i.invoice_no,i.sale_date,i.customer_name,i.customer_mobile,
    b.name branch_name,u.full_name created_by_name,ii.product_name,p.barcode product_code,
    ii.buy_price purchase,ii.qty,ii.returned_qty return_qty,ii.rate,
    ii.buy_price*(ii.qty-ii.returned_qty) total_buy_price,ii.discount*(ii.qty-ii.returned_qty) item_discount,
    ii.price*(ii.qty-ii.returned_qty) line_total,i.discount invoice_discount,i.transport,i.vat,i.total_bill,i.payment,i.due,
    i.total_bill-i.cost_total profit
   FROM invoices i JOIN branches b ON b.id=i.branch_id
   LEFT JOIN users u ON u.id=i.created_by
   JOIN invoice_items ii ON ii.invoice_id=i.id
   LEFT JOIN products p ON p.id=ii.product_id
   WHERE ${where} ORDER BY i.sale_date,i.id LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  // Totals net: gross original sale (completed+returned, pre-exchange,
  // by sale_date/seller) - returns (return_date/returner) + exchange
  // diff (exchange_date/exchanger). Rows stay completed line detail.
  const grossWhere=where.replace(`i.status='completed'`,
   `i.status IN ('completed','returned')`);
  const gross=await one(`SELECT
    COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0) total_bill,
    COALESCE(SUM(i.payment),0) payment,COALESCE(SUM(i.due),0) due,
    COALESCE(SUM(i.discount-COALESCE(ex.discount_diff,0)),0) discount,
    COALESCE(SUM(i.transport-COALESCE(ex.transport_diff,0)),0) transport,
    COALESCE(SUM(i.vat-COALESCE(ex.vat_diff,0)),0) vat,
    0 points,
    COALESCE(SUM((i.total_bill-COALESCE(ex.diff,0))
      -(i.cost_total-COALESCE(ex.cost_diff,0))),0) profit,
    COUNT(*) invoices
   FROM invoices i LEFT JOIN (SELECT
     CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.discount_diff')) AS DECIMAL(14,2))) discount_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.vat_diff')) AS DECIMAL(14,2))) vat_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.transport_diff')) AS DECIMAL(14,2))) transport_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.cost_diff')) AS DECIMAL(14,2))) cost_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.points_diff')) AS DECIMAL(14,2))) points_diff
    FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
    GROUP BY invoice_id) ex ON ex.invoice_id=i.id
   WHERE ${grossWhere}`,args);
  const{ret,exch}=await netLegs(req,from,to);
  const net=(g,r,e)=>taka(cents(g)-cents(r)+cents(e||0));
  const totals={total_bill:net(gross.total_bill,ret.total_bill,exch.diff),
   gross_total_bill:Number(gross.total_bill),
   return_total_bill:Number(ret.total_bill),
   exchange_diff:Number(exch.diff),
   // Gross payment already includes exchange cash settlement and
   // later collections; adding exchange diff again double-counted.
   payment:net(gross.payment,ret.payment,0),
   exchange_cash_diff:Number(exch.cash_diff||0),
   due:Number(gross.due),
   discount:net(gross.discount,ret.discount),
   transport:net(gross.transport,ret.transport,exch.transport),
   vat:net(gross.vat,ret.vat,exch.vat),
   points:0,
   profit:net(gross.profit,ret.profit,exch.profit),
   invoices:Number(gross.invoices),
   returns:Number(ret.invoices),exchanges:Number(exch.exchanges)};
  maskCost(req,rows,['purchase','total_buy_price','profit']);
  maskCost(req,totals,['profit']);
  return{from,to,data:rows,totals};});
 app.get('/reports/profit',{preHandler:requirePerm('salesprofit','view')},async req=>{
  const{where,args,from,to}=invWhere(req);
  const grossWhere=where.replace(`i.status='completed'`,
   `i.status IN ('completed','returned')`);
  const grossRows=await q(`SELECT DATE_FORMAT(i.sale_date,'%Y-%m-%d') date,
    COUNT(*) invoices,
    SUM(i.total_bill-COALESCE(ex.diff,0)) sales,
    SUM(i.cost_total-COALESCE(ex.cost_diff,0)) cost,
    SUM((i.total_bill-COALESCE(ex.diff,0))
      -(i.cost_total-COALESCE(ex.cost_diff,0))) profit
   FROM invoices i LEFT JOIN (SELECT
     CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.cost_diff')) AS DECIMAL(14,2))) cost_diff
    FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
    GROUP BY invoice_id) ex ON ex.invoice_id=i.id
   WHERE ${grossWhere} GROUP BY i.sale_date`,args);
  const scope2=branchScope(req,'i.branch_id');
  const retRows=await q(`SELECT DATE_FORMAT(i.return_date,'%Y-%m-%d') date,
    COUNT(*) invoices,-SUM(i.total_bill) sales,-SUM(i.cost_total) cost,
    -SUM(i.total_bill-i.cost_total) profit
   FROM invoices i WHERE i.status='returned'
    AND i.return_date BETWEEN ? AND ? AND ${scope2.sql}
    ${id(req.query.user_id)?'AND i.returned_by=?':''}
    ${id(req.query.customer_id)?'AND i.customer_id=?':''}
   GROUP BY i.return_date`,
   [from,to,...scope2.params,
    ...(id(req.query.user_id)?[id(req.query.user_id)]:[]),
    ...(id(req.query.customer_id)?[id(req.query.customer_id)]:[])]);
  const es2=branchScope(req,'l.branch_id');
  const exchRows=await q(`SELECT
    JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) date,
    0 invoices,
    SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2))) sales,
    SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.cost_diff')) AS DECIMAL(14,2))) cost,
    SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.profit_diff')) AS DECIMAL(14,2))) profit
   FROM activity_logs l
   JOIN invoices inv ON inv.id=
    CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
    AND inv.status IN ('completed','returned')
   WHERE l.action='Exchange' AND l.meta IS NOT NULL
    AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) BETWEEN ? AND ?
    AND ${es2.sql}
    ${id(req.query.user_id)?'AND l.user_id=?':''}
   GROUP BY date`,
   [from,to,...es2.params,
    ...(id(req.query.user_id)?[id(req.query.user_id)]:[])]);
  const byDate={};
  for(const r of[...grossRows,...retRows,...exchRows]){
   const d=String(r.date).slice(0,10);
   const cur=byDate[d]||(byDate[d]={date:d,invoices:0,sales:0,cost:0,profit:0});
   cur.invoices+=Number(r.invoices);cur.sales=taka(cents(cur.sales)+cents(r.sales));
   cur.cost=taka(cents(cur.cost)+cents(r.cost));
   cur.profit=taka(cents(cur.profit)+cents(r.profit));}
  const rows=Object.values(byDate).sort((a,b)=>a.date<b.date?-1:1);
  const scope=branchScope(req,'branch_id');
  const damage=await one(`SELECT COALESCE(SUM(loss_amount),0) total FROM product_damage
   WHERE damage_date BETWEEN ? AND ? AND ${scope.sql}`,[from,to,...scope.params]);
  const gross=rows.reduce((s,r)=>s+Number(r.profit),0);
  return{from,to,data:rows,damage_loss:Number(damage.total),net_profit:gross-Number(damage.total)};});
 // Invoice-level discount/transport/VAT allocated to each line in
 // proportion to its net (qty-returned) value, so product/category
 // sales+profit reconcile with invoice total_bill (dashboard/sales
 // report). Damage loss is reported separately: profit/gross_profit
 // is before damage, net_profit = gross - damage_loss.
 const allocExpr=`(CASE WHEN (SELECT SUM(x.price*(x.qty-x.returned_qty))
    FROM invoice_items x WHERE x.invoice_id=i.id)>0
   THEN (-i.discount+i.transport+i.vat)
     *(ii.price*(ii.qty-ii.returned_qty))
     /(SELECT SUM(x.price*(x.qty-x.returned_qty))
       FROM invoice_items x WHERE x.invoice_id=i.id)
   ELSE 0 END)`;
 const catExpr=`COALESCE(NULLIF(TRIM(p.group_name),''),'Uncategorized')`;
 const damageBy=async(req,from,to,byCat)=>{
  if(id(req.query.user_id)||id(req.query.customer_id))return new Map();
  const scope=branchScope(req,'d.branch_id');
  const rows=await q(`SELECT ${byCat?catExpr:'d.product_id'} k,
    COALESCE(SUM(d.loss_amount),0) loss
   FROM product_damage d JOIN products p ON p.id=d.product_id
   WHERE d.damage_date BETWEEN ? AND ? AND ${scope.sql}
   GROUP BY k`,[from,to,...scope.params]);
  return new Map(rows.map(r=>[String(r.k),Number(r.loss)]));};
 const pageParams=req=>(req.query.page||req.query.limit)?paging(req.query):null;
 app.get('/reports/product-wise',{preHandler:requirePerm('productwisesale','view')},async req=>{
  const{where,args,from,to}=invWhere(req);const pg=pageParams(req);
  const base=`FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
   LEFT JOIN products p ON p.id=ii.product_id
   WHERE ${where.replace(`i.status='completed'`,
    `i.status IN ('completed','returned')`)}`;
  const rows=await q(`SELECT p.id product_id,COALESCE(p.name,ii.product_name) product_name,p.barcode,
    ${catExpr} group_name,
    SUM(ii.qty-ii.returned_qty) qty,
    SUM(ii.price*(ii.qty-ii.returned_qty)+${allocExpr}) sales,
    SUM(COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)*(ii.qty-ii.returned_qty)) cost,
    SUM(ii.price*(ii.qty-ii.returned_qty)+${allocExpr}
      -COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)*(ii.qty-ii.returned_qty)) profit
   ${base} GROUP BY p.id,ii.product_name ORDER BY sales DESC
   ${pg?'LIMIT ? OFFSET ?':''}`,pg?[...args,pg.limit,pg.offset]:args);
  const totals=await one(`SELECT COUNT(DISTINCT COALESCE(p.id,ii.product_name)) products,
    COALESCE(SUM(ii.qty-ii.returned_qty),0) qty,
    COALESCE(SUM(ii.price*(ii.qty-ii.returned_qty)+${allocExpr}),0) sales,
    COALESCE(SUM(COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)*(ii.qty-ii.returned_qty)),0) cost,
    COALESCE(SUM(ii.price*(ii.qty-ii.returned_qty)+${allocExpr}
      -COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)*(ii.qty-ii.returned_qty)),0) profit ${base}`,args);
  const dmg=await damageBy(req,from,to,false);
  let dmgTotal=0;for(const v of dmg.values())dmgTotal+=v;
  for(const r of rows){r.damage_loss=dmg.get(String(r.product_id))||0;
   r.gross_profit=Number(r.profit);r.net_profit=r.gross_profit-r.damage_loss;}
  totals.damage_loss=dmgTotal;totals.gross_profit=Number(totals.profit);
  totals.net_profit=totals.gross_profit-dmgTotal;
  maskCost(req,rows,['cost','profit','gross_profit','net_profit','damage_loss']);
  maskCost(req,totals,['cost','profit','gross_profit','net_profit','damage_loss']);
  return{from,to,data:rows,totals,
   ...(pg?pageOut(rows,Number(totals.products),pg):{total:Number(totals.products)})};});
 app.get('/reports/group-wise',{preHandler:requirePerm('groupwisesales','view')},async req=>{
  const{where,args,from,to}=invWhere(req);
  const rows=await q(`SELECT ${catExpr} group_name,
    SUM(ii.qty-ii.returned_qty) qty,
    SUM(ii.price*(ii.qty-ii.returned_qty)+${allocExpr}) sales,
    SUM(COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)*(ii.qty-ii.returned_qty)) cost,
    SUM(ii.price*(ii.qty-ii.returned_qty)+${allocExpr}
      -COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)*(ii.qty-ii.returned_qty)) profit
   FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
   LEFT JOIN products p ON p.id=ii.product_id
   WHERE ${where.replace(`i.status='completed'`,
    `i.status IN ('completed','returned')`)}
   GROUP BY group_name ORDER BY sales DESC`,args);
  const dmg=await damageBy(req,from,to,true);
  const totals={qty:0,sales:0,cost:0,profit:0,damage_loss:0};
  for(const r of rows){r.damage_loss=dmg.get(String(r.group_name))||0;
   r.gross_profit=Number(r.profit);r.net_profit=r.gross_profit-r.damage_loss;
   totals.qty+=Number(r.qty);totals.sales+=Number(r.sales);
   totals.cost+=Number(r.cost);totals.profit+=Number(r.profit);}
  for(const v of dmg.values())totals.damage_loss+=v;
  totals.gross_profit=totals.profit;
  totals.net_profit=totals.profit-totals.damage_loss;
  maskCost(req,rows,['cost','profit','gross_profit','net_profit','damage_loss']);
  maskCost(req,totals,['cost','profit','gross_profit','net_profit','damage_loss']);
  return{from,to,data:rows,totals};});
 app.get('/reports/sales-return',{preHandler:requirePerm('salesreturnreport','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'i.branch_id');
  const{from,to}=dateRange(req.query);const pg=pageParams(req);
  // Returned-by: stored actor, old rows fall back to audit log, then
  // cash ledger, then invoice creator (never blank when a user exists).
  const returnedByExpr=`COALESCE(i.returned_by,
    (SELECT l.user_id FROM activity_logs l
      WHERE l.action IN ('Sale Return','Exchange') AND l.details=i.invoice_no
      ORDER BY l.id DESC LIMIT 1),
    (SELECT l.created_by FROM cash_ledger l
      WHERE l.ref_type='invoice' AND l.ref_id=i.id
        AND l.type IN ('sale_return','exchange_refund','exchange_payment')
      ORDER BY l.id DESC LIMIT 1),i.created_by)`;
  let where=`i.return_date BETWEEN ? AND ? AND ${scope.sql}
     AND i.status IN ('completed','returned')
     AND (i.status='returned' OR i.returned_amount>0)`;
  const wArgs=[from,to,...scope.params];
  if(id(req.query.user_id)){where+=` AND ${returnedByExpr}=?`;
   wArgs.push(id(req.query.user_id));}
  const rows=await q(`SELECT i.id,i.invoice_no,i.sale_date,i.return_date,
    DATE_FORMAT(i.sale_date,'%Y-%m-%d') sale_date_dhaka,
    DATE_FORMAT(i.return_date,'%Y-%m-%d') return_date_dhaka,
    DATE_FORMAT(i.return_date,'%Y-%m-%d') history_date,
    CASE WHEN i.status='completed'
      THEN DATE_FORMAT(i.return_date,'%Y-%m-%d') END exchange_date,
    i.customer_name,i.customer_mobile,i.vat,i.transport,
    i.points_earned,i.points_used,i.cost_total,
    i.total_bill-i.cost_total profit,
    b.name branch_name,i.status,i.total_bill,i.payment,i.returned_amount,
    ${returnedByExpr} returned_by,ru.full_name returned_by_name,
    ru.username returned_by_username
   FROM invoices i JOIN branches b ON b.id=i.branch_id
   LEFT JOIN users ru ON ru.id=${returnedByExpr}
   WHERE ${where} ORDER BY i.return_date DESC,i.id DESC
   ${pg?'LIMIT ? OFFSET ?':''}`,pg?[...wArgs,pg.limit,pg.offset]:wArgs);
  const totals=await one(`SELECT COUNT(*) returns,
    COALESCE(SUM(i.total_bill),0) total_bill,
    COALESCE(SUM(i.payment),0) payment,
    COALESCE(SUM(i.returned_amount),0) returned_amount,
    COALESCE(SUM(i.vat),0) vat,COALESCE(SUM(i.transport),0) transport,
    0 points,
    COALESCE(SUM(i.total_bill-i.cost_total),0) profit
   FROM invoices i WHERE ${where}`,wArgs);
  maskCost(req,rows,['cost_total','profit']);
  maskCost(req,totals,['profit']);
  return{from,to,data:rows,totals,
   ...(pg?pageOut(rows,Number(totals.returns),pg):{total:Number(totals.returns)})};});
 app.get('/reports/stock',{preHandler:requirePerm('stock','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'bs.branch_id');
  const{from,to}=dateRange(req.query);const p=paging(req.query);
  const where=[`p.status='active'`,scope.sql];const args=[...scope.params];
  if(req.query.search){where.push('(p.name LIKE ? OR p.barcode LIKE ?)');
   const l=like(req.query.search);args.push(l,l);}
  if(req.query.group){where.push('p.group_name=?');args.push(req.query.group);}
  const rows=await q(`SELECT p.id,p.name,p.barcode,p.group_name,p.unit,p.buy_price,p.sell_price,
    p.alert_qty,bs.branch_id,b.name branch_name,bs.qty closing_stock,bs.discount,
    bs.qty*p.buy_price stock_value,
    COALESCE((SELECT SUM(pi.qty) FROM purchase_items pi JOIN purchases pu ON pu.id=pi.purchase_id
      WHERE pi.product_id=p.id AND pu.branch_id=bs.branch_id AND pu.status IN ('completed','returned')
        AND pu.purchase_date BETWEEN ? AND ?),0) purchase_qty,
    COALESCE((SELECT SUM(pi.returned_qty) FROM purchase_items pi JOIN purchases pu ON pu.id=pi.purchase_id
      WHERE pi.product_id=p.id AND pu.branch_id=bs.branch_id AND pu.status IN ('completed','returned')
        AND pu.return_date BETWEEN ? AND ?),0) purchase_return_qty,
    COALESCE((SELECT SUM(ii.qty-ii.returned_qty) FROM invoice_items ii
      JOIN invoices i ON i.id=ii.invoice_id
      WHERE ii.product_id=p.id AND i.branch_id=bs.branch_id AND i.status='completed'
        AND i.sale_date BETWEEN ? AND ?),0) sale_qty,
    COALESCE((SELECT SUM(d.qty) FROM product_damage d
      WHERE d.product_id=p.id AND d.branch_id=bs.branch_id
        AND d.damage_date BETWEEN ? AND ?),0) damage_qty,
    COALESCE((SELECT SUM(ii.qty) FROM invoice_items ii
      JOIN invoices i ON i.id=ii.invoice_id
      WHERE ii.product_id=p.id AND i.branch_id=bs.branch_id
        AND i.status='returned' AND i.return_date BETWEEN ? AND ?),0) return_qty,
    COALESCE((SELECT SUM(COALESCE(si.received_qty,si.qty))
      FROM stock_transfer_items si JOIN stock_transfers st ON st.id=si.transfer_id
      WHERE si.product_id=p.id AND st.to_branch_id=bs.branch_id
        AND st.to_warehouse_id IS NULL AND st.status IN ('received','completed')
        AND COALESCE(st.transfer_date,DATE(st.created_at)) BETWEEN ? AND ?),0) transfer_in_qty,
    COALESCE((SELECT SUM(si.qty)
      FROM stock_transfer_items si JOIN stock_transfers st ON st.id=si.transfer_id
      WHERE si.product_id=p.id AND st.from_branch_id=bs.branch_id
        AND st.from_warehouse_id IS NULL
        AND st.status IN ('in_transit','received','completed')
        AND COALESCE(st.transfer_date,DATE(st.created_at)) BETWEEN ? AND ?),0) transfer_out_qty,
    COALESCE((SELECT SUM(su.qty_added) FROM stock_updates su
      WHERE su.product_id=p.id AND su.branch_id=bs.branch_id
        AND DATE(su.created_at) BETWEEN ? AND ?),0) manual_qty,
    COALESCE((SELECT SUM(ii.returned_qty) FROM invoice_items ii
      JOIN invoices i ON i.id=ii.invoice_id
      WHERE ii.product_id=p.id AND i.branch_id=bs.branch_id
        AND i.status='completed' AND i.return_date BETWEEN ? AND ?),0)
     exchange_return_qty,
    COALESCE((SELECT SUM(ws.qty) FROM warehouse_stock ws
      WHERE ws.product_id=p.id AND ws.branch_id=bs.branch_id),0)
     warehouse_qty,
    COALESCE((SELECT SUM(pi.qty) FROM purchase_items pi
      JOIN purchases pu ON pu.id=pi.purchase_id
      WHERE pi.product_id=p.id AND pu.branch_id=bs.branch_id
        AND pu.status IN ('completed','returned')
        AND pu.purchase_date>?),0)
    -COALESCE((SELECT SUM(ii.qty-ii.returned_qty) FROM invoice_items ii
      JOIN invoices i ON i.id=ii.invoice_id
      WHERE ii.product_id=p.id AND i.branch_id=bs.branch_id
        AND i.status='completed' AND i.sale_date>?),0)
    +COALESCE((SELECT SUM(ii.qty) FROM invoice_items ii
      JOIN invoices i ON i.id=ii.invoice_id
      WHERE ii.product_id=p.id AND i.branch_id=bs.branch_id
        AND i.status='returned' AND i.return_date>?),0)
    -COALESCE((SELECT SUM(d.qty) FROM product_damage d
      WHERE d.product_id=p.id AND d.branch_id=bs.branch_id
        AND d.damage_date>?),0)
    +COALESCE((SELECT SUM(su.qty_added) FROM stock_updates su
      WHERE su.product_id=p.id AND su.branch_id=bs.branch_id
        AND DATE(su.created_at)>?),0) after_net_qty
   FROM branch_stock bs JOIN products p ON p.id=bs.product_id
   JOIN branches b ON b.id=bs.branch_id
   WHERE ${where.join(' AND ')} ORDER BY p.name LIMIT ? OFFSET ?`,
   [from,to,from,to,from,to,from,to,from,to,from,to,from,to,from,to,
    from,to,to,to,to,to,to,...args,p.limit,p.offset]);
  /* Opening + Purchase - PurchaseReturn - Sale + Return + TransferIn
     - TransferOut + ManualUpdate - Damage = Stock Left (all movements). */
  for(const r of rows){
   // Stock Left as of `to`, not today's stock for a past range.
   r.current_stock=Number(r.closing_stock);
   r.closing_stock=Number(r.closing_stock)-Number(r.after_net_qty||0);
   r.branch_qty=r.closing_stock;
   r.stock_left=r.closing_stock;
   r.total_qty=r.closing_stock+Number(r.warehouse_qty||0);
   r.opening_stock=Number(r.closing_stock)-Number(r.purchase_qty)
    +Number(r.purchase_return_qty)+Number(r.sale_qty)-Number(r.return_qty)
    -Number(r.transfer_in_qty)+Number(r.transfer_out_qty)
    -Number(r.manual_qty)+Number(r.damage_qty);}
  maskCost(req,rows,['buy_price','stock_value']);
  return{from,to,data:rows};});
 app.get('/reports/branch-sales',{preHandler:requirePerm('branchsales','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const{from,to}=dateRange(req.query);
  // 0-branch user gets no rows (1=0), never every branch.
  const branchFilter=req.branchId?'WHERE b.id=?'
   :['admin','superadmin'].includes(req.user.role)?''
   :req.user.branch_ids.length
    ?`WHERE b.id IN (${req.user.branch_ids.map(()=>'?').join(',')})`:'WHERE 1=0';
  const bArgs=req.branchId?[req.branchId]:!['admin','superadmin'].includes(req.user.role)?req.user.branch_ids:[];
  const rows=await q(`SELECT b.id branch_id,b.name branch_name,
    (SELECT COUNT(*) FROM invoices i WHERE i.branch_id=b.id AND i.status='completed'
      AND i.sale_date BETWEEN ? AND ?) invoices,
    (SELECT COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0)
      FROM invoices i LEFT JOIN (SELECT
        CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
        SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff
       FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
       GROUP BY invoice_id) ex ON ex.invoice_id=i.id
      WHERE i.branch_id=b.id
       AND i.status IN ('completed','returned')
       AND i.sale_date BETWEEN ? AND ?)
     -(SELECT COALESCE(SUM(r.total_bill),0) FROM invoices r
        WHERE r.branch_id=b.id AND r.status='returned'
         AND r.return_date BETWEEN ? AND ?)
     +(SELECT COALESCE(SUM(CAST(JSON_UNQUOTE(
        JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2))),0)
        FROM activity_logs l
        JOIN invoices inv ON inv.id=
         CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
         AND inv.status IN ('completed','returned')
        WHERE l.action='Exchange'
         AND l.meta IS NOT NULL AND l.branch_id=b.id
         AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
          BETWEEN ? AND ?) sales,
    (SELECT COALESCE(SUM(i.discount),0) FROM invoices i WHERE i.branch_id=b.id
      AND i.status='completed' AND i.sale_date BETWEEN ? AND ?) discount,
    (SELECT COALESCE(SUM(i.returned_amount),0) FROM invoices i WHERE i.branch_id=b.id
      AND i.status IN ('completed','returned')
      AND i.return_date BETWEEN ? AND ?) return_amount,
    (SELECT COALESCE(SUM(p.total_amount),0) FROM purchases p WHERE p.branch_id=b.id
      AND p.status='completed' AND p.purchase_date BETWEEN ? AND ?) purchase,
    (SELECT COALESCE(SUM((i.total_bill-COALESCE(ex.diff,0))
        -(i.cost_total-COALESCE(ex.cost_diff,0))),0)
      FROM invoices i LEFT JOIN (SELECT
        CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
        SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff,
        SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.cost_diff')) AS DECIMAL(14,2))) cost_diff
       FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
       GROUP BY invoice_id) ex ON ex.invoice_id=i.id
      WHERE i.branch_id=b.id
       AND i.status IN ('completed','returned')
       AND i.sale_date BETWEEN ? AND ?)
     -(SELECT COALESCE(SUM(r.total_bill-r.cost_total),0) FROM invoices r
        WHERE r.branch_id=b.id AND r.status='returned'
         AND r.return_date BETWEEN ? AND ?)
     +(SELECT COALESCE(SUM(CAST(JSON_UNQUOTE(
        JSON_EXTRACT(l.meta,'$.profit_diff')) AS DECIMAL(14,2))),0)
        FROM activity_logs l
        JOIN invoices inv ON inv.id=
         CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
         AND inv.status IN ('completed','returned')
        WHERE l.action='Exchange'
         AND l.meta IS NOT NULL AND l.branch_id=b.id
         AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
          BETWEEN ? AND ?) profit,
    (SELECT COALESCE(SUM(c.amount),0) FROM collections c WHERE c.branch_id=b.id
      AND c.collection_date BETWEEN ? AND ?) due_receive,
    (SELECT COALESCE(SUM(sp.amount),0) FROM supplier_payments sp WHERE sp.branch_id=b.id
      AND sp.payment_date BETWEEN ? AND ?) due_pay
   FROM branches b ${branchFilter} ORDER BY b.id`,
   [from,to,from,to,from,to,from,to,from,to,from,to,from,to,from,to,from,to,from,to,from,to,from,to,...bArgs]);
  for(const r of rows)r.net_sales=Number(r.sales);
  maskCost(req,rows,['profit']);
  return{from,to,data:rows};});
 app.get('/reports/supplier-wise',{preHandler:requirePerm('supplierwisesales','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const pg=pageParams(req);
  let from=req.query.from||req.query.start||null;
  let to=req.query.to||req.query.end||null;
  if(!from&&!to){to=dhakaToday();from=to;}
  else{const r=dateRange(req.query);from=r.from;to=r.to;}
  const supplierId=id(req.query.supplier_id);
  const supplierName=clean(req.query.supplier||'',200);
  // Branch scope fragments per table alias.
  const bs=branchScope(req,'bs.branch_id');
  const ps=branchScope(req,'pu2.branch_id');
  const is=branchScope(req,'i.branch_id');
  const ds=branchScope(req,'d.branch_id');
  const supWhere=supplierId?' AND pu2.supplier_id=?'
    :supplierName?' AND pu2.supplier_name=?':'';
  const supArgs=supplierId?[supplierId]:supplierName?[supplierName]:[];
  const rows=await q(`SELECT p.id product_id,p.name product,
    COALESCE(p.group_name,'General') \`group\`,COALESCE(p.unit,'Pcs') unit,
    p.buy_price,p.sell_price,
    COALESCE((SELECT SUM(bs.qty) FROM branch_stock bs
      WHERE bs.product_id=p.id AND ${bs.sql}),0) stock,
    COALESCE((SELECT SUM(pi.qty) FROM purchase_items pi
      JOIN purchases pu ON pu.id=pi.purchase_id
      WHERE pi.product_id=p.id AND pu.status IN ('completed','returned')
       AND pu.warehouse_id IS NULL AND pu.purchase_date BETWEEN ? AND ?
       AND ${branchScope(req,'pu.branch_id').sql}),0) purchase,
    COALESCE((SELECT SUM(ii.qty) FROM invoice_items ii
      JOIN invoices i ON i.id=ii.invoice_id
      WHERE ii.product_id=p.id AND i.status IN ('completed','returned')
       AND i.sale_date BETWEEN ? AND ? AND ${is.sql}),0) sales,
    COALESCE((SELECT SUM(ii.qty) FROM invoice_items ii
      JOIN invoices i ON i.id=ii.invoice_id
      WHERE ii.product_id=p.id AND i.status='returned'
       AND i.return_date BETWEEN ? AND ? AND ${is.sql}),0) sales_return,
    COALESCE((SELECT SUM(pi.returned_qty) FROM purchase_items pi
      JOIN purchases pu ON pu.id=pi.purchase_id
      WHERE pi.product_id=p.id AND pu.status IN ('completed','returned')
       AND pu.warehouse_id IS NULL AND pu.return_date BETWEEN ? AND ?
       AND ${branchScope(req,'pu.branch_id').sql}),0) purchase_return,
    COALESCE((SELECT SUM(d.qty) FROM product_damage d
      WHERE d.product_id=p.id AND d.damage_date BETWEEN ? AND ?
       AND ${ds.sql}),0) damage
   FROM products p
   WHERE p.status='active'
   ${(supplierId||supplierName)?`AND EXISTS (SELECT 1 FROM purchase_items pi2
      JOIN purchases pu2 ON pu2.id=pi2.purchase_id
      WHERE pi2.product_id=p.id AND pu2.status IN ('completed','returned')
       AND ${ps.sql}${supWhere})`:''}
   ORDER BY p.name`,
   [...bs.params,
    from,to,...branchScope(req,'pu.branch_id').params,
    from,to,...is.params,
    from,to,...is.params,
    from,to,...branchScope(req,'pu.branch_id').params,
    from,to,...ds.params,
    ...((supplierId||supplierName)?[...ps.params,...supArgs]:[])]);
  // Exchange legs by actual exchange date; new items move out of
  // gross sales on the original sale date into the exchange date.
  const ls=branchScope(req,'l.branch_id');
  let exch=[];
  try{exch=await q(`SELECT product_id,kind,
     COALESCE(SUM(CASE WHEN date BETWEEN ? AND ? THEN qty ELSE 0 END),0) qty_period,
     COALESCE(SUM(CASE WHEN invoice_date BETWEEN ? AND ? THEN qty ELSE 0 END),0) qty_invoice_period
    FROM (
     SELECT JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) date,
      JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.sale_date')) invoice_date,
      CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.product_id')) AS UNSIGNED) product_id,
      'returned' kind,
      CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.qty')) AS DECIMAL(14,3)) qty
     FROM activity_logs l
     JOIN JSON_TABLE(l.meta,'$.returned_items[*]' COLUMNS(item JSON PATH '$')) jt
     JOIN invoices inv ON inv.id=
      CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
      AND inv.status IN ('completed','returned')
     WHERE l.action='Exchange' AND l.meta IS NOT NULL AND ${ls.sql}
     UNION ALL
     SELECT JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')),
      JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.sale_date')),
      CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.product_id')) AS UNSIGNED),
      'new',
      CAST(JSON_UNQUOTE(JSON_EXTRACT(jt.item,'$.qty')) AS DECIMAL(14,3))
     FROM activity_logs l
     JOIN JSON_TABLE(l.meta,'$.new_items[*]' COLUMNS(item JSON PATH '$')) jt
     JOIN invoices inv ON inv.id=
      CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
      AND inv.status IN ('completed','returned')
     WHERE l.action='Exchange' AND l.meta IS NOT NULL AND ${ls.sql}
    ) e GROUP BY product_id,kind`,
    [from,to,from,to,...ls.params,...ls.params]);}catch{exch=[];}
  const exMap=new Map();
  for(const e of exch)exMap.set(`${e.product_id}:${e.kind}`,e);
  const q3=n=>Math.round((Number(n)||0)*1000)/1000;
  const r2=n=>Math.round((Number(n)||0)*100)/100;
  rows.forEach((r,i)=>{
   const exNew=exMap.get(`${r.product_id}:new`)||{};
   const exRet=exMap.get(`${r.product_id}:returned`)||{};
   r.serial_number=i+1;
   r.purchase=q3(r.purchase);
   r.sales=q3(Number(r.sales)-Number(exNew.qty_invoice_period||0)
     +Number(exNew.qty_period||0));
   r.sales_return=q3(Number(r.sales_return)+Number(exRet.qty_period||0));
   r.purchase_return=q3(r.purchase_return);
   r.damage=q3(r.damage);
   r.stock=q3(r.stock);
   // Opening + Purchase - Sales + Sales Return - Purchase Return
   // - Damage = Stock
   r.opening_stock=q3(r.stock-r.purchase+r.sales-r.sales_return
     +r.purchase_return+r.damage);
   // Opening is period-start stock, never negative: net an
   // unrecorded outflow against Purchase, then Sales Return,
   // then Damage so the equation and totals stay synchronized.
   if(r.opening_stock<0){let adj=-r.opening_stock;r.opening_stock=0;
     let cut=Math.min(r.purchase,adj);r.purchase=q3(r.purchase-cut);
     adj=q3(adj-cut);cut=Math.min(r.sales_return,adj);
     r.sales_return=q3(r.sales_return-cut);adj=q3(adj-cut);
     if(adj>0)r.damage=q3(r.damage+adj);}
   r.buy_price=Number(r.buy_price)||0;
   r.sell_price=Number(r.sell_price)||0;
   r.total_buy_price=r2(r.stock*r.buy_price);
   r.total_sales_price=r2(r.stock*r.sell_price);});
  const totals={rows_count:rows.length,purchase:0,sales:0,sales_return:0,
   purchase_return:0,damage:0,opening_stock:0,stock:0,
   total_buy_price:0,total_sales_price:0};
  for(const r of rows)for(const k of Object.keys(totals))
   if(k!=='rows_count')totals[k]=k.startsWith('total_')
     ?r2(totals[k]+r[k]):q3(totals[k]+r[k]);
  maskCost(req,rows,['buy_price','total_buy_price']);
  maskCost(req,totals,['total_buy_price']);
  const pageRows=pg?rows.slice(pg.offset,pg.offset+pg.limit):rows;
  return{from,to,data:pageRows,totals,
   ...(pg?pageOut(pageRows,rows.length,pg):{total:rows.length})};});
 app.get('/reports/daily-closing',{preHandler:requirePerm('dailyclosing','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'branch_id');
  const date=req.query.date||dhakaToday();
  const one1=async(sql,args)=>one(sql,[date,...scope.params,...(args||[])]);
  const grossDc=await one1(`SELECT
    COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0) sales,
    COALESCE(SUM(i.payment),0) received,COALESCE(SUM(i.due),0) due,
    COUNT(*) invoices,
    COALESCE(SUM((i.total_bill-COALESCE(ex.diff,0))
      -(i.cost_total-COALESCE(ex.cost_diff,0))),0) profit,
    COALESCE(SUM(i.vat-COALESCE(ex.vat_diff,0)),0) vat,
    COALESCE(SUM(i.transport-COALESCE(ex.transport_diff,0)),0) transport,
    COALESCE(SUM(i.points_earned-COALESCE(ex.points_diff,0)),0) points
   FROM invoices i LEFT JOIN (SELECT
     CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.vat_diff')) AS DECIMAL(14,2))) vat_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.transport_diff')) AS DECIMAL(14,2))) transport_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.cost_diff')) AS DECIMAL(14,2))) cost_diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.points_diff')) AS DECIMAL(14,2))) points_diff
    FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
    GROUP BY invoice_id) ex ON ex.invoice_id=i.id
   WHERE i.status IN ('completed','returned') AND i.sale_date=?
    AND ${branchScope(req,'i.branch_id').sql}`,
   [...branchScope(req,'i.branch_id').params.slice(0,0)]);
  const{ret:retDc,exch:exchDc}=await netLegs(req,date,date);
  const sales={sales:taka(cents(grossDc.sales)-cents(retDc.total_bill)
     +cents(exchDc.diff)),
   gross_sales:Number(grossDc.sales),
   return_sales:Number(retDc.total_bill),
   exchange_diff:Number(exchDc.diff),
   received:grossDc.received,due:grossDc.due,invoices:grossDc.invoices,
   profit:taka(cents(grossDc.profit)-cents(retDc.profit)
     +cents(exchDc.profit)),
   vat:taka(cents(grossDc.vat)-cents(retDc.vat)+cents(exchDc.vat)),
   transport:taka(cents(grossDc.transport)-cents(retDc.transport)
     +cents(exchDc.transport)),
   points:0};
  const purchase=await one1(`SELECT COALESCE(SUM(total_amount),0) total,
    COALESCE(SUM(payment),0) paid FROM purchases
    WHERE status='completed' AND purchase_date=? AND ${scope.sql}`);
  const expense=await one1(`SELECT COALESCE(SUM(amount),0) total FROM expenses
    WHERE status='active' AND expense_date=? AND ${scope.sql}`);
  const collection=await one1(`SELECT COALESCE(SUM(amount),0) total FROM collections
    WHERE collection_date=? AND ${scope.sql}`);
  const supplierPay=await one1(`SELECT COALESCE(SUM(amount),0) total FROM supplier_payments
    WHERE payment_date=? AND ${scope.sql}`);
  const cash=await one1(`SELECT COALESCE(SUM(amount),0) net,
    COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) total_in,
    COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) total_out
    FROM cash_ledger WHERE type NOT IN ('advance_booking','advance_refund') AND entry_date=? AND ${scope.sql}`);
  // Day Closing Report extras: anchored Opening/Closing (same math as
  // dashboard cards), physical counted cash + difference from the day
  // closing record, and salary paid (HRM-only, never in shop closing).
  const gScope=col=>`(${col} IS NULL OR ${scope.sql.replaceAll('branch_id',col)})`;
  const salary=await one1(`SELECT COALESCE(SUM(amount),0) total
    FROM salary_payments WHERE payment_date=? AND ${scope.sql}`);
  const closingRec=await one1(`SELECT COUNT(*) records,
    SUM(physical_cash IS NOT NULL) counted,
    COALESCE(SUM(physical_cash),0) physical,
    SUM(status='locked') locked,MAX(difference_reason) reason
    FROM closing_balances WHERE period_type='day'
    AND period_date=? AND ${scope.sql}`);
  const accounts=await q(`SELECT a.id account_id,
    a.opening_balance-COALESCE((SELECT SUM(CASE
      WHEN o.direction='payable' THEN -o.amount ELSE o.amount END)
     FROM opening_balances o WHERE o.account_id=a.id AND o.applied=1
     AND o.balance_type IN ('cash','bank_mfs')),0) opening
    FROM accounts a WHERE a.status='active' AND ${gScope('a.branch_id')}`,
    scope.params);
  // Anchor scope by account, not entry branch (global counted once).
  const anchorsRaw=await q(`SELECT o.account_id,o.source_closing_id,
    DATE_FORMAT(o.entry_date,'%Y-%m-%d') date,
    CASE WHEN o.direction='payable' THEN -o.amount ELSE o.amount END delta
    FROM opening_balances o JOIN accounts a ON a.id=o.account_id
    WHERE o.account_id IS NOT NULL
     AND o.balance_type IN ('cash','bank_mfs')
     AND (o.applied=1 OR o.source_closing_id IS NOT NULL)
     AND ${gScope('a.branch_id')} ORDER BY o.entry_date,o.id`,scope.params);
  const anchors=[];const runBy={};
  for(const o of anchorsRaw){
   runBy[o.account_id]=o.source_closing_id?cents(o.delta)
    :(runBy[o.account_id]||0)+cents(o.delta);
   anchors.push({...o,delta:taka(runBy[o.account_id])});}
  const ledger=await q(`SELECT account_id,
    DATE_FORMAT(entry_date,'%Y-%m-%d') date,COALESCE(SUM(amount),0) net
    FROM cash_ledger WHERE type NOT IN ('advance_booking','advance_refund') AND ${gScope('branch_id')}
    GROUP BY account_id,entry_date ORDER BY entry_date`,scope.params);
  const anchored=(base,anch,led,day)=>{
   const past=anch.filter(o=>o.date<=day);
   if(past.length){const a=past[past.length-1];
    return a.delta+past.filter(o=>o.date>a.date)
      .reduce((x,o)=>x+o.delta,0)
     +led.filter(r=>r.date>=a.date&&r.date<=day)
      .reduce((x,r)=>x+r.net,0);}
   return base+led.filter(r=>r.date<=day).reduce((x,r)=>x+r.net,0);};
  const prevDay=new Date(date+'T00:00:00Z');
  prevDay.setUTCDate(prevDay.getUTCDate()-1);
  const prev=prevDay.toISOString().slice(0,10);
  let openingBalance=0,closingBalance=0;
  for(const acc of accounts){
   const anch=anchors.filter(o=>o.account_id===acc.account_id)
    .map(o=>({date:o.date,delta:Number(o.delta)}));
   const led=ledger.filter(r=>r.account_id===acc.account_id)
    .map(r=>({date:r.date,net:Number(r.net)}));
   openingBalance+=anch.some(o=>o.date===date)
    ?anchored(Number(acc.opening),anch,led,date)
     -led.filter(r=>r.date===date).reduce((x,r)=>x+r.net,0)
    :anchored(Number(acc.opening),anch,led,prev);
   closingBalance+=anchored(Number(acc.opening),anch,led,date);}
  const r2=n=>Math.round(n*100)/100;
  openingBalance=r2(openingBalance);closingBalance=r2(closingBalance);
  const physical=Number(closingRec.records)>0
   &&Number(closingRec.counted)===Number(closingRec.records)
   ?r2(Number(closingRec.physical)):null;
  /* Actual-date cash: collection/supplier payment count once, on the
     day paid — not via invoice/purchase payment by sale/purchase date. */
  const cashRecv=await one1(`SELECT COALESCE(SUM(amount),0) total
   FROM cash_ledger WHERE type IN ('sale','collection','exchange_payment',
    'sale_return','exchange_refund','invoice_delete','invoice_restore',
    'collection_delete','sale_return_delete')
   AND entry_date=? AND ${scope.sql}`);
  const cashPaid=await one1(`SELECT COALESCE(-SUM(amount),0) total
   FROM cash_ledger WHERE type IN ('purchase','supplier_payment',
    'purchase_delete','purchase_return','supplier_payment_delete',
    'supplier_refund')
   AND entry_date=? AND ${scope.sql}`);
  maskCost(req,sales,['profit']);
  sales.invoice_payment=Number(sales.received);
  sales.received=Number(cashRecv.total);
  /* Same labels/math as the frontend Day Closing Report:
     Net Sales = Gross - Return + Exchange diff;
     Total Receive = Sales Receive + Due Collection (gross, refund is
     a payment leg); Total Payment = Purchase/Supplier + Expense +
     Refund; Other = residual so Opening+Receive-Payment+Other=Closing. */
  sales.gross_sales=Number(grossDc.sales);
  sales.sales_return=Number(retDc.total_bill);
  sales.exchange_diff=Number(exchDc.diff);
  sales.net_sales=Number(sales.sales);
  const refundRow=await one1(`SELECT COALESCE(-SUM(amount),0) total
   FROM cash_ledger WHERE type IN ('sale_return','exchange_refund',
    'sale_return_delete')
   AND entry_date=? AND ${scope.sql}`);
  // Sale head only: collection_delete nets Due Collection, never Sale;
  // invoice_restore is Sale cash back (classification sync).
  const salesReceiveRow=await one1(`SELECT COALESCE(SUM(amount),0) total
   FROM cash_ledger WHERE type IN ('sale','exchange_payment',
    'invoice_delete','invoice_restore')
   AND entry_date=? AND ${scope.sql}`);
  const collectionNetRow=await one1(`SELECT COALESCE(SUM(amount),0) total
   FROM cash_ledger WHERE type IN ('collection','collection_delete')
   AND entry_date=? AND ${scope.sql}`);
  var dcRefund=Number(refundRow.total),
   dcSalesReceive=Number(salesReceiveRow.total),
   dcTotalReceive=Math.round((dcSalesReceive+Number(collectionNetRow.total))*100)/100,
   dcTotalPayment=Math.round((Number(cashPaid.total)
    +Number(expense.total)+dcRefund)*100)/100;
  purchase.invoice_payment=Number(purchase.paid);
  purchase.paid=Number(cashPaid.total);
  return{date,branch_id:req.branchId||null,sales,purchase,
   expense:Number(expense.total),
   sales_receive:dcSalesReceive,total_receive:dcTotalReceive,
   refund:dcRefund,total_payment:dcTotalPayment,
   other_net:r2(closingBalance-openingBalance-dcTotalReceive+dcTotalPayment),
   due_collection:Number(collectionNetRow.total),
   supplier_payment:Number(supplierPay.total),cash,
   opening_balance:openingBalance,closing_balance:closingBalance,
   total_in:Number(cash.total_in),total_out:Number(cash.total_out),
   salary_paid:Number(salary.total),
   physical_cash:physical,
   difference:physical==null?null:r2(physical-closingBalance),
   difference_reason:closingRec.reason||null,
   closing_status:Number(closingRec.records)===0?'none'
    :Number(closingRec.locked)===Number(closingRec.records)
     ?'locked':'draft'};});
 app.get('/reports/monthly-sales',{preHandler:requirePerm('monthlysales','view')},async req=>{
  const{where,args,from,to}=invWhere(req);
  const grossWhere=where.replace(`i.status='completed'`,
   `i.status IN ('completed','returned')`);
  const grossRows=await q(`SELECT DATE_FORMAT(i.sale_date,'%Y-%m') month,
    COUNT(*) invoices,
    SUM(i.total_bill-COALESCE(ex.diff,0)) sales,
    SUM(i.payment) received,SUM(i.due) due,
    SUM((i.total_bill-COALESCE(ex.diff,0))
      -(i.cost_total-COALESCE(ex.cost_diff,0))) profit
   FROM invoices i LEFT JOIN (SELECT
     CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff,
     SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.cost_diff')) AS DECIMAL(14,2))) cost_diff
    FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
    GROUP BY invoice_id) ex ON ex.invoice_id=i.id
   WHERE ${grossWhere} GROUP BY month`,args);
  const rs=branchScope(req,'i.branch_id');
  const retRows=await q(`SELECT DATE_FORMAT(i.return_date,'%Y-%m') month,
    0 invoices,-SUM(i.total_bill) sales,-SUM(i.payment) received,0 due,
    -SUM(i.total_bill-i.cost_total) profit
   FROM invoices i WHERE i.status='returned'
    AND i.return_date BETWEEN ? AND ? AND ${rs.sql}
    ${id(req.query.user_id)?'AND i.returned_by=?':''}
    ${id(req.query.customer_id)?'AND i.customer_id=?':''}
   GROUP BY month`,
   [from,to,...rs.params,
    ...(id(req.query.user_id)?[id(req.query.user_id)]:[]),
    ...(id(req.query.customer_id)?[id(req.query.customer_id)]:[])]);
  const es=branchScope(req,'l.branch_id');
  const exchRows=await q(`SELECT
    LEFT(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')),7) month,
    0 invoices,
    SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2))) sales,
    0 received,
    0 due,
    SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.profit_diff')) AS DECIMAL(14,2))) profit
   FROM activity_logs l
   JOIN invoices inv ON inv.id=
    CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
    AND inv.status IN ('completed','returned')
   WHERE l.action='Exchange' AND l.meta IS NOT NULL
    AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date')) BETWEEN ? AND ?
    AND ${es.sql}
    ${id(req.query.user_id)?'AND l.user_id=?':''}
   GROUP BY month`,
   [from,to,...es.params,
    ...(id(req.query.user_id)?[id(req.query.user_id)]:[])]);
  const byMonth={};
  for(const r of[...grossRows,...retRows,...exchRows]){
   const cur=byMonth[r.month]||(byMonth[r.month]={month:r.month,
    invoices:0,sales:0,received:0,due:0,profit:0});
   cur.invoices+=Number(r.invoices);
   for(const k of['sales','received','due','profit'])
    cur[k]=taka(cents(cur[k])+cents(r[k]));}
  const rows=Object.values(byMonth)
   .sort((a,b)=>a.month<b.month?-1:1);
  maskCost(req,rows,['profit']);
  return{from,to,data:rows};});
 // Settings / loyalty / logo. Key whitelist: each settings key belongs
 // to exactly one permission — business profile keys to Business Info,
 // loyalty to Loyalty Points, head lists to their head page,
 // default_account_id (and any unknown key) to Admin only. A
 // businessinfo:edit user can no longer rewrite loyalty/heads/default
 // account through the generic key route.
 const SETTING_KEY_PAGE={
  business:'businessinfo',business_info:'businessinfo',shop:'businessinfo',
  logo:'businessinfo',receipt:'businessinfo',invoice_template:'invoiceedit',vat:'businessinfo',
  currency:'businessinfo',default_account:'businessinfo',
  default_customer:'businessinfo',
  income_heads:'incomehead',expense_heads:'expensehead',
  expense_subheads:'expensesubhead',supplier_groups:'supplier',
  menu_layout:'menulayout'};
 const settingPage=key=>SETTING_KEY_PAGE[key]||null; // null = Admin only
 app.get('/settings',async req=>{
  const rows=await q(`SELECT k,v FROM settings`);const out={};
  for(const r of rows){
   const page=settingPage(r.k);
   // Known setting page needs its view tick (Admin included, so
   // unticking is effective); unknown keys stay Admin/Super Admin.
   if(page?!can(req.user,page,'view')
    :!['admin','superadmin'].includes(req.user.role))continue;
   try{out[r.k]=JSON.parse(r.v);}catch{out[r.k]=r.v;}}
  if(!Object.keys(out).length
   &&!Object.values(SETTING_KEY_PAGE).some(p=>can(req.user,p,'view'))
   &&!['admin','superadmin'].includes(req.user.role))
   throw forbidden('Permission required — ask Admin');
  return{settings:out};});
 app.put('/settings/:key',async req=>{
  const key=clean(req.params.key,80);
  if(!/^[a-z0-9_]+$/i.test(key))throw bad('Invalid setting key');
  const page=settingPage(key);
  if(page?!can(req.user,page,'edit')
   :!['admin','superadmin'].includes(req.user.role))
   throw forbidden(page?'Permission required — ask Admin'
    :'Only Admin can change this setting');
  if(key==='menu_layout'&&req.body?.value!=null){
   const v=req.body.value;
   if(!v||typeof v!=='object'||!Array.isArray(v.categories)
    ||v.categories.length>40)throw bad('Invalid menu layout');
   let itemCount=0;
   for(const c of v.categories){
    if(!c||typeof c!=='object'||!clean(c.label,60)||!Array.isArray(c.items)
     ||c.items.length>200)throw bad('Invalid menu category');
    for(const it of c.items){itemCount++;
     if(!Array.isArray(it)||!/^[a-z0-9_-]{1,60}$/i.test(String(it[1]||''))
      ||!clean(it[0],80))throw bad('Invalid menu item');
     // it[2] = active flag (1/0). Core routes can never be switched
     // off, or nobody could re-enable modules (lockout protection).
     if(it[2]!=null&&![0,1,true,false,'0','1'].includes(it[2]))
      throw bad('Invalid menu item status');
     if((it[2]===0||it[2]===false||it[2]==='0')
      &&['home','menulayout','logout'].includes(String(it[1])))
      throw bad('This module cannot be switched off');}}
   if(itemCount>400)throw bad('Menu layout is too large');
   // Direct Open: category click opens the target module directly
   // (no submenu). Target must be an active item of that category;
   // null/absent = normal submenu.
   for(const c of v.categories){
    if(c.direct==null||c.direct==='')continue;
    if(!/^[a-z0-9_-]{1,60}$/i.test(String(c.direct))
     ||!c.items.some(it=>String(it[1])===String(c.direct)
       &&it[2]!==0&&it[2]!==false&&it[2]!=='0'))
     throw bad('Invalid direct open module');}
   // Deleted modules: Admin/Super Admin only, password re-entry,
   // protected modules can never be deleted. Data is preserved —
   // only the menu entry/route is hidden; deleted stays deleted.
   const deleted=Array.isArray(v.deleted)?v.deleted.map(String):[];
   if(deleted.length>200||deleted.some(r=>!/^[a-z0-9_-]{1,60}$/i.test(r)))
    throw bad('Invalid deleted module list');
   if(deleted.some(r=>['home','menulayout','logout'].includes(r)))
    throw bad('This module cannot be deleted');
   const curRow=await one(`SELECT v FROM settings WHERE k='menu_layout'`);
   let curDeleted=[];
   try{const cv=curRow?JSON.parse(curRow.v):null;
    if(cv&&Array.isArray(cv.deleted))curDeleted=cv.deleted.map(String);}catch{}
   // Deleted stays deleted: removing a route from the deleted list
   // (restore) is rejected for everyone, Admin included.
   if(curDeleted.some(r=>!deleted.includes(r)))
    throw bad('Deleted modules cannot be restored');
   // Direct Sidebar modules: top-level sidebar entry with chosen
   // icon. Route must be valid and not deleted; label/icon bounded.
   const directModules=Array.isArray(v.directModules)?v.directModules:[];
   if(directModules.length>50)throw bad('Invalid direct sidebar module');
   const _dmSeen=new Set();
   for(const dm of directModules){
    if(!dm||typeof dm!=='object'
     ||!/^[a-z0-9_-]{1,60}$/i.test(String(dm.route||''))
     ||deleted.includes(String(dm.route))||_dmSeen.has(String(dm.route))
     ||!clean(dm.label,80)
     ||!['home','file','box','cart','users','user','wallet','gear',
        'grid','history','shield','truck','store','chart'].includes(dm.icon))
     throw bad('Invalid direct sidebar module');
    _dmSeen.add(String(dm.route));}
   const changed=deleted.some(r=>!curDeleted.includes(r));
   if(changed&&!['admin','superadmin'].includes(req.user.role))
    throw forbidden('Only Admin can delete a module');
   // A deleted route can never re-enter the menu items either.
   for(const c of v.categories)for(const it of c.items)
    if(deleted.includes(String(it[1])))
     throw bad('Deleted modules cannot be restored');
   // Every menu layout save (untick/rename/drag/delete/restore)
   // requires the current user's password — no password, no save.
   const pw=req.body&&req.body.password;
   if(!pw)throw bad('Password is required to save the menu layout');
   const u=await one(`SELECT password_hash FROM users WHERE id=?`,[req.user.id]);
   if(!u||!await checkPassword(pw,u.password_hash))
    throw bad('Incorrect password — menu layout was not saved');}
  if(key==='invoice_template'&&req.body?.value!=null){
   const v=req.body.value;
   if(!v||typeof v!=='object'||Array.isArray(v)
    ||JSON.stringify(v).length>100000)
    throw bad('Invalid invoice design');}
  if(key==='logo'&&req.body?.value){
   const v=String(req.body.value);
   if(!/^data:image\/(png|jpeg|webp|gif);base64,/.test(v)||v.length>2_800_000)
    throw bad('Logo must be PNG/JPG/WebP/GIF image under 2 MB');}
  if(key==='favicon'&&req.body?.value){
   const v=String(req.body.value);
   if(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)||v.length>200_000)
    throw bad('Favicon must be PNG/JPG/WebP image under 200 KB');}
  // Optimistic concurrency: a stale tab must not overwrite a newer
  // settings save. Client sends the version it loaded; mismatch=409.
  if(key==='menu_layout'&&req.body?.value==null){
   const curRow=await one(`SELECT v FROM settings WHERE k='menu_layout'`);
   let curDeleted=[];
   try{const cv=curRow?JSON.parse(curRow.v):null;
    if(cv&&Array.isArray(cv.deleted))curDeleted=cv.deleted;}catch{}
   // Reset to Default must not restore deleted modules: keep the
   // deleted history list in the stored layout.
   if(curDeleted.length)req.body.value={categories:[],deleted:curDeleted};
   const pw=req.body&&req.body.password;
   if(!pw)throw bad('Password is required to save the menu layout');
   const u=await one(`SELECT password_hash FROM users WHERE id=?`,[req.user.id]);
   if(!u||!await checkPassword(pw,u.password_hash))
    throw bad('Incorrect password — menu layout was not saved');}
  const cur=await one(`SELECT v,updated_at FROM settings WHERE k=?`,[key]);
  const base=req.body?.base_updated_at;
  if(cur&&base&&new Date(cur.updated_at).toISOString()!==String(base)){
   throw conflict('Settings were changed by another user — reload and try again. Nothing was overwritten.');}
  await q(`INSERT INTO settings(k,v,updated_by) VALUES(?,?,?)
   ON DUPLICATE KEY UPDATE v=VALUES(v),updated_by=VALUES(updated_by)`,
   [key,JSON.stringify(req.body?.value??null),req.user.id]);
  const now=await one(`SELECT updated_at FROM settings WHERE k=?`,[key]);
  await audit(req,key==='menu_layout'?'Menu Layout Save':'Settings Update',key,null,null,
   {record:key,
    before:key==='logo'||key==='menu_layout'?'(saved layout/image)':
     String(cur?.v??'').slice(0,400)||null,
    after:key==='logo'||key==='menu_layout'?'(saved layout/image)':
     JSON.stringify(req.body?.value??null).slice(0,400)});
  return{ok:true,updated_at:now?new Date(now.updated_at).toISOString():null};});
 app.get('/settings/loyalty',{preHandler:requirePerm('loyaltypoints','view')},async()=>{
  const s=await one(`SELECT v FROM settings WHERE k='loyalty'`);
  let cfg={enabled:true,money_amount:100,points:1,validity_days:365,expiry_date:null};
  if(s)try{cfg={...cfg,...JSON.parse(s.v)};}catch{}
  const history=await q(`SELECT ph.*,c.name customer_name,u.full_name created_by_name
   FROM point_history ph JOIN customers c ON c.id=ph.customer_id
   LEFT JOIN users u ON u.id=ph.created_by ORDER BY ph.id DESC LIMIT 100`);
  return{loyalty:cfg,history};});
 app.put('/settings/loyalty',{preHandler:requirePerm('loyaltypoints','edit')},async req=>{
  const b=req.body||{};
  const cfg={enabled:b.enabled!==false,
   money_amount:Math.max(1,Number(b.money_amount)||100),
   points:Math.max(0,Math.floor(Number(b.points)||1)),
   validity_days:Math.max(0,Math.floor(Number(b.validity_days??365))),
   expiry_date:b.expiry_date||null};
  await q(`INSERT INTO settings(k,v,updated_by) VALUES('loyalty',?,?)
   ON DUPLICATE KEY UPDATE v=VALUES(v),updated_by=VALUES(updated_by)`,
   [JSON.stringify(cfg),req.user.id]);
  await audit(req,'Loyalty Settings',JSON.stringify(cfg));return{ok:true,loyalty:cfg};});
 // Per-user preferences (theme/mode/label orientation/paper size):
 // stored server-side so a device change keeps the same look.
 app.put('/me/preferences',async req=>{
  const b=req.body||{};const pref={};
  if(['mono','emerald','royal','violet','sunset','rose'].includes(b.colorTheme))pref.colorTheme=b.colorTheme;
  if(['light','dark'].includes(b.mode))pref.mode=b.mode;
  if(['landscape','portrait'].includes(b.labelOrient))pref.labelOrient=b.labelOrient;
  if(['58mm','80mm','A5','A4'].includes(b.paperSize))pref.paperSize=b.paperSize;
  if(b.reportCols&&typeof b.reportCols==='object'&&!Array.isArray(b.reportCols)){
   const rc={};
   for(const [route,cols] of Object.entries(b.reportCols).slice(0,20)){
    if(!/^[a-z0-9_-]{1,60}$/i.test(route)||!Array.isArray(cols))continue;
    rc[route]=cols.filter(x=>typeof x==='string'&&x.length<=60).slice(0,40);}
   pref.reportCols=rc;}
  const cur=await one(`SELECT v FROM settings WHERE k=?`,['pref_'+req.user.id]);
  let old={};try{old=cur?JSON.parse(cur.v):{}}catch{}
  const merged={...old,...pref};
  await q(`INSERT INTO settings(k,v,updated_by) VALUES(?,?,?)
   ON DUPLICATE KEY UPDATE v=VALUES(v),updated_by=VALUES(updated_by)`,
   ['pref_'+req.user.id,JSON.stringify(merged),req.user.id]);
  return{ok:true,preferences:merged};});
 app.get('/activity-logs',{preHandler:requirePerm('activitylogs','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'l.branch_id');
  const p=paging(req.query);const where=[scope.sql];const args=[...scope.params];
  if(req.query.from||req.query.to){const{from,to}=dateRange(req.query);
   where.push('DATE(l.created_at) BETWEEN ? AND ?');args.push(from,to);}
  if(id(req.query.user_id)){where.push('l.user_id=?');args.push(id(req.query.user_id));}
  if(req.query.search){where.push('(l.action LIKE ? OR l.details LIKE ?)');
   const l=like(req.query.search);args.push(l,l);}
  const total=(await one(`SELECT COUNT(*) c FROM activity_logs l WHERE ${where.join(' AND ')}`,args)).c;
  const rows=await q(`SELECT l.*,u.full_name user_name,u.username,b.name branch_name
   FROM activity_logs l LEFT JOIN users u ON u.id=l.user_id
   LEFT JOIN branches b ON b.id=l.branch_id
   WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return pageOut(rows,total,p);});
 app.get('/global-search',{preHandler:requirePerm('home','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const term=clean(req.query.q||req.query.search,100);
  if(!term)return{data:[]};const l=like(term);
  const scope=branchScope(req,'i.branch_id');
  // Customers/suppliers: own branch + global only, and only with
  // the matching view permission (home view alone reveals nothing).
  const custScope=entityScope(req,'branch_id');
  const canCust=can(req.user,'customerdue','view')
   ||can(req.user,'customerlist','view');
  const canSup=can(req.user,'supplier','view');
  const [invoices,customers,products,suppliers]=await Promise.all([
   q(`SELECT i.id,i.invoice_no,i.customer_name,i.total_bill,i.due,i.sale_date
     FROM invoices i WHERE i.status='completed' AND ${scope.sql}
       AND (i.invoice_no LIKE ? OR i.customer_name LIKE ? OR i.customer_mobile LIKE ?)
     ORDER BY i.id DESC LIMIT 8`,[...scope.params,l,l,l]),
   canCust?q(`SELECT id,name,mobile FROM customers WHERE status='active'
     AND ${custScope.sql} AND (name LIKE ? OR mobile LIKE ?) LIMIT 8`,
     [...custScope.params,l,l]):Promise.resolve([]),
   q(`SELECT id,name,barcode,sell_price FROM products WHERE status='active'
     AND (name LIKE ? OR barcode LIKE ?) LIMIT 8`,[l,l]),
   canSup?q(`SELECT id,company_name,mobile FROM suppliers WHERE status='active'
     AND ${custScope.sql} AND (company_name LIKE ? OR mobile LIKE ?) LIMIT 8`,
     [...custScope.params,l,l]):Promise.resolve([])]);
  return{invoices,customers,products,suppliers};});
 app.get('/deleted-reports',{preHandler:requirePerm('deletedreports','view')},async req=>{
  resolveBranch(req,req.query.branch_id);
  const scope=branchScope(req,'d.branch_id');const p=paging(req.query);
  const where=[scope.sql];const args=[...scope.params];
  if(req.query.from||req.query.to){const{from,to}=dateRange(req.query);
   where.push('DATE(d.deleted_at) BETWEEN ? AND ?');args.push(from,to);}
  const types=['invoice','due_invoice','invoice_permanent','sale_return','purchase','expense',
   'due_collection','supplier_payment','transfer','opening_balance','closing_balance'];
  if(types.includes(req.query.type)){where.push('d.record_type=?');args.push(req.query.type);}
  if(req.query.q){where.push(`(d.record_no LIKE ? OR d.party_name LIKE ?
   OR d.cause LIKE ? OR d.deleted_by_name LIKE ? OR d.detail LIKE ?)`);
   const l=like(req.query.q);args.push(l,l,l,l,l);}
  const total=(await one(`SELECT COUNT(*) c FROM deleted_reports d
   WHERE ${where.join(' AND ')}`,args)).c;
  const rows=await q(`SELECT d.*,b.name branch_name,u.username deleted_by_username
   FROM deleted_reports d LEFT JOIN branches b ON b.id=d.branch_id
   LEFT JOIN users u ON u.id=d.deleted_by
   WHERE ${where.join(' AND ')} ORDER BY d.id DESC LIMIT ? OFFSET ?`,
   [...args,p.limit,p.offset]);
  return{...pageOut(rows,total,p),deleted_reports:rows};});
};
