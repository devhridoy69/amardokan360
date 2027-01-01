'use strict';
/* Server-side report search/filter/pagination.
   One registry endpoint for Sales Report, Invoice List and every
   Reports-category module. The browser receives only the requested
   page of detail rows plus full-filtered aggregates (totals), so
   footer/summary math stays server-anchored and hisab is unchanged:
   existing frontend report configs still render the rows, but from
   server-filtered datasets instead of the bootstrap LIMIT-200 lists.
   Print/Excel/View All use export=1 (print tick required, hard cap). */
const {q,one}=require('../db');
const {requireAuth,resolveBranch,branchScope,entityScope}=require('../middleware');
const {can}=require('../permissions');
const {clean,id,like,paging,validDate,parseDateInput,forbidden,notFound,bad}=require('../helpers');
const {totalsQueries}=require('../totals');
const {dhakaToday}=require('../dhaka-date');

const EXPORT_CAP=10000;
/* key -> permission page, primary detail dataset, totals sections.
   grouped=true: rows are aggregates (product/channel/branch/...),
   server returns the full filtered grouped set + totals and the
   frontend slices the display page; detail routes paginate in SQL. */
const REGISTRY={
 invoicelist:{page:'invoicelist',detail:'invoices',status:['completed'],totals:['sales','returns','exchanges']},
 exchangereturn:{page:'exchangereturn',detail:'invoices',status:['completed','returned'],totals:['sales','returns','exchanges']},
 returnlist:{page:'returnlist',detail:'invoices',status:['returned'],dateCol:'return_date',totals:['returns','exchanges']},
 recyclebin:{page:'recyclebin',detail:'invoices',status:['deleted'],totals:['deleted_invoices']},
 purchaseinvoicelist:{page:'purchaseinvoicelist',detail:'purchases',totals:['purchases','purchase_items','purchase_return_items']},
 purchasereturnlist:{page:'purchasereturnlist',detail:'purchases',totals:['purchases','purchase_return_items']},
 salesreport:{page:'salesreport',detail:'invoices',status:['completed','returned'],totals:['sales','returns','exchanges','sale_items','collections','expenses','cash']},
 monthlysales:{page:'monthlysales',detail:'invoices',status:['completed','returned'],grouped:true,totals:['sales','returns','exchanges','sale_items','collections','expenses','cash']},
 salesstatement:{page:'salesstatement',detail:'invoices',status:['completed','returned'],totals:['sales','returns','exchanges','sale_items','collections','expenses','cash']},
 salesprofit:{page:'salesprofit',detail:'invoices',status:['completed'],totals:['sales','returns','exchanges','collections','damages']},
 salesreportnew:{page:'salesreportnew',detail:'invoices',status:['completed'],grouped:true,totals:['cash','collections','sales']},
 productreport:{page:'productreport',detail:'products',grouped:true,totals:['sale_items','return_items','exchange_items','sales','returns','exchanges']},
 productwisesale:{page:'productwisesale',detail:'products',grouped:true,totals:['sale_items','return_items','exchange_items','damages']},
 groupwisesales:{page:'groupwisesales',detail:'products',grouped:true,totals:['sale_items','return_items','exchange_items','damages']},
 supplierwisesales:{page:'supplierwisesales',detail:'products',grouped:true,totals:['sale_items','return_items','exchange_items','purchase_items','purchase_return_items','damages','purchases']},
 salesreturnreport:{page:'salesreturnreport',detail:'invoices',status:['returned'],dateCol:'return_date',totals:['returns','exchanges','return_items','exchange_items']},
 paychannelreport:{page:'paychannelreport',detail:'invoices',status:['completed'],grouped:true,totals:['pay_channels','collections']},
 branchsales:{page:'branchsales',detail:'invoices',status:['completed'],grouped:true,totals:['sales','returns','exchanges','purchases','damages','sale_items','customer_due','supplier_due']},
 dailyclosing:{page:'dailyclosing',detail:'invoices',status:['completed'],grouped:true,totals:['sales','returns','exchanges','purchases','collections','expenses','supplier_payments','cash','customer_due','supplier_due']},
 stock:{page:'stock',detail:'products',totals:['stock_movements','sale_items','purchase_items']},
 incomereport:{page:'incomereport',detail:'expenses',totals:['income','collections','cash']},
 expensereport:{page:'expensereport',detail:'expenses',totals:['expenses']},
 expensecatreport:{page:'expensecatreport',detail:'expenses',grouped:true,totals:['expenses']},
 statement:{page:'statement',detail:'ledger',totals:['cash']},
 newstatement:{page:'newstatement',detail:'ledger',totals:['cash']},
 openingclosing:{page:'openingclosing',detail:'ledger',grouped:true,totals:['cash']},
 customerdue:{page:'customerdue',detail:'customers',totals:['customer_due','sales','collections']},
 todaysdue:{page:'todaysdue',detail:'customers',totals:['customer_due','sales','collections']},
 staffpaymentlist:{page:'salary',detail:'salary',totals:['salary_payments','payrolls','payroll_items','employee_advances','employees']},
 staffsalaryreport:{page:'salary',detail:'salary',grouped:true,totals:['salary_payments','payrolls','payroll_items','employee_advances','employees']},
 staffattendancereport:{page:'attendance',detail:'attendance',totals:['attendance','employees']},
 deletedreports:{page:'deletedreports',detail:'deleted',totals:['deleted_invoices']},
 stocktransferreport:{page:'stocktransferreport',detail:'transfers',totals:[]},
 activitylogs:{page:'activitylogs',detail:'logs',totals:[]},
};
const num=v=>Number(v)||0;
const tokens=s=>String(s||'').toLowerCase().replace(/,/g,'').split(/\s+/).filter(Boolean).slice(0,6);

