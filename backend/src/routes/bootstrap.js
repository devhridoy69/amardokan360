'use strict';
const {dhakaToday}=require('../dhaka-date');
/* GET /api/bootstrap — one parallel call for frontend first load.
   Every section is permission-gated (forbidden => [] / null, never 403 for
   the whole call) and branch-locked via resolveBranch/branchScope, exactly
   like the individual endpoints. ?branch_id= selects a branch (admin: any,
   others: assigned only, foreign => 403); omitted = all allowed branches.
   Also hosts minimal endpoints that had no route/table before:
   supplier-groups + income/expense heads (settings-backed name lists),
   GET /transfers, GET /product-damage. */
const {q,one}=require('../db');
const {requireAuth,requirePerm,resolveBranch,branchScope,entityScope}=require('../middleware');
const {can,sanitizePerms,dashCard,preset,dashboardScope}=require('../permissions');
const {clean,reqStr,notFound,dateRange,audit,conflict}=require('../helpers');
const {cents,taka}=require('../money');
const {totalsQueries}=require('../totals');
const {RESERVED_SQL}=require('../reserve');
const parseJson=v=>{if(v==null)return null;
 if(typeof v!=='string')return v;try{return JSON.parse(v);}catch{return v;}};
const asArray=v=>{const p=parseJson(v);return Array.isArray(p)?p:[];};
// Settings keys a non-businessinfo user may still see (receipt/POS needs).
const SAFE_SETTINGS=['business','business_info','shop','logo','receipt',
 'loyalty','default_account_id','default_account','default_customer',
 'vat','currency','menu_layout','invoice_template'];
const LOYALTY_DEFAULTS={enabled:true,money_amount:100,points:1,
 validity_days:365,expiry_date:null};
// Settings-backed name lists (no dedicated table): ['Name',...] JSON.
async function getNameList(key){
 const s=await one(`SELECT v FROM settings WHERE k=?`,[key]).catch(()=>null);
 return s?asArray(s.v).filter(x=>typeof x==='string'&&x):[];}
async function setNameList(key,list,userId){
 await q(`INSERT INTO settings(k,v,updated_by) VALUES(?,?,?)
  ON DUPLICATE KEY UPDATE v=VALUES(v),updated_by=VALUES(updated_by)`,
  [key,JSON.stringify(list),userId]);}
const dedupe=list=>{const seen=new Set(),out=[];
 for(const n of list){const k=n.toLowerCase();
  if(!seen.has(k)){seen.add(k);out.push(n);}}return out;};