function parseFilters(req){
 const raw=req.query.f;
 let f={};
 if(raw){try{f=JSON.parse(raw);}catch{throw bad('Invalid filters');}
  if(!f||typeof f!=='object'||Array.isArray(f))throw bad('Invalid filters');}
 const out={};
 for(const[k,v]of Object.entries(f)){
  if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k))continue;
  if(v==null||v==='')continue;
  if(typeof v!=='string'&&typeof v!=='number')continue;
  if(['All Users','All Branches','Select All','Select User','Please Select','All Categories'].includes(v))continue;
  out[k]=clean(v,120);}
 return out;}
/* Date system: DD/MM/YY input parsed by helpers.parseDateInput. */
function rangeOf(f,query){
 let from=parseDateInput(f.__start||f.start||query.from||null);
 let to=parseDateInput(f.__end||f.end||query.to||null);
 if((f.__start||f.start||query.from)&&!from)throw bad('Invalid start date');
 if((f.__end||f.end||query.to)&&!to)throw bad('Invalid end date');
 if(!from&&!to){from=dhakaToday();to=dhakaToday();}
 if(from&&!to)to=from;if(to&&!from)from=to;
 if(from>to)[from,to]=[to,from];
 return{from,to};}
/* Filter a totals aggregate row set in JS (server side): date range,
   branch, and the named dimensions the UI filters on. Search tokens
   match any string value. */
function filterTotals(rows,ctx){
 const{from,to,f,search,branchFilter}=ctx;
 return(rows||[]).filter(r=>{
  if(r.date&&(r.date<from||r.date>to))return false;
  if(branchFilter&&r.branch_id!=null&&String(r.branch_id)!==String(branchFilter))return false;
  if(f.user&&r.user!=null&&r.user!==f.user)return false;
  if(f.customer&&r.customer!=null&&r.customer!==f.customer)return false;
  if(f.supplier&&r.supplier!=null&&r.supplier!==f.supplier)return false;
  if(f.category&&r.category!=null&&r.category!==f.category)return false;
  if(f.account&&r.account!=null&&r.account!==f.account)return false;
  if(f.group&&r.group_name!=null&&r.group_name!==f.group)return false;
  if(search){const hay=Object.values(r).join(' ').toLowerCase().replace(/,/g,'');
   if(!tokens(search).every(t=>hay.includes(t)))return false;}
  return true;});}

module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/report-rows/:key',async req=>{
  const key=String(req.params.key||'');
  const reg=REGISTRY[key];
  if(!reg)throw notFound('Unknown report');
  if(!can(req.user,reg.page,'view'))throw forbidden();
  const isExport=req.query.export==='1'||req.query.view_all==='1';
  if(req.query.export==='1'&&!can(req.user,reg.page,'print'))throw forbidden();
  const f=parseFilters(req);
  const search=clean(req.query.q||f.no||'',100)||'';
  const{from,to}=rangeOf(f,req.query);
  /* Branch: explicit filter branch, else active branch param.
     resolveBranch enforces assigned-branch scope (403 foreign). */
  const branchReq=f.branch||req.query.branch_id||null;
  const branchId=resolveBranch(req,branchReq==='all'?null:branchReq);
  const sc=col=>branchScope(req,col);
  const p=isExport?{page:1,limit:EXPORT_CAP,offset:0}:paging(req.query);
  const ctx={from,to,f,search,branchFilter:branchId?String(branchId):null};
  const datasets={};let total=0,sums=null,truncated=false;

  const searchWhere=(cols)=>{
   if(!search)return{sql:'',args:[]};
   const parts=[],args=[];
   for(const t of tokens(search)){
    parts.push('('+cols.map(c=>`${c} LIKE ?`).join(' OR ')+')');
    for(let i=0;i<cols.length;i++)args.push(like(t));}
   return{sql:' AND '+parts.join(' AND '),args};};

  if(reg.detail==='invoices'){
   const dateCol=reg.dateCol||'sale_date';
   const where=[sc('i.branch_id').sql,
    `i.status IN (${reg.status.map(()=>'?').join(',')})`,
    `i.${dateCol} BETWEEN ? AND ?`];
   const args=[...sc('i.branch_id').params,...reg.status,from,to];
   if(f.customer){where.push('i.customer_name=?');args.push(f.customer);}
   if(f.user){where.push('COALESCE(u.full_name,u.username)=?');args.push(f.user);}
   if(f.group){where.push(`EXISTS(SELECT 1 FROM customers c WHERE c.id=i.customer_id AND c.group_name=?)`);args.push(f.group);}
   if(f.category){where.push(`EXISTS(SELECT 1 FROM invoice_items ii2 JOIN products p2 ON p2.id=ii2.product_id WHERE ii2.invoice_id=i.id AND p2.group_name=?)`);args.push(f.category);}
   const sw=searchWhere(['i.invoice_no','i.customer_name','i.customer_mobile','b.name','CAST(i.total_bill AS CHAR)','CAST(i.payment AS CHAR)','CAST(i.due AS CHAR)']);
   const base=`FROM invoices i JOIN branches b ON b.id=i.branch_id
    LEFT JOIN users u ON u.id=i.created_by
    WHERE ${where.join(' AND ')}${sw.sql}`;
   const baseArgs=[...args,...sw.args];
   const cnt=await one(`SELECT COUNT(*) total,
     COALESCE(SUM(i.subtotal),0) line_total,COALESCE(SUM(i.total_bill),0) total_bill,
     COALESCE(SUM(i.payment),0) payment,COALESCE(SUM(i.due),0) due,
     COALESCE(SUM(i.discount),0) discount,COALESCE(SUM(i.transport),0) transport,
     COALESCE(SUM(i.vat),0) vat,COALESCE(SUM(i.cost_total),0) cost,
     COALESCE(SUM(i.previous_due),0) previous_due ${base}`,baseArgs);
   total=num(cnt.total);sums=cnt;
   const rows=await q(`SELECT i.*,b.name branch_name,
     i.payment-COALESCE((SELECT SUM(ip.amount) FROM invoice_payments ip WHERE ip.invoice_id=i.id),0) initial_payment,
     DATE_FORMAT(i.sale_date,'%Y-%m-%d') sale_date_dhaka,
     DATE_FORMAT(i.return_date,'%Y-%m-%d') return_date_dhaka,
     u.full_name created_by_name,u.username created_by_username,
     ru.full_name returned_by_name,ru.username returned_by_username
     FROM invoices i JOIN branches b ON b.id=i.branch_id
     LEFT JOIN users u ON u.id=i.created_by
     LEFT JOIN users ru ON ru.id=i.returned_by
     WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY i.${dateCol} DESC,i.id DESC LIMIT ? OFFSET ?`,
     [...baseArgs,p.limit,p.offset]);
   if(rows.length){
    const ids=rows.map(r=>r.id);
    const items=await q(`SELECT ii.*,p.barcode,p.group_name FROM invoice_items ii
     LEFT JOIN products p ON p.id=ii.product_id
     WHERE ii.invoice_id IN (${ids.map(()=>'?').join(',')}) ORDER BY ii.id`,ids);
    const byInv={};for(const it of items)(byInv[it.invoice_id]=byInv[it.invoice_id]||[]).push(it);
    for(const r of rows)r.items=byInv[r.id]||[];}
   datasets.invoices=rows;
   const itemSums=await one(`SELECT COALESCE(SUM(ii.qty),0) qty,
     COALESCE(SUM(ii.returned_qty),0) returned_qty,
     COALESCE(SUM(ii.buy_price*(ii.qty-ii.returned_qty)),0) buy_total
     FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
     JOIN branches b ON b.id=i.branch_id LEFT JOIN users u ON u.id=i.created_by
     WHERE ${where.join(' AND ')}${sw.sql}`,baseArgs).catch(()=>null);
   if(itemSums)Object.assign(sums,itemSums);
  }else if(reg.detail==='purchases'){
   const where=[sc('p.branch_id').sql,`p.status!='deleted'`,
    `p.purchase_date BETWEEN ? AND ?`];
   const args=[...sc('p.branch_id').params,from,to];
   if(f.supplier){where.push('p.supplier_name=?');args.push(f.supplier);}
   if(f.user){where.push('COALESCE(u.full_name,u.username)=?');args.push(f.user);}
   if(f.group){where.push('p.purchase_group=?');args.push(f.group);}
   if(f.category){where.push('p.expense_category=?');args.push(f.category);}
   if(key==='purchasereturnlist')where.push(`(p.returned_amount>0 OR EXISTS(SELECT 1 FROM purchase_items pri WHERE pri.purchase_id=p.id AND pri.returned_qty>0))`);
   const sw=searchWhere(['p.purchase_no','p.challan_no','p.supplier_name','b.name','CAST(p.total_amount AS CHAR)']);
   const base=`FROM purchases p JOIN branches b ON b.id=p.branch_id
    LEFT JOIN users u ON u.id=p.created_by WHERE ${where.join(' AND ')}${sw.sql}`;
   const baseArgs=[...args,...sw.args];
   const cnt=await one(`SELECT COUNT(*) total,COALESCE(SUM(p.subtotal),0) line_total,
     COALESCE(SUM(p.total_amount),0) total_bill,COALESCE(SUM(p.payment),0) payment,
     COALESCE(SUM(p.due),0) due,COALESCE(SUM(p.discount),0) discount ${base}`,baseArgs);
   total=num(cnt.total);sums=cnt;
   const rows=await q(`SELECT p.*,b.name branch_name,u.full_name created_by_name,
     COALESCE((SELECT -SUM(l.amount) FROM cash_ledger l WHERE l.ref_type='purchase' AND l.ref_id=p.id AND l.type='purchase'),0) initial_payment
     FROM purchases p JOIN branches b ON b.id=p.branch_id
     LEFT JOIN users u ON u.id=p.created_by WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY p.purchase_date DESC,p.id DESC LIMIT ? OFFSET ?`,[...baseArgs,p.limit,p.offset]);
   if(rows.length){
    const ids=rows.map(r=>r.id);
    const items=await q(`SELECT pi.*,pr.barcode,pi.buy_price price,pi.sell_price rate
     FROM purchase_items pi LEFT JOIN products pr ON pr.id=pi.product_id
     WHERE pi.purchase_id IN (${ids.map(()=>'?').join(',')}) ORDER BY pi.id`,ids);
    const byPur={};for(const it of items)(byPur[it.purchase_id]=byPur[it.purchase_id]||[]).push(it);
    for(const r of rows)r.items=byPur[r.id]||[];}
   datasets.purchases=rows;
  }else if(reg.detail==='expenses'){
   const where=[sc('e.branch_id').sql,`e.status='active'`,`e.expense_date BETWEEN ? AND ?`];
   const args=[...sc('e.branch_id').params,from,to];
   if(f.category){where.push('e.category=?');args.push(f.category);}
   if(f.account){where.push(`COALESCE(a.name,'Cash')=?`);args.push(f.account);}
   const sw=searchWhere(['e.category','e.subcategory','e.title','e.note']);
   const base=`FROM expenses e LEFT JOIN accounts a ON a.id=e.account_id
    WHERE ${where.join(' AND ')}${sw.sql}`;
   const baseArgs=[...args,...sw.args];
   const cnt=await one(`SELECT COUNT(*) total,COALESCE(SUM(e.amount),0) amount ${base}`,baseArgs);
   total=num(cnt.total);sums=cnt;
   datasets.expenses=await q(`SELECT e.*,COALESCE(a.name,'Cash') account_name
    FROM expenses e LEFT JOIN accounts a ON a.id=e.account_id
    WHERE ${where.join(' AND ')}${sw.sql}
    ORDER BY e.expense_date,e.id LIMIT ? OFFSET ?`,[...baseArgs,p.limit,p.offset]);
   datasets.collections=await q(`SELECT c.*,cu.name customer_name,cu.mobile customer_mobile,
     COALESCE(a.name,'Cash') account_name,u.full_name created_by_name
     FROM collections c JOIN customers cu ON cu.id=c.customer_id
     LEFT JOIN accounts a ON a.id=c.account_id LEFT JOIN users u ON u.id=c.created_by
     WHERE ${sc('c.branch_id').sql} AND c.collection_date BETWEEN ? AND ?
     ORDER BY c.collection_date,c.id LIMIT ? OFFSET ?`,
     [...sc('c.branch_id').params,from,to,p.limit,p.offset]).catch(()=>[]);
  }else if(reg.detail==='products'){
   const canCost=req.user.role==='superadmin'||can(req.user,'costprice','view');
   const where=[`p.status='active'`];const args=[];
   if(f.group||f.category){where.push('p.group_name=?');args.push(f.group||f.category);}
   if(f.supplier){where.push('p.supplier_name=?');args.push(f.supplier);}
   const sw=searchWhere(['p.name','p.barcode','p.group_name','p.supplier_name']);
   const base=`FROM products p WHERE ${where.join(' AND ')}${sw.sql}`;
   const baseArgs=[...args,...sw.args];
   const cnt=await one(`SELECT COUNT(*) total ${base}`,baseArgs);
   total=num(cnt.total);
   const rows=await q(`SELECT ${canCost?'p.*':'p.id,p.name,p.barcode,p.group_name,p.supplier_name,p.unit,p.description,0 buy_price,p.sell_price,p.alert_qty,p.status'}
     ${base} ORDER BY p.name LIMIT ? OFFSET ?`,[...baseArgs,p.limit,p.offset]);
   if(rows.length){
    const ids=rows.map(r=>r.id);
    const stock=await q(`SELECT bs.*,b.name branch_name FROM branch_stock bs
     JOIN branches b ON b.id=bs.branch_id
     WHERE bs.product_id IN (${ids.map(()=>'?').join(',')})
     AND ${sc('bs.branch_id').sql}`,[...ids,...sc('bs.branch_id').params]).catch(()=>[]);
    const byProd={};for(const s of stock)(byProd[s.product_id]=byProd[s.product_id]||[]).push(s);
    for(const r of rows)r.stock=byProd[r.id]||[];}
   datasets.products=rows;
  }else if(reg.detail==='customers'){
   const esc=entityScope(req,'c.branch_id');
   const where=[`c.status='active'`,esc.sql];const args=[...esc.params];
   if(f.group){where.push('c.group_name=?');args.push(f.group);}
   if(f.customer){where.push('c.name=?');args.push(f.customer);}
   const sw=searchWhere(['c.name','c.mobile','c.group_name','c.address']);
   const base=`FROM customers c WHERE ${where.join(' AND ')}${sw.sql}`;
   const baseArgs=[...args,...sw.args];
   const cnt=await one(`SELECT COUNT(*) total ${base}`,baseArgs);
   total=num(cnt.total);
   datasets.customers=await q(`SELECT c.*,
     c.opening_due+COALESCE((SELECT SUM(i.due) FROM invoices i
       WHERE i.customer_id=c.id AND i.status='completed'
       AND ${sc('i.branch_id').sql}),0) previous_due
     FROM customers c WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY c.name LIMIT ? OFFSET ?`,
     [...sc('i.branch_id').params,...baseArgs,p.limit,p.offset]);
   /* Due invoices for the page customers (detail, not all history). */
   if(datasets.customers.length){
    const ids=datasets.customers.map(c=>c.id);
    datasets.invoices=await q(`SELECT i.*,b.name branch_name,u.full_name created_by_name
     FROM invoices i JOIN branches b ON b.id=i.branch_id
     LEFT JOIN users u ON u.id=i.created_by
     WHERE i.customer_id IN (${ids.map(()=>'?').join(',')})
     AND i.status IN ('completed','returned') AND ${sc('i.branch_id').sql}
     ORDER BY i.id DESC LIMIT ?`,[...ids,...sc('i.branch_id').params,EXPORT_CAP]).catch(()=>[]);}
  }else if(reg.detail==='ledger'){
   /* Statement/opening: grouped ledger rows (date/branch/account/type)
      for the range plus anchors/opening so running balance is exact.
      Grouped set is bounded; frontend slices display page. */
   const ledScope=sc('l.branch_id');
   datasets.balance_rows=await q(`SELECT DATE_FORMAT(l.entry_date,'%Y-%m-%d') date,
     l.branch_id,l.account_id,l.type,COALESCE(SUM(l.amount),0) amount
     FROM cash_ledger l WHERE (${ledScope.sql} OR l.branch_id IS NULL)
     GROUP BY l.entry_date,l.branch_id,l.account_id,l.type
     ORDER BY l.entry_date`,ledScope.params).catch(()=>[]);
   total=datasets.balance_rows.length;
   datasets.accounts=await q(`SELECT a.* FROM accounts a
     WHERE a.status='active' AND ${entityScope(req,'a.branch_id').sql} ORDER BY a.id`,
     entityScope(req,'a.branch_id').params).catch(()=>[]);
  }else if(reg.detail==='salary'||reg.detail==='attendance'){
   const empScope=sc('e.branch_id');
   datasets.employees=await q(`SELECT e.*,b.name branch_name FROM employees e
     LEFT JOIN branches b ON b.id=e.branch_id WHERE ${empScope.sql}
     ORDER BY e.name LIMIT ?`,[...empScope.params,EXPORT_CAP]).catch(()=>[]);
   if(reg.detail==='attendance'){
    const where=[sc('a.branch_id').sql,`a.att_date BETWEEN ? AND ?`];
    const args=[...sc('a.branch_id').params,from,to];
    const sw=searchWhere(['e.name']);
    const cnt=await one(`SELECT COUNT(*) total FROM employee_attendance a
     LEFT JOIN employees e ON e.id=a.employee_id WHERE ${where.join(' AND ')}${sw.sql}`,
     [...args,...sw.args]).catch(()=>({total:0}));
    total=num(cnt.total);
    datasets.attendance=await q(`SELECT a.*,e.name employee_name FROM employee_attendance a
     LEFT JOIN employees e ON e.id=a.employee_id
     WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY a.att_date DESC,a.id DESC LIMIT ? OFFSET ?`,
     [...args,...sw.args,p.limit,p.offset]).catch(()=>[]);
   }else{
    const where=[sc('sp.branch_id').sql,`sp.payment_date BETWEEN ? AND ?`];
    const args=[...sc('sp.branch_id').params,from,to];
    const sw=searchWhere(['e.name']);
    const cnt=await one(`SELECT COUNT(*) total,COALESCE(SUM(sp.amount),0) amount
     FROM salary_payments sp LEFT JOIN employees e ON e.id=sp.employee_id
     WHERE ${where.join(' AND ')}${sw.sql}`,[...args,...sw.args]).catch(()=>({total:0}));
    total=num(cnt.total);sums=cnt;
    datasets.salary_payments=await q(`SELECT sp.*,e.name employee_name
     FROM salary_payments sp LEFT JOIN employees e ON e.id=sp.employee_id
     WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY sp.payment_date DESC,sp.id DESC LIMIT ? OFFSET ?`,
     [...args,...sw.args,p.limit,p.offset]).catch(()=>[]);}
  }else if(reg.detail==='deleted'){
   const where=[sc('d.branch_id').sql,`DATE(d.deleted_at) BETWEEN ? AND ?`];
   const args=[...sc('d.branch_id').params,from,to];
   const sw=searchWhere(['d.record_no','d.party_name','d.detail','d.cause','d.record_type']);
   const cnt=await one(`SELECT COUNT(*) total,COALESCE(SUM(d.amount),0) amount
     FROM deleted_reports d WHERE ${where.join(' AND ')}${sw.sql}`,
     [...args,...sw.args]).catch(()=>({total:0}));
   total=num(cnt.total);sums=cnt;
   datasets.deleted_reports=await q(`SELECT d.*,u.username deleted_by_username FROM deleted_reports d
     LEFT JOIN users u ON u.id=d.deleted_by
     WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY d.deleted_at DESC,d.id DESC LIMIT ? OFFSET ?`,
     [...args,...sw.args,p.limit,p.offset]).catch(()=>[]);
  }else if(reg.detail==='transfers'){
   const where=[`( ${sc('t.from_branch_id').sql} OR ${sc('t.to_branch_id').sql} )`,
    `DATE(t.created_at) BETWEEN ? AND ?`];
   const args=[...sc('t.from_branch_id').params,...sc('t.to_branch_id').params,from,to];
   if(f.status){where.push('t.status=?');args.push(f.status);}
   const sw=searchWhere(['t.transfer_no','t.reference_no','fb.name','tb.name','t.status']);
   const fromSql=`FROM stock_transfers t
     LEFT JOIN branches fb ON fb.id=t.from_branch_id
     LEFT JOIN branches tb ON tb.id=t.to_branch_id`;
   const cnt=await one(`SELECT COUNT(*) total ${fromSql}
     WHERE ${where.join(' AND ')}${sw.sql}`,[...args,...sw.args]).catch(()=>({total:0}));
   total=num(cnt.total);
   datasets.stock_transfers=await q(`SELECT t.*,fb.name from_branch_name,tb.name to_branch_name
     ${fromSql} WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY t.created_at DESC,t.id DESC LIMIT ? OFFSET ?`,
     [...args,...sw.args,p.limit,p.offset]).catch(()=>[]);
   if(datasets.stock_transfers.length){
    const ids=datasets.stock_transfers.map(t=>t.id);
    datasets.stock_transfer_items=await q(`SELECT * FROM stock_transfer_items
     WHERE transfer_id IN (${ids.map(()=>'?').join(',')})`,ids).catch(()=>[]);}
  }else if(reg.detail==='logs'){
   const where=[sc('l.branch_id').sql,`DATE(l.created_at) BETWEEN ? AND ?`];
   const args=[...sc('l.branch_id').params,from,to];
   if(f.action){where.push('l.action=?');args.push(f.action);}
   if(f.user){where.push('COALESCE(u.full_name,u.username)=?');args.push(f.user);}
   const sw=searchWhere(['l.action','l.details','u.full_name','u.username']);
   const cnt=await one(`SELECT COUNT(*) total FROM activity_logs l
     LEFT JOIN users u ON u.id=l.user_id WHERE ${where.join(' AND ')}${sw.sql}`,
     [...args,...sw.args]).catch(()=>({total:0}));
   total=num(cnt.total);
   datasets.logs=await q(`SELECT l.*,u.full_name user_name,u.username,b.name branch_name
     FROM activity_logs l LEFT JOIN users u ON u.id=l.user_id
     LEFT JOIN branches b ON b.id=l.branch_id
     WHERE ${where.join(' AND ')}${sw.sql}
     ORDER BY l.id DESC LIMIT ? OFFSET ?`,
     [...args,...sw.args,p.limit,p.offset]).catch(()=>[]);
  }

  /* Full-filtered aggregates for footer/summary (server side). */
  const totals={};
  if(reg.totals&&reg.totals.length){
   const tq=totalsQueries(sc);
   const canCost=req.user.role==='superadmin'||can(req.user,'costprice','view');
   await Promise.all(reg.totals.map(async k=>{
    if(!tq[k]){totals[k]=[];return;}
    try{
     let rows=await q(tq[k][0],tq[k][1]);
     rows=rows.map(r=>{const o={};
      for(const[key,v]of Object.entries(r)){
       o[key]=v instanceof Date?v.toISOString().slice(0,10)
        :v!=null&&typeof v!=='string'?Number(v)
        :v!=null&&/^-?\d+(\.\d+)?$/.test(v)&&!['date','sale_date','customer','user','supplier','product','code','group_name','category','subcategory','account','employee','month','cycle','status','type'].includes(key)?Number(v):v;}
      return o;});
     if(!canCost)for(const r of rows)for(const kk of['cost','profit','buy_total','cost_diff','profit_diff','loss'])if(kk in r)r[kk]=0;
     totals[k]=filterTotals(rows,ctx);
    }catch(e){req.log.error({err:e,section:k},'report-rows totals failed');totals[k]=[];}
   }));}
  if(isExport&&total>EXPORT_CAP)truncated=true;
  return{report:key,from,to,page:p.page,limit:p.limit,total,
   total_pages:Math.max(1,Math.ceil(total/p.limit)),
   grouped:!!reg.grouped,export:isExport,truncated,
   datasets,totals,sums};
 });
};
module.exports.REGISTRY=REGISTRY;
module.exports.rangeOf=rangeOf;
module.exports.parseDateInput=parseDateInput;