module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/bootstrap',async req=>{
  const branchId=resolveBranch(req,req.query.branch_id);
  const u=req.user,view=p=>can(u,p,'view');
  const{from,to}=req.query.from||req.query.to?dateRange(req.query)
   :{from:dhakaToday(),to:dhakaToday()};
  const sc=col=>branchScope(req,col);
  // cond ? run query now : resolve empty — all started before Promise.all.
  const P=(cond,fn,empty=[])=>cond?fn():Promise.resolve(empty);
  // Optional-module isolation: one broken module (e.g. HRM table missing
  // after a partial migration) must never take Dashboard/POS down.
  // The section returns empty + a safe exact reason in section_errors;
  // only core sections (branches/products/customers/accounts/settings/
  // dashboard/sales) still fail the whole bootstrap as API DOWN.
  const sectionErrors={};
  const safeReason=(name,e)=>{
   const msg=String(e&&e.sqlMessage||e&&e.message||'');
   const tbl=msg.match(/Table '[^']*\.([A-Za-z0-9_]+)' doesn't exist/);
   if(e&&e.code==='ER_NO_SUCH_TABLE'||tbl)return{code:'MISSING_TABLE',
    table:tbl?tbl[1]:null,endpoint:'GET /api/bootstrap',
    message:`Database table is missing${tbl?': '+tbl[1]:''}. This module needs the latest deploy/migration; other modules keep working.`};
   const col=msg.match(/Unknown column '([A-Za-z0-9_.]+)'/);
   if(e&&e.code==='ER_BAD_FIELD_ERROR'||col)return{code:'MISSING_COLUMN',
    column:col?col[1]:null,endpoint:'GET /api/bootstrap',
    message:`Database column is missing${col?': '+col[1]:''}. This module needs the latest deploy/migration; other modules keep working.`};
   if(e&&/TIMEOUT|ETIMEDOUT|ECONNRESET|PROTOCOL_CONNECTION_LOST/.test(String(e.code||'')))
    return{code:'QUERY_TIMEOUT',endpoint:'GET /api/bootstrap',
     message:'This module data took too long to load from the database. Other modules keep working; press Retry.'};
   return{code:'DATABASE_ERROR',endpoint:'GET /api/bootstrap',
    message:'This module data could not be loaded from the database. Other modules keep working; press Retry.'};};
  const OPT=(name,cond,fn,empty=[])=>P(cond,fn,empty).catch(e=>{
   sectionErrors[name]=safeReason(name,e);
   req.log.error({err:e,section:name},'bootstrap optional section failed');
   return empty;});
  const invStatuses=view('recyclebin')
   ?`('completed','returned','deleted')`:`('completed','returned')`;
  const invScope=sc('i.branch_id'),plainScope=sc('branch_id');
  // Master entities: own branch + global only, never another branch.
  const custScope=entityScope(req,'c.branch_id');
  const supScope=(can(u,'purchase','create')||can(u,'purchase','edit')||can(u,'newproduct','create')||can(u,'newproduct','edit'))?{sql:'1=1',params:[]}:entityScope(req,'s.branch_id');
  const accScope=entityScope(req,'a.branch_id');
  const ledScope=sc('l.branch_id');
  const canProducts=view('newproduct')||view('productlist')||view('newinvoice');
  const crossTransfer=can(u,'stocktransfer','crossbranch');
  const canTransferProducts=canProducts||view('stocktransfer')
   ||view('stock')||view('stockcheck')||view('multishopstock')
   ||view('multishopdiscount')||view('barcode')||view('barcodecustom')
   ||view('purchase')||view('advancebooking')
   ||view('purchaserequisition')||can(u,'purchaserequisition','create')
   ||can(u,'purchaserequisition','print');
  // Cost/buy price strict: Super Admin or explicit Buy/Cost Price
  // tick ONLY (migration granted it to legacy cost viewers once, so
  // unticking it now hides cost for Admin/purchase users too).
  const canSeeCost=u.role==='superadmin'||view('costprice');
  const canBuyPrice=canSeeCost;
  const canBalanceReport=view('openingbalance')
   ||view('closingbalance')||view('statement');
  const canCustomers=view('customerlist')||view('newcustomer')
   ||view('customerdue')||view('todaysdue')||view('newinvoice');
  const canSuppliers=view('supplier')||view('purchase')||view('supplierpayment')||can(u,'newproduct','create')||can(u,'newproduct','edit');
  // Account balance/opening only with New Account or Statement view;
  // other account pickers (POS, due payment, expense, ...) get minimal
  // id/name/branch rows with no balance.
  const canAccountBalance=view('newaccount')||view('statement')
   ||view('openingbalance')
   ||view('closingbalance')||view('paychannelreport');
  const canAccounts=canAccountBalance||view('newinvoice')
   ||view('expense')||view('transfer')
   ||view('supplierpayment')||view('salary')||view('advancebooking')
   ||view('customerdue')||view('todaysdue')||view('customerlist')
   ||view('cashiershift')||view('purchase')
   ||view('openingbalance')||view('closingbalance');
  const canUsers=['admin','superadmin'].includes(u.role)||!!u.can_create_users
   ||view('users')||can(u,'users','edit');
  // Counter boss scope: Admin/Super Admin, or explicit Branch
  // Dashboard tick (migration grants it to legacy Manager-title
  // counter users once; role title alone grants nothing).
  const isBoss=['admin','superadmin'].includes(u.role)
   ||view('branchdashboard');
  const dashScope=dashboardScope(u);
  const selfOnly=dashScope.self&&!dashScope.branch;
  const selfId=Number(u.id)||0;
  const sPred=col=>selfOnly?` AND ${col}=${selfId}`:'';
  const dash=view('home');
  const dScope=sc('branch_id'),diScope=sc('i.branch_id'),dsScope=sc('bs.branch_id');
  const tickViewUsers=view('users')||can(u,'users','edit');
  const usersWhere=tickViewUsers&&(u.branch_ids||[]).length
   ?`WHERE u.created_by=? OR u.id=? OR (u.role NOT IN ('admin','superadmin')
      AND (u.branch_id IN (${u.branch_ids.map(()=>'?').join(',')})
       OR EXISTS(SELECT 1 FROM user_branches ub2 WHERE ub2.user_id=u.id
        AND ub2.branch_id IN (${u.branch_ids.map(()=>'?').join(',')}))))`
   :'WHERE u.created_by=? OR u.id=?';
  const usersArgs=tickViewUsers&&(u.branch_ids||[]).length
   ?[u.id,u.id,...u.branch_ids,...u.branch_ids]:[u.id,u.id];
  const [
   branches,users,products,stock,customers,suppliers,accounts,
   invoices,invoiceItems,purchases,purchaseItems,purchaseReturns,collections,expenses,
   supplierPayments,transfers,drafts,draftItems,settingsRows,
   productGroups,productUnits,customerGroups,supplierGroupNames,logs,deletedReports,
   stockUpdates,discountUpdates,damages,barcodeHistory,loyaltyHistory,
   dSales,dSold,dPurchase,dExpense,dDamage,dCollection,dSupplierPay,
   dCash,dStock,dBranches,dLedgerDaily,dAccountOpening,dOpeningRecords,balanceRows,
   openingBalances,openingAdjustments,closingBalances,posTodaySales,counterBalances,exchangesList,
   warehouses,warehouseStock,stockTransfers,stockTransferItems,deliveryMen,cashierShifts,employees,
   attendance,salaryPayments,advanceBookings,advanceBookingItems,quotations,quotationItems,purchaseRequisitions,purchaseRequisitionItems,racks,
   productRacks,transferBranches,roles,customBarcodes,hrmShiftSettings,leaveRequests,holidays,employeeAdvances,payrolls,payrollItems,shiftSwaps,hrmShifts,invoiceEditLog,purchaseDrafts,
  ]=await Promise.all([
   ['admin','superadmin'].includes(u.role)
    ?q(`SELECT * FROM branches ORDER BY id`)
    :u.branch_ids.length
     ?q(`SELECT * FROM branches WHERE id IN (${u.branch_ids.map(()=>'?').join(',')}) ORDER BY id`,u.branch_ids)
     :Promise.resolve([]),
   P(canUsers,()=>q(`SELECT u.id,u.username,u.full_name,u.email,u.mobile,u.role,u.role_id,
     r.name role_name,r.slug role_slug,r.is_system role_is_system,
     r.permissions role_permissions,
     u.branch_id,u.status,u.last_login_at,u.created_at,u.can_create_users,u.created_by,b.name branch_name,
     (SELECT JSON_ARRAYAGG(ub.branch_id) FROM user_branches ub WHERE ub.user_id=u.id) branch_ids,
     (SELECT JSON_OBJECTAGG(up.page,up.actions) FROM user_permissions up WHERE up.user_id=u.id) permissions
     FROM users u LEFT JOIN branches b ON b.id=u.branch_id LEFT JOIN roles r ON r.id=u.role_id
     ${['admin','superadmin'].includes(u.role)?'':usersWhere} ORDER BY u.id LIMIT 500`,
     ['admin','superadmin'].includes(u.role)?[]:usersArgs)),
   // No buy-price permission (e.g. POS-only): minimal product fields
   // with buy_price 0, never the real purchase price.
   P(canTransferProducts,()=>q(canBuyPrice
     ?`SELECT * FROM products WHERE status='active' ORDER BY name LIMIT 10000`
     :`SELECT id,name,barcode,group_name,supplier_name,unit,description,0 buy_price,
       sell_price,alert_qty,status FROM products WHERE status='active'
       ORDER BY name LIMIT 10000`)),
   // Cross-branch permission: branch-wise stock detail for every branch
   // (transfer need only); otherwise own-branch scope as before.
   P(canTransferProducts,()=>crossTransfer
     ?q(`SELECT bs.*,${RESERVED_SQL} reserved_qty,b.name branch_name FROM branch_stock bs
       JOIN branches b ON b.id=bs.branch_id`)
     :q(`SELECT bs.*,${RESERVED_SQL} reserved_qty,b.name branch_name FROM branch_stock bs
       JOIN branches b ON b.id=bs.branch_id WHERE ${sc('bs.branch_id').sql}`,
       sc('bs.branch_id').params)),
   P(canCustomers,()=>q(`SELECT c.*,
     COALESCE((SELECT SUM(ma.amount) FROM money_allocations ma
       WHERE ma.party_type='customer' AND ma.party_id=c.id
       AND ma.target_type='opening'),0) opening_allocated,
     c.opening_due+COALESCE((SELECT SUM(i.due) FROM invoices i
       WHERE i.customer_id=c.id AND i.status='completed'
       AND ${sc('i.branch_id').sql}),0) previous_due
     FROM customers c WHERE c.status='active' AND ${custScope.sql}
     ORDER BY c.name LIMIT 10000`,
     [...sc('i.branch_id').params,...custScope.params])),
   P(canSuppliers,()=>q(`SELECT s.*,
     COALESCE((SELECT SUM(ma.amount) FROM money_allocations ma
       WHERE ma.party_type='supplier' AND ma.party_id=s.id
       AND ma.target_type='opening'),0) opening_allocated,
     s.opening_due+COALESCE((SELECT SUM(p.due) FROM purchases p
       WHERE p.supplier_id=s.id AND p.status='completed'
       AND ${sc('p.branch_id').sql}),0) total_due
     FROM suppliers s WHERE s.status='active' AND ${supScope.sql}
     ORDER BY s.company_name LIMIT 10000`,
     [...sc('p.branch_id').params,...supScope.params])),
   // Accounts: own branch + global; a global account's balance sums
   // only ledger rows of branches the user can access.
   P(canAccounts,()=>q(canAccountBalance
     ?`SELECT a.*,a.opening_balance+COALESCE(
       (SELECT SUM(l.amount) FROM cash_ledger l WHERE l.account_id=a.id
        AND l.type NOT IN ('advance_booking','advance_refund')
        AND ${ledScope.sql}),0) balance
       FROM accounts a WHERE a.status='active' AND ${accScope.sql} ORDER BY a.id`
     :`SELECT a.id,a.name,a.branch_id,a.status,a.icon FROM accounts a
       WHERE a.status='active' AND ${accScope.sql} ORDER BY a.id`,
     canAccountBalance?[...ledScope.params,...accScope.params]
      :accScope.params)),
   P(view('invoicelist')||view('customerdue')||view('todaysdue')||view('customerlist')||view('salesreturnreport')||view('returnlist')||view('exchangereturn')||view('salesreport')||view('monthlysales')||view('salesstatement'),()=>q(`SELECT i.*,b.name branch_name,
     i.payment-COALESCE((SELECT SUM(ip.amount) FROM invoice_payments ip WHERE ip.invoice_id=i.id),0) initial_payment,0 points_earned,0 points_used,
     DATE_FORMAT(i.sale_date,'%Y-%m-%d') sale_date_dhaka,
     DATE_FORMAT(i.return_date,'%Y-%m-%d') return_date_dhaka,
     CASE WHEN i.status='returned' THEN DATE_FORMAT(i.return_date,'%Y-%m-%d')
       WHEN COALESCE(i.returned_amount,0)>0
        THEN DATE_FORMAT(i.return_date,'%Y-%m-%d')
       ELSE DATE_FORMAT(i.sale_date,'%Y-%m-%d') END history_date,
     CASE WHEN i.status='completed' AND COALESCE(i.returned_amount,0)>0
       THEN DATE_FORMAT(i.return_date,'%Y-%m-%d') END exchange_date,
     u.full_name created_by_name,u.username created_by_username,
     COALESCE(i.returned_by,
       (SELECT l.user_id FROM activity_logs l WHERE l.action IN ('Sale Return','Exchange')
         AND l.details=i.invoice_no ORDER BY l.id DESC LIMIT 1),
       (SELECT l.created_by FROM cash_ledger l WHERE l.ref_type='invoice' AND l.ref_id=i.id
         AND l.type IN ('sale_return','exchange_refund','exchange_payment')
         ORDER BY l.id DESC LIMIT 1),i.created_by) returned_by_resolved,
     ru.full_name returned_by_name,ru.username returned_by_username FROM invoices i
     JOIN branches b ON b.id=i.branch_id LEFT JOIN users u ON u.id=i.created_by
     LEFT JOIN users ru ON ru.id=COALESCE(i.returned_by,
       (SELECT l.user_id FROM activity_logs l WHERE l.action IN ('Sale Return','Exchange')
         AND l.details=i.invoice_no ORDER BY l.id DESC LIMIT 1),
       (SELECT l.created_by FROM cash_ledger l WHERE l.ref_type='invoice' AND l.ref_id=i.id
         AND l.type IN ('sale_return','exchange_refund','exchange_payment')
         ORDER BY l.id DESC LIMIT 1),i.created_by)
     WHERE ${invScope.sql} AND i.status IN ${invStatuses}
     ORDER BY i.id DESC LIMIT 200`,invScope.params)),
   P(view('invoicelist')||view('customerdue')||view('todaysdue')||view('customerlist')||view('salesreturnreport')||view('returnlist')||view('exchangereturn')||view('salesreport')||view('monthlysales')||view('salesstatement'),()=>q(`SELECT ii.* FROM invoice_items ii
     JOIN (SELECT id FROM invoices WHERE ${plainScope.sql}
       AND status IN ${invStatuses} ORDER BY id DESC LIMIT 200) recent
       ON recent.id=ii.invoice_id`,plainScope.params)),
   P(view('purchaseinvoicelist')||view('purchasereturnlist'),()=>q(`SELECT p.*,b.name branch_name,
     w.name warehouse_name,
     COALESCE((SELECT -SUM(l.amount) FROM cash_ledger l
       WHERE l.ref_type='purchase' AND l.ref_id=p.id AND l.type='purchase'),0) initial_payment,
     u.full_name created_by_name FROM purchases p
     JOIN branches b ON b.id=p.branch_id LEFT JOIN warehouses w ON w.id=p.warehouse_id
     LEFT JOIN users u ON u.id=p.created_by
     WHERE ${sc('p.branch_id').sql} AND p.status!='deleted'
     ORDER BY p.id DESC LIMIT 200`,sc('p.branch_id').params)),
   P(view('purchaseinvoicelist')||view('purchasereturnlist'),()=>q(`SELECT pi.*,pr.barcode,pi.buy_price price,
     pi.sell_price rate FROM purchase_items pi
     LEFT JOIN products pr ON pr.id=pi.product_id
     JOIN (SELECT id FROM purchases WHERE ${plainScope.sql}
       AND status!='deleted' ORDER BY id DESC LIMIT 200) recent
       ON recent.id=pi.purchase_id`,plainScope.params)),
   P(view('purchasereturnlist')||view('purchaseinvoicelist'),()=>q(`SELECT pi.id,p.id purchase_id,
     p.purchase_no,p.branch_id,b.name branch_name,p.supplier_id,p.supplier_name,
     DATE_FORMAT(p.return_date,'%Y-%m-%d') date,pi.product_name product,
     pi.returned_qty qty,pi.buy_price price,
     CASE WHEN p.returned_amount>0 AND COALESCE((SELECT SUM(x.returned_qty*x.buy_price)
       FROM purchase_items x WHERE x.purchase_id=p.id AND x.returned_qty>0),0)>0
       THEN ROUND(p.returned_amount*(pi.returned_qty*pi.buy_price)/
         (SELECT SUM(x.returned_qty*x.buy_price) FROM purchase_items x
          WHERE x.purchase_id=p.id AND x.returned_qty>0),2)
       ELSE ROUND(pi.returned_qty*pi.buy_price,2) END amount,
     p.returned_amount,p.due,p.supplier_note note
     FROM purchases p JOIN branches b ON b.id=p.branch_id
     JOIN purchase_items pi ON pi.purchase_id=p.id AND pi.returned_qty>0
     WHERE ${sc('p.branch_id').sql} AND p.status!='deleted'
     ORDER BY p.return_date DESC,p.id DESC,pi.id LIMIT 500`,sc('p.branch_id').params)),
   P(view('customerdue')||view('todaysdue')||view('customerlist'),()=>q(`SELECT c.*,cu.name customer_name,
     cu.mobile customer_mobile,a.name account_name,
     COALESCE((SELECT SUM(ma.amount) FROM money_allocations ma
       WHERE ma.source_type='collection' AND ma.source_id=c.id
       AND ma.target_type='opening'),0) opening_applied,
     u.full_name created_by_name FROM collections c
     JOIN customers cu ON cu.id=c.customer_id
     LEFT JOIN accounts a ON a.id=c.account_id
     LEFT JOIN users u ON u.id=c.created_by
     WHERE ${sc('c.branch_id').sql} ORDER BY c.id DESC LIMIT 200`,
     sc('c.branch_id').params)),
   P(view('expense'),()=>q(`SELECT e.*,b.name branch_name,
     u.full_name created_by_name FROM expenses e
     LEFT JOIN branches b ON b.id=e.branch_id
     LEFT JOIN users u ON u.id=e.created_by
     WHERE ${sc('e.branch_id').sql} AND e.status='active'
     ORDER BY e.id DESC LIMIT 200`,sc('e.branch_id').params)),
   P(view('supplierpayment')||view('supplier'),()=>q(`SELECT sp.*,s.company_name supplier_name,
     pu.purchase_no,
     COALESCE((SELECT SUM(ma.amount) FROM money_allocations ma
       WHERE ma.source_type='supplier_payment' AND ma.source_id=sp.id
       AND ma.target_type='opening'),0) opening_applied,
     a.name account_name,
     u.full_name created_by_name FROM supplier_payments sp
     JOIN suppliers s ON s.id=sp.supplier_id
     LEFT JOIN purchases pu ON pu.id=sp.purchase_id
     LEFT JOIN accounts a ON a.id=sp.account_id
     LEFT JOIN users u ON u.id=sp.created_by
     WHERE ${sc('sp.branch_id').sql} ORDER BY sp.id DESC LIMIT 200`,
     sc('sp.branch_id').params)),
   P(view('transfer'),()=>q(`SELECT t.*,fa.name from_account_name,
     ta.name to_account_name,u.full_name created_by_name FROM transfers t
     JOIN accounts fa ON fa.id=t.from_account_id
     JOIN accounts ta ON ta.id=t.to_account_id
     LEFT JOIN users u ON u.id=t.created_by
     WHERE ${sc('t.branch_id').sql} ORDER BY t.id DESC LIMIT 200`,
     sc('t.branch_id').params)),
   P(view('draftlist'),()=>q(`SELECT i.*,b.name branch_name,u.full_name created_by_name
     FROM invoices i JOIN branches b ON b.id=i.branch_id
     LEFT JOIN users u ON u.id=i.created_by
     WHERE i.status='draft' AND ${invScope.sql}${u.role==='staff'?` AND i.created_by=${Number(u.id)}`:''}
     ORDER BY i.id DESC LIMIT 200`,invScope.params)),
   P(view('draftlist'),()=>q(`SELECT ii.* FROM invoice_items ii
     JOIN (SELECT id FROM invoices WHERE ${plainScope.sql}
       AND status='draft'${u.role==='staff'?` AND created_by=${Number(u.id)}`:''}
       ORDER BY id DESC LIMIT 200) recent
       ON recent.id=ii.invoice_id`,plainScope.params)),
   q(`SELECT k,v,updated_at FROM settings`),
   OPT('product_groups',view('productgroup')||view('newproduct'),
    ()=>q(`SELECT * FROM product_groups ORDER BY name`)),
   OPT('product_units',view('productunit')||canProducts||view('purchase'),
    ()=>q(`SELECT * FROM product_units ORDER BY name`)),
   OPT('customer_groups',view('newgroup')||view('newcustomer')||view('customerlist')||view('salesreport')||view('monthlysales')||view('salesstatement'),
    ()=>q(`SELECT * FROM customer_groups ORDER BY name`)),
   OPT('supplier_groups',canSuppliers,()=>q(`SELECT DISTINCT group_name FROM suppliers s
     WHERE s.status='active' AND s.group_name IS NOT NULL AND s.group_name!=''
     AND ${supScope.sql}`,supScope.params)),
   OPT('logs',view('activitylogs'),()=>q(`SELECT l.*,u.full_name user_name,u.username,
     u.role user_role,r.name role_name,b.name branch_name FROM activity_logs l
     LEFT JOIN users u ON u.id=l.user_id
     LEFT JOIN roles r ON r.id=u.role_id
     LEFT JOIN branches b ON b.id=l.branch_id
     WHERE ${sc('l.branch_id').sql} ORDER BY l.id DESC LIMIT 300`,
     sc('l.branch_id').params)),
   OPT('deleted_reports',view('deletedreports'),()=>q(`SELECT d.*,
     b.name branch_name,u.username deleted_by_username FROM deleted_reports d
     LEFT JOIN branches b ON b.id=d.branch_id
     LEFT JOIN users u ON u.id=d.deleted_by
     WHERE ${sc('d.branch_id').sql} ORDER BY d.id DESC LIMIT 500`,
     sc('d.branch_id').params)),
   OPT('stock_updates',view('multishopstock'),()=>q(`SELECT t.*,p.name product_name,p.barcode,
     b.name branch_name,u.full_name updated_by FROM stock_updates t
     JOIN products p ON p.id=t.product_id JOIN branches b ON b.id=t.branch_id
     LEFT JOIN users u ON u.id=t.created_by
     WHERE ${sc('t.branch_id').sql} ORDER BY t.created_at DESC LIMIT 100`,
     sc('t.branch_id').params)),
   OPT('discount_updates',view('multishopdiscount'),()=>q(`SELECT t.*,p.name product_name,p.barcode,
     b.name branch_name,u.full_name updated_by FROM discount_updates t
     JOIN products p ON p.id=t.product_id JOIN branches b ON b.id=t.branch_id
     LEFT JOIN users u ON u.id=t.created_by
     WHERE ${sc('t.branch_id').sql} ORDER BY t.created_at DESC LIMIT 100`,
     sc('t.branch_id').params)),
   OPT('damages',view('productdamage'),()=>q(`SELECT d.*,p.name product_name,
     b.name branch_name,u.full_name created_by_name FROM product_damage d
     JOIN products p ON p.id=d.product_id JOIN branches b ON b.id=d.branch_id
     LEFT JOIN users u ON u.id=d.created_by
     WHERE ${sc('d.branch_id').sql} ORDER BY d.id DESC LIMIT 200`,
     sc('d.branch_id').params)),
   OPT('barcode_history',view('barcode')||view('barcodecustom'),()=>q(`SELECT bh.*,u.full_name printed_by
     FROM barcode_history bh LEFT JOIN users u ON u.id=bh.created_by
     WHERE ${sc('bh.branch_id').sql} ORDER BY bh.id DESC LIMIT 50`,
     sc('bh.branch_id').params)),
   OPT('loyalty_history',false,()=>q(`SELECT ph.*,c.name customer_name,
     u.full_name created_by_name FROM point_history ph
     JOIN customers c ON c.id=ph.customer_id
     LEFT JOIN users u ON u.id=ph.created_by ORDER BY ph.id DESC LIMIT 100`)),
   // Dashboard aggregates — same numbers/shape as GET /dashboard.
   // Net: gross sale by sale_date/seller - return by return_date/
   // returner + exchange diff by exchange_date/exchanger.
   P(dash,()=>one(`SELECT
     COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0)
      -COALESCE((SELECT SUM(r.total_bill) FROM invoices r
         WHERE r.status='returned' AND r.return_date BETWEEN ? AND ?
          AND ${sc('r.branch_id').sql}${sPred('r.returned_by')}),0)
      +COALESCE((SELECT SUM(CAST(JSON_UNQUOTE(
         JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2)))
         FROM activity_logs l WHERE l.action='Exchange'
          AND l.meta IS NOT NULL
          AND EXISTS (SELECT 1 FROM invoices inv WHERE inv.id=
           CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
           AND inv.status IN ('completed','returned'))
          AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
           BETWEEN ? AND ? AND ${sc('l.branch_id').sql}${sPred('l.user_id')}),0)
      +COALESCE((SELECT SUM(cl.amount) FROM cash_ledger cl
         JOIN invoices inv ON inv.id=cl.ref_id
          AND inv.status IN ('completed','returned')
         WHERE cl.ref_type='invoice'
          AND cl.type IN ('exchange_payment','exchange_refund')
          AND cl.entry_date BETWEEN ? AND ?
          AND ${sc('cl.branch_id').sql}${sPred('cl.created_by')}
          AND NOT EXISTS (SELECT 1 FROM activity_logs l2
           WHERE l2.action='Exchange' AND l2.meta IS NOT NULL
            AND CAST(JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.invoice_id'))
             AS UNSIGNED)=cl.ref_id
            AND JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.exchange_date'))
             =DATE_FORMAT(cl.entry_date,'%Y-%m-%d'))),0) sales,
     COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0) gross_sales,
     COALESCE((SELECT SUM(r.total_bill) FROM invoices r
       WHERE r.status='returned' AND r.return_date BETWEEN ? AND ?
        AND ${sc('r.branch_id').sql}${sPred('r.returned_by')}),0) return_sales,
     COALESCE(SUM(i.payment),0) received,COALESCE(SUM(i.due),0) due,
     COUNT(*) invoices,
     COALESCE(SUM((i.total_bill-COALESCE(ex.diff,0))
       -(i.cost_total-COALESCE(ex.cost_diff,0))),0)
      -COALESCE((SELECT SUM(r.total_bill-r.cost_total) FROM invoices r
         WHERE r.status='returned' AND r.return_date BETWEEN ? AND ?
          AND ${sc('r.branch_id').sql}${sPred('r.returned_by')}),0)
      +COALESCE((SELECT SUM(CAST(JSON_UNQUOTE(
         JSON_EXTRACT(l.meta,'$.profit_diff')) AS DECIMAL(14,2)))
         FROM activity_logs l WHERE l.action='Exchange'
          AND l.meta IS NOT NULL
          AND EXISTS (SELECT 1 FROM invoices inv WHERE inv.id=
           CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
           AND inv.status IN ('completed','returned'))
          AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
           BETWEEN ? AND ? AND ${sc('l.branch_id').sql}${sPred('l.user_id')}),0) profit,
     COALESCE(SUM(i.vat-COALESCE(ex.vat_diff,0)),0)
      -COALESCE((SELECT SUM(r.vat) FROM invoices r
         WHERE r.status='returned' AND r.return_date BETWEEN ? AND ?
          AND ${sc('r.branch_id').sql}${sPred('r.returned_by')}),0)
      +COALESCE((SELECT SUM(CAST(JSON_UNQUOTE(
         JSON_EXTRACT(l.meta,'$.vat_diff')) AS DECIMAL(14,2)))
         FROM activity_logs l WHERE l.action='Exchange'
          AND l.meta IS NOT NULL
          AND EXISTS (SELECT 1 FROM invoices inv WHERE inv.id=
           CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
           AND inv.status IN ('completed','returned'))
          AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
           BETWEEN ? AND ? AND ${sc('l.branch_id').sql}${sPred('l.user_id')}),0) vat,
     COALESCE(SUM(i.transport-COALESCE(ex.transport_diff,0)),0)
      -COALESCE((SELECT SUM(r.transport) FROM invoices r
         WHERE r.status='returned' AND r.return_date BETWEEN ? AND ?
          AND ${sc('r.branch_id').sql}${sPred('r.returned_by')}),0) transport,
     COALESCE(SUM(i.points_earned-COALESCE(ex.points_diff,0)),0)
      -COALESCE((SELECT SUM(r.points_earned) FROM invoices r
         WHERE r.status='returned' AND r.return_date BETWEEN ? AND ?
          AND ${sc('r.branch_id').sql}${sPred('r.returned_by')}),0)
      +COALESCE((SELECT SUM(CAST(JSON_UNQUOTE(
         JSON_EXTRACT(l.meta,'$.points_diff')) AS DECIMAL(14,2)))
         FROM activity_logs l WHERE l.action='Exchange'
          AND l.meta IS NOT NULL
          AND EXISTS (SELECT 1 FROM invoices inv WHERE inv.id=
           CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
           AND inv.status IN ('completed','returned'))
          AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
           BETWEEN ? AND ? AND ${sc('l.branch_id').sql}${sPred('l.user_id')}),0) points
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
      AND i.sale_date BETWEEN ? AND ? AND ${diScope.sql}${sPred('i.created_by')}`,
     [from,to,...sc('r.branch_id').params,from,to,...sc('l.branch_id').params,
      from,to,...sc('cl.branch_id').params,
      from,to,...sc('r.branch_id').params,
      from,to,...sc('r.branch_id').params,from,to,...sc('l.branch_id').params,
      from,to,...sc('r.branch_id').params,from,to,...sc('l.branch_id').params,
      from,to,...sc('r.branch_id').params,
      from,to,...sc('r.branch_id').params,from,to,...sc('l.branch_id').params,
      from,to,...diScope.params]),null),
   P(dash,()=>one(`SELECT
     COALESCE(SUM(CASE WHEN i.status='returned' THEN ii.qty
       ELSE ii.qty-ii.returned_qty END),0)
     -COALESCE((SELECT SUM(ii2.qty) FROM invoice_items ii2
        JOIN invoices i2 ON i2.id=ii2.invoice_id
        WHERE i2.status='returned' AND i2.return_date BETWEEN ? AND ?
         AND ${sc('i2.branch_id').sql}${sPred('i2.returned_by')}),0) qty
     FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
     WHERE i.status IN ('completed','returned')
      AND i.sale_date BETWEEN ? AND ? AND ${diScope.sql}${sPred('i.created_by')}`,
     [from,to,...sc('i2.branch_id').params,from,to,...diScope.params]),null),
   P(dash,()=>one(`SELECT COALESCE(SUM(total_amount),0) total,
     COALESCE(SUM(payment),0) paid FROM purchases
     WHERE status='completed' AND purchase_date BETWEEN ? AND ? AND ${dScope.sql}${sPred('created_by')}`,
     [from,to,...dScope.params]),null),
   P(dash,()=>one(`SELECT COALESCE(SUM(amount),0) total FROM expenses
     WHERE status='active' AND expense_date BETWEEN ? AND ? AND ${dScope.sql}${sPred('created_by')}`,
     [from,to,...dScope.params]),null),
   P(dash,()=>one(`SELECT COALESCE(SUM(loss_amount),0) total FROM product_damage
     WHERE damage_date BETWEEN ? AND ? AND ${dScope.sql}${sPred('created_by')}`,
     [from,to,...dScope.params]),null),
   P(dash,()=>one(`SELECT COALESCE(SUM(amount),0) total FROM collections
     WHERE collection_date BETWEEN ? AND ? AND ${dScope.sql}${sPred('created_by')}`,
     [from,to,...dScope.params]),null),
   P(dash,()=>one(`SELECT COALESCE(SUM(amount),0) total FROM supplier_payments
     WHERE payment_date BETWEEN ? AND ? AND ${dScope.sql}${sPred('created_by')}`,
     [from,to,...dScope.params]),null),
   P(dash,()=>one(`SELECT COALESCE(SUM(amount),0) net,
     COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) total_in,
     COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) total_out,
      -- Purchase isolation: cash_flow excludes purchase/supplier-payment
      -- ledger rows; balance (net) keeps the full account ledger.
      COALESCE(SUM(CASE WHEN type NOT IN ('purchase','purchase_delete','purchase_return','supplier_payment','supplier_payment_delete','supplier_refund') THEN amount END),0) flow_net
     FROM cash_ledger WHERE type NOT IN ('advance_booking','advance_refund') AND entry_date BETWEEN ? AND ? AND ${dScope.sql}${sPred('created_by')}`,
     [from,to,...dScope.params]),null),
   P(dash,()=>one(`SELECT COALESCE(SUM(bs.qty),0) qty,
     COALESCE(SUM(bs.qty*p.buy_price),0) value,COUNT(DISTINCT p.id) products,
     SUM(CASE WHEN bs.qty<=p.alert_qty THEN 1 ELSE 0 END) warnings
     FROM branch_stock bs JOIN products p ON p.id=bs.product_id
     WHERE p.status='active' AND ${dsScope.sql}`,dsScope.params),null),
   P(dash,()=>q(`SELECT b.id,b.name,
     COALESCE(SUM(i.total_bill-COALESCE(ex.diff,0)),0)
      -COALESCE((SELECT SUM(r.total_bill) FROM invoices r
         WHERE r.branch_id=b.id AND r.status='returned'
          AND r.return_date BETWEEN ? AND ?${sPred('r.returned_by')}),0)
      +COALESCE((SELECT SUM(CAST(JSON_UNQUOTE(
         JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2)))
         FROM activity_logs l WHERE l.action='Exchange'
          AND l.meta IS NOT NULL
          AND EXISTS (SELECT 1 FROM invoices inv WHERE inv.id=
           CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
           AND inv.status IN ('completed','returned')) AND l.branch_id=b.id
          AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))
           BETWEEN ? AND ?${sPred('l.user_id')}),0) today_sales,
     COUNT(i.id) today_invoices FROM branches b
     LEFT JOIN invoices i ON i.branch_id=b.id
       AND i.status IN ('completed','returned')
       AND i.sale_date BETWEEN ? AND ?${sPred('i.created_by')}
     LEFT JOIN (SELECT
       CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
       SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff
      FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
      GROUP BY invoice_id) ex ON ex.invoice_id=i.id
     ${branchId?'WHERE b.id=?':!['admin','superadmin'].includes(u.role)&&u.branch_ids.length
       ?`WHERE b.id IN (${u.branch_ids.map(()=>'?').join(',')})`:''}
     GROUP BY b.id,b.name ORDER BY b.id`,
     [from,to,from,to,from,to,
      ...(branchId?[branchId]:!['admin','superadmin'].includes(u.role)?u.branch_ids:[])]),null),
   // Opening/Closing Balance cards: daily net from the single cash ledger
   // + account opening balances, branch-scoped (global rows included).
   // Frontend derives opening (before range) / closing (range end) for any
   // date range or branch switch without another request.
   P(dash,()=>q(`SELECT entry_date,branch_id,account_id,
     COALESCE(SUM(amount),0) net
     FROM cash_ledger WHERE type NOT IN ('advance_booking','advance_refund') AND (branch_id IS NULL OR ${dScope.sql})${sPred('created_by')}
     GROUP BY entry_date,branch_id,account_id ORDER BY entry_date`,
     dScope.params),null),
   // Per-account base opening = account opening_balance minus applied
   // Opening Balance entries; those entries travel separately with
   // their entry_date so the dashboard can anchor at that date
   // (ledger before the opening date must not reduce the opening).
   P(dash||canBalanceReport,()=>q(`SELECT a.id account_id,a.branch_id,
     a.opening_balance-COALESCE((SELECT SUM(CASE
       WHEN o.direction='payable' THEN -o.amount ELSE o.amount END)
      FROM opening_balances o WHERE o.account_id=a.id AND o.applied=1
       AND o.balance_type IN ('cash','bank_mfs')),0) opening
     FROM accounts a WHERE a.status='active'
     AND (a.branch_id IS NULL OR ${dScope.sql.replaceAll('branch_id','a.branch_id')})`,
     dScope.params),null),
   // Anchor scope by ACCOUNT scope, not entry branch: a global
   // account's anchor counts in every branch view (once), a branch
   // account's anchor only in its branch / all-account.
   P(dash||canBalanceReport,()=>q(`SELECT o.account_id,o.source_closing_id,
     a.branch_id,o.branch_id entry_branch_id,o.entry_date,
     CASE WHEN o.direction='payable' THEN -o.amount ELSE o.amount END delta
     FROM opening_balances o JOIN accounts a ON a.id=o.account_id
     WHERE o.account_id IS NOT NULL
      AND o.balance_type IN ('cash','bank_mfs')
      AND (o.applied=1 OR o.source_closing_id IS NOT NULL)
      AND (a.branch_id IS NULL OR ${dScope.sql.replaceAll('branch_id','a.branch_id')})
     ORDER BY o.entry_date,o.id`,dScope.params),null),
   // Opening & Closing Balance module: single cash ledger grouped by
   // date/branch/account/type; frontend derives account-wise opening,
   // receive/expense/supplier/refund/other and closing for any range.
   OPT('balance_rows',canBalanceReport,()=>q(`SELECT entry_date,branch_id,account_id,
     type,COALESCE(SUM(amount),0) amount FROM cash_ledger
     WHERE type NOT IN ('advance_booking','advance_refund') AND (branch_id IS NULL OR ${dScope.sql})
     GROUP BY entry_date,branch_id,account_id,type
     ORDER BY entry_date`,dScope.params)),
   // Salesman sees only his own counter rows; manager/admin see all
   // salesmen of the branch (who started with how much).
   // POS header chip: a POS (newinvoice) user without Opening Balance
   // view still gets ONLY his own counter opening rows, so he can see
   // how much he started with; boss all-rows needs openingbalance view.
   // POS header Today Sales chip: logged-in user's OWN net sales
   // today per branch (completed today minus whole returns done
   // today on older invoices). Own only, never other users' sales;
   // POS (newinvoice) permission is enough, no invoice-list needed.
   // POS Today chip: OWN net today per branch = gross sale today by
   // seller (completed+returned, pre-exchange) - returns today by
   // returner (any sale date) + exchange diff today by exchanger.
   OPT('pos_today_sales',view('newinvoice'),()=>{
    const bs=sc('i.branch_id');
    const day=/^\d{4}-\d{2}-\d{2}$/.test(req.query.today||'')
     ?req.query.today:dhakaToday();
    return q(
    `SELECT branch_id,COALESCE(SUM(amount),0) total FROM (
      SELECT i.branch_id,
       i.total_bill-COALESCE(ex.diff,0) amount
      FROM invoices i LEFT JOIN (SELECT
        CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.invoice_id')) AS UNSIGNED) invoice_id,
        SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(meta,'$.diff')) AS DECIMAL(14,2))) diff
       FROM activity_logs WHERE action='Exchange' AND meta IS NOT NULL
       GROUP BY invoice_id) ex ON ex.invoice_id=i.id
      WHERE ${bs.sql} AND i.status IN ('completed','returned')
       AND i.sale_date=? AND i.created_by=?
      UNION ALL
      SELECT i.branch_id,-i.total_bill FROM invoices i
      WHERE ${bs.sql} AND i.status='returned'
       AND i.return_date=? AND i.returned_by=?
      UNION ALL
      SELECT l.branch_id,
       CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.diff')) AS DECIMAL(14,2))
      FROM activity_logs l
      WHERE l.action='Exchange' AND l.meta IS NOT NULL
       AND EXISTS (SELECT 1 FROM invoices inv WHERE inv.id=
        CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
        AND inv.status IN ('completed','returned'))
       AND ${sc('l.branch_id').sql}
       AND JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.exchange_date'))=?
       AND l.user_id=?
      UNION ALL
      SELECT cl.branch_id,cl.amount FROM cash_ledger cl
      JOIN invoices inv ON inv.id=cl.ref_id
       AND inv.status IN ('completed','returned')
      WHERE cl.ref_type='invoice'
       AND cl.type IN ('exchange_payment','exchange_refund')
       AND ${sc('cl.branch_id').sql}
       AND cl.entry_date=? AND cl.created_by=?
       AND NOT EXISTS (SELECT 1 FROM activity_logs l2
        WHERE l2.action='Exchange' AND l2.meta IS NOT NULL
         AND CAST(JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.invoice_id'))
          AS UNSIGNED)=cl.ref_id
         AND JSON_UNQUOTE(JSON_EXTRACT(l2.meta,'$.exchange_date'))
          =DATE_FORMAT(cl.entry_date,'%Y-%m-%d'))
     ) ev GROUP BY branch_id`,
     [...bs.params,day,u.id,...bs.params,day,u.id,
      ...sc('l.branch_id').params,day,u.id,
      ...sc('cl.branch_id').params,day,u.id]);}),
   // Counter balances today: salesman own rows only; manager/admin
   // every salesman in allowed/active branch. Same row shape as
   // opening_balances (counter predicate only, no legacy anchors).
   OPT('counter_balances',view('newinvoice')||view('openingbalance'),()=>{
    const bs=sc('o.branch_id');
    const day=/^\d{4}-\d{2}-\d{2}$/.test(req.query.today||'')
     ?req.query.today:dhakaToday();
    const own=isBoss?{sql:'1=1',params:[]}:{sql:'o.salesman_user_id=?',params:[u.id]};
    return q(
    `SELECT o.*,b.name branch_name,a.name account_name,
      COALESCE(su.full_name,su.username) salesman_name,
      su.username salesman_username,
      COALESCE(cu.full_name,cu.username) created_by_name,
      DATE_FORMAT(o.entry_date,'%Y-%m-%d') date
     FROM opening_balances o
     JOIN branches b ON b.id=o.branch_id
     LEFT JOIN accounts a ON a.id=o.account_id
     LEFT JOIN users su ON su.id=o.salesman_user_id
     LEFT JOIN users cu ON cu.id=o.created_by
     WHERE ${bs.sql} AND ${own.sql} AND o.entry_date=?
      AND o.salesman_user_id IS NOT NULL AND o.shift_name IS NOT NULL
      AND o.source_closing_id IS NULL AND o.applied=0
      AND o.balance_type='cash'
     ORDER BY o.branch_id,o.salesman_user_id,o.shift_name,o.id`,
     [...bs.params,...own.params,day]);}),
   // Exchange history: exact audit-meta events (actual exchange date,
   // exchanger, returned/new items, diffs) + legacy synthesized rows
   // for pre-meta exchanges (cash diff only, legacy=1).
   OPT('exchanges',view('exchangereturn')||view('returnlist')
    ||view('salesreturnreport')||view('invoicelist'),async()=>{
    const bs=sc('l.branch_id');
    const rows=await q(
    `SELECT l.id,l.meta,l.branch_id,l.user_id created_by,
      u.full_name created_by_name,u.username created_by_username
     FROM activity_logs l LEFT JOIN users u ON u.id=l.user_id
     JOIN invoices inv ON inv.id=
      CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id')) AS UNSIGNED)
      AND inv.status IN ('completed','returned')
     WHERE l.action='Exchange' AND l.meta IS NOT NULL AND ${bs.sql}
     ORDER BY l.id DESC LIMIT 500`,bs.params);
    const out=[];
    for(const r of rows){let m=null;try{m=JSON.parse(r.meta);}catch{}
     if(!m)continue;
     out.push({id:r.id,exchange_no:'EXC-'+r.id,no:'EXC-'+r.id,
      exchange_date:m.exchange_date,date:m.exchange_date,
      invoice_id:m.invoice_id,invoice_no:m.invoice_no,
      invoice_date:m.sale_date,sale_date:m.sale_date,
      branch_id:m.branch_id??r.branch_id,
      customer_id:m.customer_id??null,
      customer_name:m.customer_name||'',
      customer_mobile:m.customer_mobile||'',
      returned_items:m.returned_items||[],new_items:m.new_items||[],
      returned_value:Number(m.returned_value||0),
      new_value:Number(m.new_value||0),diff:Number(m.diff||0),
      cash_diff:Number(m.cash_diff||0),due_diff:Number(m.due_diff||0),
      vat_diff:Number(m.vat_diff||0),
      transport_diff:Number(m.transport_diff||0),
      points_diff:0,
      profit_diff:canSeeCost?Number(m.profit_diff||0):0,
      cost_diff:canSeeCost?Number(m.cost_diff||0):0,
      created_by:r.created_by,exchanged_by:r.created_by,
      created_by_name:r.created_by_name||'',
      created_by_username:r.created_by_username||'',legacy:0});}
    const ibs=sc('i.branch_id');
    const legacy=await q(
    `SELECT i.id invoice_id,i.invoice_no,
      DATE_FORMAT(i.sale_date,'%Y-%m-%d') sale_date,
      DATE_FORMAT(i.return_date,'%Y-%m-%d') exchange_date,
      i.branch_id,i.customer_id,i.customer_name,i.customer_mobile,
      i.returned_amount,i.returned_by,
      ru.full_name returned_by_name,ru.username returned_by_username,
      COALESCE((SELECT SUM(cl.amount) FROM cash_ledger cl
        WHERE cl.ref_type='invoice' AND cl.ref_id=i.id
         AND cl.type IN ('exchange_payment','exchange_refund')),0) cash_diff
     FROM invoices i LEFT JOIN users ru ON ru.id=i.returned_by
     WHERE i.status='completed' AND COALESCE(i.returned_amount,0)>0
      AND ${ibs.sql}
      AND NOT EXISTS (SELECT 1 FROM activity_logs l
       WHERE l.action='Exchange' AND l.meta IS NOT NULL
        AND CAST(JSON_UNQUOTE(JSON_EXTRACT(l.meta,'$.invoice_id'))
         AS UNSIGNED)=i.id)
     ORDER BY i.return_date DESC,i.id DESC LIMIT 200`,ibs.params);
    for(const r of legacy)out.push({id:'legacy-'+r.invoice_id,
     exchange_no:'EXC-L'+r.invoice_id,no:'EXC-L'+r.invoice_id,
     exchange_date:r.exchange_date,date:r.exchange_date,
     invoice_id:r.invoice_id,invoice_no:r.invoice_no,
     invoice_date:r.sale_date,sale_date:r.sale_date,
     branch_id:r.branch_id,customer_id:r.customer_id,
     customer_name:r.customer_name||'',
     customer_mobile:r.customer_mobile||'',
     returned_items:[],new_items:[],
     returned_value:Number(r.returned_amount||0),new_value:0,
     diff:Number(r.cash_diff||0),cash_diff:Number(r.cash_diff||0),
     due_diff:0,vat_diff:0,transport_diff:0,points_diff:0,
     profit_diff:0,cost_diff:0,
     created_by:r.returned_by,exchanged_by:r.returned_by,
     created_by_name:r.returned_by_name||'',
     created_by_username:r.returned_by_username||'',legacy:1});
    return out;},[]),
   OPT('opening_balances',view('openingbalance')||view('newinvoice'),()=>{
    const bs=sc('o.branch_id');
    const own=view('openingbalance')&&isBoss
     ?{sql:'1=1',params:[]}
     :{sql:`(o.salesman_user_id=? AND o.shift_name IS NOT NULL
        AND o.source_closing_id IS NULL AND o.applied=0
        AND o.balance_type='cash')`,
       params:[u.id]};
    return q(
    `SELECT o.*,b.name branch_name,a.name account_name,
      c.name customer_name,s.company_name supplier_name,
      COALESCE(u.full_name,u.username) created_by_name,
      COALESCE(su.full_name,su.username) salesman_name
     FROM opening_balances o
     JOIN branches b ON b.id=o.branch_id
     LEFT JOIN accounts a ON a.id=o.account_id
     LEFT JOIN customers c ON c.id=o.customer_id
     LEFT JOIN suppliers s ON s.id=o.supplier_id
     LEFT JOIN users u ON u.id=o.created_by
     LEFT JOIN users su ON su.id=o.salesman_user_id
     WHERE ${bs.sql} AND ${own.sql}
     ORDER BY o.entry_date DESC,o.id DESC LIMIT 500`,
     [...bs.params,...own.params]);}),
   // Admin Opening Edit Report rows (old/new/user/Admin/date/cause):
   // Admin only, never sent to POS/manager sessions.
   OPT('opening_adjustments',
    ['admin','superadmin'].includes(u.role)&&view('openingbalance'),()=>{
    const bs=sc('a.branch_id');
    return q(`SELECT a.*,b.name branch_name,
      COALESCE(su.full_name,su.username,a.salesman_name) salesman_name,
      su.username salesman_username,
      COALESCE(au.full_name,au.username,a.admin_name) admin_name,
      au.username admin_username
     FROM opening_balance_adjustments a
     LEFT JOIN branches b ON b.id=a.branch_id
     LEFT JOIN users su ON su.id=a.salesman_user_id
     LEFT JOIN users au ON au.id=a.created_by
     WHERE ${bs.sql}
     ORDER BY a.created_at DESC,a.id DESC LIMIT 500`,bs.params);}),
   OPT('closing_balances',view('closingbalance'),()=>{const bs=sc('x.branch_id');
    const own=isBoss?{sql:'1=1',params:[]}
     :{sql:'(x.salesman_user_id=? OR (x.salesman_user_id IS NULL AND x.created_by=?))',
       params:[u.id,u.id]};
    return q(
    `SELECT x.*,b.name branch_name,a.name account_name,
      u.full_name created_by_name,lu.full_name locked_by_name,
      su.full_name salesman_name
     FROM closing_balances x JOIN branches b ON b.id=x.branch_id
     LEFT JOIN accounts a ON a.id=x.account_id
     LEFT JOIN users u ON u.id=x.created_by
     LEFT JOIN users lu ON lu.id=x.locked_by
     LEFT JOIN users su ON su.id=x.salesman_user_id
     WHERE ${bs.sql} AND ${own.sql}
     ORDER BY x.period_date DESC,x.id DESC LIMIT 500`,
     [...bs.params,...own.params]);}),
   // New modules (2026-12-20) — permission-gated, branch-scoped, LIMIT 200.
   OPT('warehouses',view('warehouses')||view('warehousestock')||view('stocktransfer')||view('rackmanagement'),
    ()=>{const base=`SELECT w.*,b.name branch_name,
       COALESCE(ws.total_products,0) total_products,
       COALESCE(ws.total_qty,0) total_qty,
       COALESCE(ws.stock_value,0) stock_value,
       COALESCE(ws.low_stock_count,0) low_stock_count
      FROM warehouses w JOIN branches b ON b.id=w.branch_id
      LEFT JOIN (SELECT warehouse_id,SUM(qty>0) total_products,SUM(qty) total_qty,
        SUM(qty*p.buy_price) stock_value,
        SUM(qty>0 AND qty<=p.alert_qty) low_stock_count
       FROM warehouse_stock s JOIN products p ON p.id=s.product_id
       GROUP BY warehouse_id) ws ON ws.warehouse_id=w.id`;
     return crossTransfer?q(`${base} ORDER BY w.id DESC LIMIT 200`)
     :q(`${base} WHERE ${sc('w.branch_id').sql}
      ORDER BY w.id DESC LIMIT 200`,sc('w.branch_id').params);}),
   OPT('warehouse_stock',view('warehouses')||view('warehousestock')||view('stocktransfer')||view('rackmanagement'),
    ()=>crossTransfer?q(`SELECT ws.*,w.name warehouse_name,w.code warehouse_code,
       p.name product_name,p.barcode,p.buy_price,p.sell_price,p.alert_qty,
       b.name branch_name FROM warehouse_stock ws
       JOIN warehouses w ON w.id=ws.warehouse_id
       JOIN products p ON p.id=ws.product_id
       JOIN branches b ON b.id=ws.branch_id
       ORDER BY w.name,p.name LIMIT 2000`)
     :q(`SELECT ws.*,w.name warehouse_name,w.code warehouse_code,
       p.name product_name,p.barcode,p.buy_price,p.sell_price,p.alert_qty,
       b.name branch_name FROM warehouse_stock ws
       JOIN warehouses w ON w.id=ws.warehouse_id
       JOIN products p ON p.id=ws.product_id
       JOIN branches b ON b.id=ws.branch_id
       WHERE ${sc('ws.branch_id').sql} ORDER BY w.name,p.name LIMIT 2000`,
      sc('ws.branch_id').params)),
   OPT('stock_transfers',view('stocktransfer')||view('stocktransferreport'),()=>{const ds=branchId
     ?{sql:'(t.from_branch_id=? OR t.to_branch_id=?)',params:[branchId,branchId]}
     :['admin','superadmin'].includes(u.role)?{sql:'1=1',params:[]}
     :u.branch_ids.length
      ?{sql:`(t.from_branch_id IN (${u.branch_ids.map(()=>'?').join(',')})
         OR t.to_branch_id IN (${u.branch_ids.map(()=>'?').join(',')}))`,
        params:[...u.branch_ids,...u.branch_ids]}
      :{sql:'1=0',params:[]};
    return q(`SELECT t.*,fb.name from_branch_name,tb.name to_branch_name,
     w.name warehouse_name,fw.name from_warehouse_name,fw.code from_warehouse_code,
     tw.name to_warehouse_name,tw.code to_warehouse_code,
     u.full_name created_by_name,u.username created_by_username,
     au.full_name approved_by_name,au.username approved_by_username,
     du.full_name dispatched_by_name,ru.full_name received_by_name,
     dm.name delivery_man_name,dm.phone delivery_man_phone
     FROM stock_transfers t
     LEFT JOIN delivery_men dm ON dm.id=t.delivery_man_id
     JOIN branches fb ON fb.id=t.from_branch_id
     JOIN branches tb ON tb.id=t.to_branch_id
     LEFT JOIN warehouses w ON w.id=t.warehouse_id
     LEFT JOIN warehouses fw ON fw.id=t.from_warehouse_id
     LEFT JOIN warehouses tw ON tw.id=t.to_warehouse_id
     LEFT JOIN users u ON u.id=t.created_by
     LEFT JOIN users au ON au.id=t.approved_by
     LEFT JOIN users du ON du.id=t.dispatched_by
     LEFT JOIN users ru ON ru.id=t.received_by
     WHERE ${ds.sql} ORDER BY t.id DESC LIMIT 200`,ds.params);}),
   OPT('stock_transfer_items',view('stocktransfer')||view('stocktransferreport'),()=>{const ds=branchId
     ?{sql:'(from_branch_id=? OR to_branch_id=?)',params:[branchId,branchId]}
     :['admin','superadmin'].includes(u.role)?{sql:'1=1',params:[]}
     :u.branch_ids.length
      ?{sql:`(from_branch_id IN (${u.branch_ids.map(()=>'?').join(',')})
         OR to_branch_id IN (${u.branch_ids.map(()=>'?').join(',')}))`,
        params:[...u.branch_ids,...u.branch_ids]}
      :{sql:'1=0',params:[]};
    return q(`SELECT sti.* FROM stock_transfer_items sti
     JOIN (SELECT id FROM stock_transfers WHERE ${ds.sql}
       ORDER BY id DESC LIMIT 200) recent
       ON recent.id=sti.transfer_id`,ds.params);}),
   OPT('delivery_men',view('stocktransfer')||view('stocktransferreport'),
    ()=>q(`SELECT id,name,phone,status FROM delivery_men WHERE status='active'
     ORDER BY name LIMIT 500`)),
   OPT('cashier_shifts',view('cashiershift'),()=>q(`SELECT s.*,b.name branch_name,
     u.full_name user_name,a.name account_name,
     COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
       WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
       AND l.created_by=s.user_id AND l.type NOT IN ('advance_booking','advance_refund') AND l.created_at>=s.opened_at
       AND (s.closed_at IS NULL OR l.created_at<=s.closed_at)),0) ledger_total,
     COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
       WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
       AND l.created_by=s.user_id AND l.type IN ('sale','exchange_payment','exchange_refund','sale_return')
       AND l.created_at>=s.opened_at
       AND (s.closed_at IS NULL OR l.created_at<=s.closed_at)),0) sales_total,
     COALESCE((SELECT SUM(l.amount) FROM cash_ledger l
       WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
       AND l.created_by=s.user_id AND l.type='collection'
       AND l.created_at>=s.opened_at
       AND (s.closed_at IS NULL OR l.created_at<=s.closed_at)),0) collection_total,
     COALESCE((SELECT SUM(-l.amount) FROM cash_ledger l
       WHERE l.account_id=s.account_id AND l.branch_id=s.branch_id
       AND l.created_by=s.user_id AND l.type='expense'
       AND l.created_at>=s.opened_at
       AND (s.closed_at IS NULL OR l.created_at<=s.closed_at)),0) expense_total
     FROM cashier_shifts s JOIN branches b ON b.id=s.branch_id
     JOIN users u ON u.id=s.user_id LEFT JOIN accounts a ON a.id=s.account_id
     WHERE ${sc('s.branch_id').sql} ORDER BY s.id DESC LIMIT 200`,
     sc('s.branch_id').params)),
   OPT('employees',view('employees')||view('attendance')||view('salary'),
    ()=>q(`SELECT e.*,b.name branch_name FROM employees e
     JOIN branches b ON b.id=e.branch_id WHERE ${sc('e.branch_id').sql}
     ORDER BY e.id DESC LIMIT 200`,sc('e.branch_id').params)),
   OPT('attendance',view('attendance'),()=>q(`SELECT a.*,e.name employee_name,
     e.designation,b.name branch_name FROM employee_attendance a
     JOIN employees e ON e.id=a.employee_id
     JOIN branches b ON b.id=a.branch_id
     WHERE ${sc('a.branch_id').sql}
     ORDER BY a.att_date DESC,a.id DESC LIMIT 200`,sc('a.branch_id').params)),
   OPT('salary_payments',view('salary'),()=>q(`SELECT sp.*,e.name employee_name,
     b.name branch_name,a.name account_name,u.full_name created_by_name
     FROM salary_payments sp JOIN employees e ON e.id=sp.employee_id
     JOIN branches b ON b.id=sp.branch_id
     LEFT JOIN accounts a ON a.id=sp.account_id
     LEFT JOIN users u ON u.id=sp.created_by
     WHERE ${sc('sp.branch_id').sql} ORDER BY sp.id DESC LIMIT 200`,
     sc('sp.branch_id').params)),
   OPT('advance_bookings',view('advancebooking')||view('preorderpayment'),()=>q(`SELECT ab.*,CASE WHEN ab.status='booked' THEN ab.advance ELSE 0 END active_advance,b.name branch_name,
     u.full_name created_by_name,u.username created_by_username,i.invoice_no FROM advance_bookings ab
     JOIN branches b ON b.id=ab.branch_id
     LEFT JOIN users u ON u.id=ab.created_by
     LEFT JOIN invoices i ON i.id=ab.invoice_id
     WHERE ${sc('ab.branch_id').sql} ORDER BY ab.id DESC LIMIT 200`,
     sc('ab.branch_id').params)),
   OPT('advance_booking_items',view('advancebooking')||view('preorderpayment'),()=>q(`SELECT abi.* FROM advance_booking_items abi
     JOIN (SELECT id FROM advance_bookings WHERE ${plainScope.sql}
       ORDER BY id DESC LIMIT 200) recent
       ON recent.id=abi.booking_id`,plainScope.params)),
   OPT('quotations',view('quotationbill'),()=>q(`SELECT qt.*,b.name branch_name,
     u.full_name created_by_name,u.username created_by_username
     FROM quotations qt JOIN branches b ON b.id=qt.branch_id
     LEFT JOIN users u ON u.id=qt.created_by
     WHERE ${sc('qt.branch_id').sql} ORDER BY qt.id DESC LIMIT 200`,
     sc('qt.branch_id').params)),
   OPT('quotation_items',view('quotationbill'),()=>q(`SELECT qi.* FROM quotation_items qi
     JOIN (SELECT id FROM quotations WHERE ${plainScope.sql}
       ORDER BY id DESC LIMIT 200) recent
       ON recent.id=qi.quotation_id`,plainScope.params)),
   OPT('purchase_requisitions',view('purchaserequisition')
     ||can(u,'purchaserequisition','print')||view('purchase'),
    ()=>q(`SELECT r.*,
     DATE_FORMAT(COALESCE(r.requisition_date,DATE(r.created_at)),'%Y-%m-%d')
      requisition_date,b.name branch_name,
     COALESCE(u.full_name,u.username) created_by_name
     FROM purchase_requisitions r JOIN branches b ON b.id=r.branch_id
     LEFT JOIN users u ON u.id=r.created_by
     WHERE ${sc('r.branch_id').sql} ORDER BY r.id DESC LIMIT 200`,
     sc('r.branch_id').params)),
   OPT('purchase_requisition_items',view('purchaserequisition')
     ||can(u,'purchaserequisition','print')||view('purchase'),
    ()=>q(`SELECT pri.* FROM purchase_requisition_items pri
     JOIN (SELECT id FROM purchase_requisitions WHERE ${plainScope.sql}
       ORDER BY id DESC LIMIT 200) recent
       ON recent.id=pri.requisition_id`,plainScope.params)),
   OPT('racks',view('rackmanagement')||crossTransfer,()=>{const base=`SELECT r.*,
       b.name branch_name,w.name warehouse_name,w.code warehouse_code,
       COALESCE(pa.assigned_qty,0) assigned_qty,
       COALESCE(pa.product_count,0) product_count
      FROM racks r JOIN branches b ON b.id=r.branch_id
      LEFT JOIN warehouses w ON w.id=r.warehouse_id
      LEFT JOIN (SELECT rack_id,SUM(qty) assigned_qty,
        COUNT(DISTINCT product_id) product_count
       FROM product_rack_assignments GROUP BY rack_id) pa ON pa.rack_id=r.id`;
     return crossTransfer?q(`${base} ORDER BY r.id DESC LIMIT 200`)
     :q(`${base} WHERE ${sc('r.branch_id').sql} ORDER BY r.id DESC LIMIT 200`,
       sc('r.branch_id').params);}),
   OPT('product_racks',view('rackmanagement')||view('stock')||view('newproduct')||crossTransfer,
    ()=>crossTransfer?q(`SELECT pr.*,p.name product_name,p.barcode,
       r.name rack_name,r.code rack_code,r.zone,r.aisle,r.shelf,
       r.location_code,r.capacity_qty,w.name warehouse_name,
       w.code warehouse_code,b.name branch_name
       FROM product_rack_assignments pr
       JOIN products p ON p.id=pr.product_id JOIN racks r ON r.id=pr.rack_id
       LEFT JOIN warehouses w ON w.id=pr.warehouse_id
       JOIN branches b ON b.id=pr.branch_id
       ORDER BY pr.branch_id,p.name,pr.id LIMIT 2000`)
     :q(`SELECT pr.*,p.name product_name,p.barcode,r.name rack_name,
       r.code rack_code,r.zone,r.aisle,r.shelf,r.location_code,
       r.capacity_qty,w.name warehouse_name,w.code warehouse_code,
       b.name branch_name FROM product_rack_assignments pr
       JOIN products p ON p.id=pr.product_id JOIN racks r ON r.id=pr.rack_id
       LEFT JOIN warehouses w ON w.id=pr.warehouse_id
       JOIN branches b ON b.id=pr.branch_id
       WHERE ${sc('pr.branch_id').sql}
       ORDER BY pr.branch_id,p.name,pr.id LIMIT 2000`,
       sc('pr.branch_id').params)),
   // Destination branch list for Stock Transfer only (id/name/address):
   // all active branches with Cross-Branch permission, else assigned only.
   // Kept separate from `branches` so branch switcher stays locked.
   OPT('transfer_branches',view('stocktransfer')||view('stocktransferreport'),()=>crossTransfer
     ?q(`SELECT id,name,address,mobile,status FROM branches
       WHERE status='active' ORDER BY id`)
     :u.branch_ids.length
      ?q(`SELECT id,name,address,mobile,status FROM branches
        WHERE id IN (${u.branch_ids.map(()=>'?').join(',')}) ORDER BY id`,
        u.branch_ids)
      :Promise.resolve([])),
   OPT('roles',canUsers,()=>q(`SELECT r.*,(SELECT COUNT(*) FROM users uu WHERE uu.role_id=r.id) user_count
     FROM roles r ORDER BY r.is_system DESC,r.id`)),
   OPT('custom_barcodes',view('barcodecustom')||view('newinvoice'),()=>q(`SELECT c.*,b.name branch_name
     FROM custom_barcode_products c JOIN branches b ON b.id=c.branch_id
     WHERE ${sc('c.branch_id').sql} ORDER BY c.id DESC LIMIT 500`,
     sc('c.branch_id').params)),
   OPT('hrm_shift_settings',view('attendance'),()=>q(`SELECT * FROM hrm_shift_settings
     WHERE ${sc('branch_id').sql}`,sc('branch_id').params)),
   OPT('leave_requests',view('attendance'),()=>q(`SELECT l.*,e.name employee_name FROM leave_requests l
     JOIN employees e ON e.id=l.employee_id WHERE ${sc('l.branch_id').sql}
     ORDER BY l.id DESC LIMIT 500`,sc('l.branch_id').params)),
   OPT('holidays',view('attendance'),()=>q(`SELECT * FROM holidays WHERE ${entityScope(req,'branch_id').sql} ORDER BY holiday_date DESC LIMIT 500`,entityScope(req,'branch_id').params)),
   OPT('employee_advances',view('salary'),()=>q(`SELECT a.*,e.name employee_name,(a.amount-a.paid_amount) balance
     FROM employee_advances a JOIN employees e ON e.id=a.employee_id
     WHERE ${sc('a.branch_id').sql} ORDER BY a.id DESC LIMIT 500`,sc('a.branch_id').params)),
   OPT('payrolls',view('salary'),()=>q(`SELECT p.*,b.name branch_name FROM payrolls p
     JOIN branches b ON b.id=p.branch_id WHERE ${sc('p.branch_id').sql}
     ORDER BY p.month_label DESC,p.id DESC LIMIT 200`,sc('p.branch_id').params)),
   OPT('payroll_items',view('salary'),()=>q(`SELECT i.*,e.name employee_name,e.employee_code,
     e.designation,e.department FROM payroll_items i
     JOIN employees e ON e.id=i.employee_id
     WHERE ${sc('i.branch_id').sql} ORDER BY i.id DESC LIMIT 1000`,sc('i.branch_id').params)),
   OPT('shift_swaps',view('attendance'),()=>q(`SELECT s.*,e.name employee_name,e2.name swap_employee_name
     FROM shift_swaps s JOIN employees e ON e.id=s.employee_id
     LEFT JOIN employees e2 ON e2.id=s.swap_employee_id
     WHERE ${sc('s.branch_id').sql} ORDER BY s.id DESC LIMIT 500`,sc('s.branch_id').params)),
   OPT('hrm_shifts',view('attendance'),()=>q(`SELECT * FROM hrm_shifts
     WHERE ${sc('branch_id').sql} ORDER BY branch_id,name`,sc('branch_id').params)),
   OPT('invoice_edit_log',view('invoiceeditlist'),()=>q(
     `SELECT el.*,b.name branch_name,COALESCE(u.full_name,u.username) edited_by_name
      FROM invoice_edit_log el LEFT JOIN branches b ON b.id=el.branch_id
      LEFT JOIN users u ON u.id=el.edited_by
      WHERE ${sc('el.branch_id').sql} ORDER BY el.id DESC LIMIT 1000`,
     sc('el.branch_id').params)),
   OPT('purchase_drafts',view('draftlist')||view('purchase'),()=>q(
     `SELECT pd.*,b.name branch_name,COALESCE(u.full_name,u.username) created_by_name
      FROM purchase_drafts pd JOIN branches b ON b.id=pd.branch_id
      LEFT JOIN users u ON u.id=pd.created_by
      WHERE ${sc('pd.branch_id').sql}${u.role==='staff'?` AND pd.created_by=${Number(u.id)}`:''}
      ORDER BY pd.id DESC LIMIT 200`,sc('pd.branch_id').params)),
  ]);
  // Attach branch stock (+ current-branch convenience fields for POS).
  const stockBy={};for(const s of stock)(stockBy[s.product_id]||=[]).push(s);
  for(const p of products){p.stock=stockBy[p.id]||[];
   if(branchId){const cur=p.stock.find(s=>Number(s.branch_id)===branchId);
    p.branch_qty=cur?Number(cur.qty):0;
    p.branch_discount=cur?Number(cur.discount):0;
    const maxDiscC=cents(p.buy_price)>0
     ?Math.max(0,cents(p.sell_price)-cents(p.buy_price)):cents(p.sell_price);
    p.final_price=taka(cents(p.sell_price)
     -Math.min(cents(p.branch_discount),maxDiscC));}}
  const attach=(rows,items,key)=>{const by={};
   for(const it of items)(by[it[key]]||=[]).push(it);
   for(const r of rows)r.items=by[r.id]||[];return rows;};
  attach(invoices,invoiceItems,'invoice_id');
  attach(purchases,purchaseItems,'purchase_id');
  attach(drafts,draftItems,'invoice_id');
  attach(stockTransfers,stockTransferItems,'transfer_id');
  attach(advanceBookings,advanceBookingItems,'booking_id');
  attach(quotations,quotationItems,'quotation_id');
  attach(purchaseRequisitions,purchaseRequisitionItems,'requisition_id');
  for(const s of cashierShifts)s.live_expected_cash=
   taka(cents(s.opening_cash)+cents(s.ledger_total));
  for(const usr of users)usr.branch_ids=asArray(usr.branch_ids).map(Number);
  // Role is a name only: each user's manually ticked permissions rule.
  for(const usr of users){
   usr.permissions=sanitizePerms(parseJson(usr.permissions)||{},usr.role);
   delete usr.role_permissions;delete usr.role_is_system;}
  // Employee private fields are permission-split, never sent just
  // because Attendance is visible: NID/guarantor need Employees view;
  // bank/payout + salary figures need Salary view. Attendance-only
  // users get name/designation/department/shift fields only.
  for(const e of employees){
   if(!view('employees')){
    e.nid=null;e.guarantor_name=null;e.guarantor_phone=null;
    e.guarantor_relation=null;e.guarantor_nid=null;e.emergency_contact=null;}
   if(!view('salary')){
    e.salary=0;e.basic_salary=0;e.house_rent=0;e.medical_allowance=0;
    e.transport_allowance=0;e.other_allowance=0;e.hourly_rate=0;e.daily_rate=0;
    e.payment_method=null;e.bank_name=null;e.bank_account=null;
    e.mobile_banking_no=null;}}
  // Cost strict masking: buy_price/cost/profit/stock_value zero for
  // non-cost users everywhere (products already zeroed in query).
  if(!canSeeCost){
   for(const it of invoiceItems)it.buy_price=0;
   for(const it of draftItems)it.buy_price=0;
   for(const it of purchaseItems){it.buy_price=0;it.price=0;}
   for(const r of purchaseReturns){r.price=0;r.amount=0;r.returned_amount=0;}
   for(const inv of invoices)inv.cost_total=0;
   for(const d of drafts)d.cost_total=0;
   for(const w of warehouses)w.stock_value=0;
   for(const w of warehouseStock){w.buy_price=0;
    if('stock_value'in w)w.stock_value=0;}
   for(const t of stockTransfers)if('stock_value'in t)t.stock_value=0;
   for(const it of stockTransferItems){
    if('buy_price'in it)it.buy_price=0;
    if('cost'in it)it.cost=0;}
   for(const d of damages)d.loss_amount=0;
   if(dStock)dStock.value=0;}
  const allSettings={},settingsVersions={};
  for(const r of settingsRows)if(!String(r.k).startsWith('pref_')){
   allSettings[r.k]=parseJson(r.v);
   settingsVersions[r.k]=r.updated_at?new Date(r.updated_at).toISOString():null;}
  const prefRow=settingsRows.find(r=>r.k==='pref_'+u.id);
  const preferences=prefRow&&typeof parseJson(prefRow.v)==='object'
   ?parseJson(prefRow.v):{};
  const settings=view('businessinfo')?allSettings
   :Object.fromEntries(Object.entries(allSettings)
     .filter(([k])=>SAFE_SETTINGS.includes(k)));
  const loyalty={...LOYALTY_DEFAULTS,
   ...(allSettings.loyalty&&typeof allSettings.loyalty==='object'
     ?allSettings.loyalty:{})};
  const nameList=key=>asArray(allSettings[key])
   .filter(x=>typeof x==='string'&&x).map(name=>({name}));
  const supplierGroups=canSuppliers?dedupe([
   ...asArray(allSettings.supplier_groups).filter(x=>typeof x==='string'),
   ...supplierGroupNames.map(r=>r.group_name)]).sort()
   .map(name=>({name})):[];
  /* Full aggregates (no LIMIT) for every card/footer total; detail
     lists above stay LIMIT 200. Permission-gated per section and
     branch-scoped; a broken optional section (e.g. HRM) only empties
     itself. Cash totals come from cash_ledger entry_date/type, so a
     collection/supplier payment counts once on its actual date. */
  const tq=totalsQueries(sc);
  const anyView=pages=>pages.some(pg=>view(pg));
  const totGate={
   sales:(dash&&dashCard(u,'sales'))||anyView(['invoicelist','customerdue','todaysdue','customerlist','salesreport','salesprofit','monthlysales','salesstatement','branchsales','dailyclosing','productreport','productwisesale','groupwisesales']),
   returns:(dash&&(dashCard(u,'return')||dashCard(u,'sales')))||anyView(['invoicelist','salesreturnreport','returnlist','branchsales','dailyclosing','salesreport','monthlysales','salesprofit']),
   exchanges:(dash&&dashCard(u,'sales'))||anyView(['invoicelist','salesreturnreport','returnlist','exchangereturn','branchsales','dailyclosing','salesreport','monthlysales','salesprofit']),
   purchases:(dash&&dashCard(u,'purchase'))||anyView(['purchaseinvoicelist','supplierpayment','supplier','branchsales','dailyclosing','supplierwisesales']),
   collections:(dash&&(dashCard(u,'duecollection')||dashCard(u,'receive')))||anyView(['customerdue','todaysdue','customerlist','incomereport','statement','newstatement','dailyclosing','salesreport','monthlysales','salesstatement','paychannelreport']),
   pay_channels:view('paychannelreport'),
   expenses:(dash&&dashCard(u,'expense'))||anyView(['expense','expensereport','expensecatreport','dailyclosing','statement','newstatement','salesreport','monthlysales','salesstatement']),
   supplier_payments:(dash&&dashCard(u,'supplierpayment'))||anyView(['supplierpayment','supplier','dailyclosing','statement','newstatement']),
   damages:(dash&&dashCard(u,'profit'))||anyView(['productdamage','salesprofit','branchsales','supplierwisesales']),
   cash:(dash&&(dashCard(u,'receive')||dashCard(u,'cashflow')||dashCard(u,'opening')||dashCard(u,'closing')))||anyView(['statement','newstatement','dailyclosing','openingbalance','closingbalance','salesreport','monthlysales','salesstatement']),
   sale_items:(dash&&(dashCard(u,'soldqty')||dashCard(u,'sales')))||anyView(['productreport','productwisesale','groupwisesales','supplierwisesales','stock','salesreport']),
   return_items:(dash&&dashCard(u,'return'))||anyView(['salesreturnreport','supplierwisesales','stock']),
   purchase_items:(dash&&dashCard(u,'purchase'))||anyView(['purchaseinvoicelist','supplierwisesales','stock']),
   purchase_return_items:(dash&&dashCard(u,'purchase'))||anyView(['purchaseinvoicelist','supplierwisesales','stock']),
   exchange_items:(dash&&dashCard(u,'sales'))||anyView(['supplierwisesales','stock','salesreturnreport']),
   income:view('incomereport'),
   stock_movements:view('stock'),
   customer_due:(dash&&dashCard(u,'duecollection'))||canCustomers,supplier_due:(dash&&dashCard(u,'supplierpayment'))||canSuppliers,
   advance_bookings:(dash&&dashCard(u,'advance'))||anyView(['advancebooking','preorderpayment']),
   booking_cash:(dash&&dashCard(u,'advance'))||anyView(['advancebooking','preorderpayment']),
   supplier_refunds:(dash&&dashCard(u,'supplierpayment'))||anyView(['supplierpayment','supplier','purchaseinvoicelist']),
   deleted_invoices:(dash&&dashCard(u,'deleted'))||view('deletedreports'),
   employees:anyView(['employees','attendance','salary']),
   attendance:anyView(['attendance','salary']),
   salary_payments:view('salary'),payrolls:view('salary'),
   payroll_items:view('salary'),employee_advances:view('salary')};
  const totKeys=Object.keys(tq);
  const totRows=await Promise.all(totKeys.map(k=>
   OPT('totals_'+k,!!totGate[k],()=>q(tq[k][0],tq[k][1]))));
  const totals={};
  totKeys.forEach((k,i)=>{totals[k]=(totRows[i]||[]).map(r=>{
   const o={};for(const [key,v] of Object.entries(r))
    o[key]=v!=null&&typeof v!=='string'?Number(v)
     :v!=null&&/^-?\d+(\.\d+)?$/.test(v)
      &&!['date','sale_date','invoice_date','customer','user','supplier','product','code',
       'group_name','category','subcategory','account','employee','month',
       'cycle','status','type','department'].includes(key)?Number(v):v;
   if(o.date instanceof Date)o.date=o.date.toISOString().slice(0,10);
   if(o.sale_date instanceof Date)o.sale_date=o.sale_date.toISOString().slice(0,10);
   return o;});});
  if(!canSeeCost)for(const rows of Object.values(totals))
   for(const r of rows)for(const k of
    ['cost','profit','buy_total','cost_diff','profit_diff','loss'])
    if(k in r)r[k]=0;
  // Self-Dashboard-only user: a totals section that arrived only
  // because of a dashboard card (no report view tick for it) carries
  // only that user's own rows — other users' aggregates never leave
  // the server. Report-ticked sections keep branch totals.
  if(selfOnly){
   const reportGate={
    sales:anyView(['invoicelist','customerdue','todaysdue','customerlist','salesreport','salesprofit','monthlysales','salesstatement','branchsales','dailyclosing','productreport','productwisesale','groupwisesales']),
    returns:anyView(['invoicelist','salesreturnreport','returnlist','branchsales','dailyclosing','salesreport','monthlysales','salesprofit']),
    exchanges:anyView(['invoicelist','salesreturnreport','returnlist','exchangereturn','branchsales','dailyclosing','salesreport','monthlysales','salesprofit']),
    purchases:anyView(['purchaseinvoicelist','supplierpayment','supplier','branchsales','dailyclosing','supplierwisesales']),
    collections:anyView(['customerdue','todaysdue','customerlist','incomereport','statement','newstatement','dailyclosing','salesreport','monthlysales','salesstatement','paychannelreport']),
    pay_channels:view('paychannelreport'),
    expenses:anyView(['expense','expensereport','expensecatreport','dailyclosing','statement','newstatement','salesreport','monthlysales','salesstatement']),
    supplier_payments:anyView(['supplierpayment','supplier','dailyclosing','statement','newstatement']),
    damages:anyView(['productdamage','salesprofit','branchsales','supplierwisesales']),
    cash:anyView(['statement','newstatement','dailyclosing','openingbalance','closingbalance','salesreport','monthlysales','salesstatement']),
    sale_items:anyView(['productreport','productwisesale','groupwisesales','supplierwisesales','stock','salesreport']),
    return_items:anyView(['salesreturnreport','supplierwisesales','stock']),
    purchase_items:anyView(['purchaseinvoicelist','supplierwisesales','stock']),
    purchase_return_items:anyView(['purchaseinvoicelist','supplierwisesales','stock']),
    exchange_items:anyView(['supplierwisesales','stock','salesreturnreport']),
    advance_bookings:anyView(['advancebooking','preorderpayment']),
    booking_cash:anyView(['advancebooking','preorderpayment']),
    supplier_refunds:anyView(['supplierpayment','supplier','purchaseinvoicelist']),
    deleted_invoices:view('deletedreports')};
   for(const [k,rows] of Object.entries(totals))
    if(!reportGate[k]&&rows.some(r=>'user_id'in r))
     totals[k]=rows.filter(r=>Number(r.user_id)===selfId);}
  /* Dashboard RECEIVE = cash actually received in range (sale payment
     + collection + exchange extra - refunds/reversals) from the ledger
     on entry_date — not SUM(invoices.payment) by sale_date, which
     counted a later collection on the sale day and again as collection. */
  const cashReceive=(totals.cash||[])
   .filter(r=>(!selfOnly||Number(r.user_id)===selfId)
    &&r.date>=from&&r.date<=to&&['sale','collection',
    'exchange_payment','sale_return','exchange_refund','invoice_delete',
    'invoice_restore','collection_delete','sale_return_delete'].includes(r.type))
   .reduce((a,r)=>a+Number(r.net||0),0);
  // Opening entries additive single-count (5000+2000=7000);
  // carried-closing anchor absolute, resets running sum.
  const balanceAnchors=[];const anchorRun={};
  for(const r of dOpeningRecords||[]){
   anchorRun[r.account_id]=r.source_closing_id?cents(r.delta)
    :(anchorRun[r.account_id]||0)+cents(r.delta);
   balanceAnchors.push({account_id:r.account_id,branch_id:r.branch_id,
    entry_branch_id:r.entry_branch_id,
    date:String(r.entry_date instanceof Date
     ?r.entry_date.toISOString():r.entry_date).slice(0,10),
    delta:taka(anchorRun[r.account_id])});}
  const accountOpening=(dAccountOpening||[]).map(r=>({
    account_id:r.account_id,branch_id:r.branch_id,
    opening:Number(r.opening)}));
  const dc=k=>dashCard(u,k);
  const dashboard=dash?{from,to,today:{
    sales:dc('sales')?Number(dSales.sales):0,
    gross_sales:dc('sales')?Number(dSales.gross_sales||0):0,
    return_sales:(dc('return')||dc('sales'))?Number(dSales.return_sales||0):0,
    vat:dc('sales')?Number(dSales.vat||0):0,
    transport:dc('sales')?Number(dSales.transport||0):0,
    points:0,
    received:dc('receive')?(totals.cash&&totals.cash.length?cashReceive:Number(dSales.received)):0,
    due:dc('duecollection')?Number(dSales.due):0,
    invoices:dc('invoice')?Number(dSales.invoices):0,
    expenses:dc('expense')?Number(dExpense.total):0,
    profit:dc('profit')&&canSeeCost?taka(cents(dSales.profit)-cents(dDamage.total)):0,
    purchase:dc('purchase')?Number(dPurchase.total):0,
    sold_qty:dc('soldqty')?Number(dSold.qty):0,
    due_collection:dc('duecollection')?Number(dCollection.total):0,
    supplier_payment:dc('supplierpayment')?Number(dSupplierPay.total):0,
    advance_payment:dc('advance')?Number((totals.advance_bookings||[]).filter(r=>(!selfOnly||Number(r.user_id)===selfId)&&r.status==='booked'&&r.date>=from&&r.date<=to).reduce((a,r)=>a+Number(r.advance||0),0)):0,
    return_amount:dc('return')?Number(dSales.return_sales||0):0,
    cash_flow:dc('cashflow')?Number(dCash.flow_net):0,
    balance:(dc('cashflow')||dc('closing'))?Number(dCash.net):0},
   stock:dStock,branches:dBranches,
   ledger_daily:(dc('receive')||dc('cashflow')||dc('opening')||dc('closing')||canBalanceReport)?(dLedgerDaily||[]).map(r=>({
    date:String(r.entry_date instanceof Date
     ?r.entry_date.toISOString():r.entry_date).slice(0,10),
    branch_id:r.branch_id,account_id:r.account_id,net:Number(r.net)})):[],
   account_opening:selfOnly?[]:accountOpening,
   opening_records:selfOnly?[]:balanceAnchors,
   balance_anchors:selfOnly?[]:balanceAnchors}:null;
  return{
   user:{id:u.id,username:u.username,full_name:u.full_name,role:u.role,
    role_id:u.role_id||null,role_name:u.role_name||null,
    role_slug:u.role_slug||null,
    branch_id:u.branch_id,branch_ids:u.branch_ids||[],
    branches:branches.filter(b=>b.status==='active')
     .map(b=>({id:b.id,name:b.name})),
    permissions:u.permissions,can_create_users:u.role==='superadmin'||!!u.can_create_users},
   current_branch_id:branchId,generated_at:new Date().toISOString(),
   section_errors:sectionErrors,
   branches,users:(users||[]).map(u=>({...u,
    can_create_users:u.role==='superadmin'||!!u.can_create_users,
    branch_ids:asArray(u.branch_ids).map(Number).filter(Boolean),
    // Exact saved ticks as arrays (never raw JSON strings): refresh /
    // relogin shows precisely what Update User saved to the database.
    permissions:u.role==='superadmin'?preset('all')
     :sanitizePerms(Object.fromEntries(Object.entries(parseJson(u.permissions)||{})
       .map(([page,acts])=>[page,typeof acts==='string'?parseJson(acts):acts])),u.role)})),
   products,customers,suppliers,accounts,dashboard,totals,
   balance_anchors:canBalanceReport?balanceAnchors:[],
   account_opening:canBalanceReport?accountOpening:[],
   counter_balances:counterBalances,exchanges:exchangesList,
   balance_rows:(balanceRows||[]).map(r=>({
    date:String(r.entry_date instanceof Date
     ?r.entry_date.toISOString():r.entry_date).slice(0,10),
    branch_id:r.branch_id,account_id:r.account_id,type:r.type,
    amount:Number(r.amount)})),
   invoices,purchases,purchase_returns:purchaseReturns,collections,expenses,
   supplier_payments:supplierPayments,transfers,drafts,
   invoice_edit_log:invoiceEditLog,purchase_drafts:purchaseDrafts,
   settings,settings_versions:settingsVersions,preferences,loyalty,loyalty_history:loyaltyHistory,
   barcode_history:barcodeHistory,
   product_groups:productGroups,product_units:productUnits,
   customer_groups:customerGroups,supplier_groups:supplierGroups,
   income_heads:view('incomehead')?nameList('income_heads'):[],
   expense_heads:view('expensehead')||view('expense')
    ?nameList('expense_heads'):[],
   expense_subheads:view('expensesubhead')||view('expense')
    ?nameList('expense_subheads'):[],
   stock_updates:stockUpdates,discount_updates:discountUpdates,
   damages,logs,deleted_reports:deletedReports,
   opening_balances:openingBalances,opening_adjustments:openingAdjustments,
   closing_balances:closingBalances,
   pos_today_sales:posTodaySales,
   warehouses,warehouse_stock:warehouseStock,stock_transfers:stockTransfers,
   delivery_men:deliveryMen,cashier_shifts:cashierShifts,
   employees,attendance,salary_payments:salaryPayments,
   advance_bookings:advanceBookings,quotations,purchase_requisitions:purchaseRequisitions,racks,product_racks:productRacks,
   transfer_branches:transferBranches,custom_barcodes:customBarcodes,
   hrm_shift_settings:hrmShiftSettings,leave_requests:leaveRequests,holidays,
   employee_advances:employeeAdvances,payrolls,payroll_items:payrollItems,
   shift_swaps:shiftSwaps,hrm_shifts:hrmShifts,
   roles:(roles||[]).map(r=>({...r,is_system:!!r.is_system,
    permissions:{},user_count:Number(r.user_count||0)}))};});

 // --- Minimal missing endpoints (settings-backed name lists) ---
 const listRoutes=[
  ['supplier-groups','supplier_groups','supplier'],
  ['income-heads','income_heads','incomehead'],
  ['expense-heads','expense_heads','expensehead'],
  ['expense-subheads','expense_subheads','expensesubhead']];
 for(const [route,key,page] of listRoutes){
  app.get('/'+route,{preHandler:requirePerm(page,'view')},async req=>{
   let names=await getNameList(key);
   if(key==='supplier_groups'){ // merge groups of visible suppliers
    const esc=entityScope(req,'branch_id');
    const used=await q(`SELECT DISTINCT group_name FROM suppliers
     WHERE status='active' AND group_name IS NOT NULL AND group_name!=''
     AND ${esc.sql}`,esc.params);
    names=dedupe([...names,...used.map(r=>r.group_name)]).sort();}
   return{data:names.map(name=>({name}))};});
  app.post('/'+route,{preHandler:requirePerm(page,'create')},
   async(req,reply)=>{
    const name=reqStr(req.body?.name,'Name',80);
    const list=await getNameList(key);
    if(!list.some(n=>n.toLowerCase()===name.toLowerCase())){
     list.push(name);await setNameList(key,list,req.user.id);}
    await audit(req,'Category/Head Create',`${key}: ${name}`);
    reply.code(201);return{name};});
  app.put('/'+route+'/:name',{preHandler:requirePerm(page,'edit')},
   async req=>{
    const oldName=clean(req.params.name,80);
    const name=reqStr(req.body?.name,'Name',80);
    const list=await getNameList(key);
    const idx=list.findIndex(n=>n.toLowerCase()===String(oldName).toLowerCase());
    if(idx<0)throw notFound('Item not found');
    if(list.some((n,i)=>i!==idx&&n.toLowerCase()===name.toLowerCase()))
     throw conflict('Already exists');
    list[idx]=name;await setNameList(key,list,req.user.id);
    if(key==='supplier_groups')
     await q(`UPDATE suppliers SET group_name=? WHERE group_name=?`,[name,oldName]);
    if(key==='expense_heads')
     await q(`UPDATE expenses SET category=? WHERE category=?`,[name,oldName]);
    if(key==='expense_subheads')
     await q(`UPDATE expenses SET subcategory=? WHERE subcategory=?`,[name,oldName]);
    await audit(req,'Category/Head Update',`${key}: ${oldName} -> ${name}`);
    return{ok:true,name};});
  app.delete('/'+route+'/:name',{preHandler:requirePerm(page,'delete')},
   async req=>{
    const name=clean(req.params.name,80);
    const list=await getNameList(key);
    const next=list.filter(n=>n.toLowerCase()!==String(name).toLowerCase());
    // Idempotent: deleting an already-removed head/category is ok,
    // never a generic sync-failed toast on a double diff pass.
    await setNameList(key,next,req.user.id);
    if(key==='supplier_groups'){const esc=entityScope(req,'branch_id');
     await q(`UPDATE suppliers SET group_name='General'
      WHERE group_name=? AND ${esc.sql}`,[name,...esc.params]);}
    await audit(req,'Category/Head Delete',`${key}: ${name}`);
    return{ok:true};});}
 app.get('/transfers',{preHandler:requirePerm('transfer','view')},async req=>{
  resolveBranch(req,req.query.branch_id);const scope=branchScope(req,'t.branch_id');
  const rows=await q(`SELECT t.*,fa.name from_account_name,
   ta.name to_account_name,u.full_name created_by_name FROM transfers t
   JOIN accounts fa ON fa.id=t.from_account_id
   JOIN accounts ta ON ta.id=t.to_account_id
   LEFT JOIN users u ON u.id=t.created_by
   WHERE ${scope.sql} ORDER BY t.id DESC LIMIT 200`,scope.params);
  return{data:rows,transfers:rows};});
 app.get('/product-damage',{preHandler:requirePerm('productdamage','view')},
  async req=>{
   resolveBranch(req,req.query.branch_id);
   const scope=branchScope(req,'d.branch_id');
   const rows=await q(`SELECT d.*,p.name product_name,b.name branch_name,
    u.full_name created_by_name FROM product_damage d
    JOIN products p ON p.id=d.product_id JOIN branches b ON b.id=d.branch_id
    LEFT JOIN users u ON u.id=d.created_by
    WHERE ${scope.sql} ORDER BY d.id DESC LIMIT 200`,scope.params);
   return{data:rows,damages:rows};});
};
