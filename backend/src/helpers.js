'use strict';
const {dhakaToday}=require('./dhaka-date');
const {q,one}=require('./db');const {cents,taka}=require('./money');
class HttpError extends Error{constructor(status,code,message,details){super(message);this.status=status;this.code=code;this.details=details||null;}}
const bad=(m='Invalid input')=>new HttpError(400,'VALIDATION',m);
const notFound=(m='Not found')=>new HttpError(404,'NOT_FOUND',m);
const forbidden=(m='Permission required — ask Admin')=>new HttpError(403,'FORBIDDEN',m);
const conflict=m=>new HttpError(409,'CONFLICT',m);
// Strip control chars / angle brackets from stored text (XSS defense in depth;
// API returns JSON and frontend must still escape on render). Only scalar
// string/number input is text: an object/array/boolean body field must
// never be stored as "[object Object]" / "true" — it reads as missing, so
// reqStr() rejects it with a clear English validation error.
const clean=(v,max=255)=>{
 if(v==null||(typeof v!=='string'&&typeof v!=='number'))return null;
 if(typeof v==='number'&&!Number.isFinite(v))return null;
 return String(v).replace(/[\u0000-\u001f\u007f<>]/g,'').trim().slice(0,max)||null;};
const reqStr=(v,name,max=255)=>{const s=clean(v,max);if(!s)throw bad(`${name} is required`);return s;};
// Strict id: a positive integer number, or a digits-only string (route
// params). true/[]/"1e3"/"1.5"/"-1" are NOT ids — Number() coercion used
// to accept them and could point a write at the wrong record.
const id=v=>{
 if(typeof v==='number')return Number.isSafeInteger(v)&&v>0?v:null;
 if(typeof v==='string'&&/^\d+$/.test(v.trim())){
  const n=Number(v.trim());return Number.isSafeInteger(n)&&n>0?n:null;}
 return null;};
const reqId=(v,name)=>{const n=id(v);if(!n)throw bad(`${name} is required`);return n;};
function paging(query){query=query||{};
 const page=Math.max(1,Math.floor(Number(query.page))||1);
 const limit=Math.min(200,Math.max(1,Math.floor(Number(query.limit))||50));
 return{page,limit,offset:(page-1)*limit};}
const pageOut=(rows,total,p)=>({data:rows,page:p.page,limit:p.limit,total,total_pages:Math.max(1,Math.ceil(total/p.limit))});
const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
// Real calendar date only: 2026-02-31 / 2026-13-01 must be rejected, not
// silently rolled over by Date parsing or stored as a broken range.
function validDate(v){
 if(typeof v!=='string'||!DATE_RE.test(v))return null;
 const[y,m,d]=v.split('-').map(Number);
 if(y<1970||y>2100||m<1||m>12||d<1||d>31)return null;
 const dt=new Date(Date.UTC(y,m-1,d));
 return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d?v:null;}
/* DD/MM/YY display/input -> ISO, unambiguous (day first). */
function parseDateInput(v){
 if(v==null||v==='')return null;
 v=String(v).trim();
 let m=v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/),y,mo,d;
 if(m){y=+m[1];mo=+m[2];d=+m[3];}
 else{m=v.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/);
  if(!m)return null;d=+m[1];mo=+m[2];y=+m[3];if(y<100)y+=2000;}
 const iso=y+'-'+String(mo).padStart(2,'0')+'-'+String(d).padStart(2,'0');
 return validDate(iso)?iso:null;}
const reqDate=(v,name)=>{const d=validDate(v);
 if(!d)throw bad(`${name} must be a valid date (YYYY-MM-DD)`);return d;};
const optDate=(v,name)=>v==null||v===''?null:reqDate(v,name);
// Numeric validation: finite numbers (or plain numeric strings) inside an
// explicit range. NaN/Infinity/objects/arrays/booleans/"12abc" reject.
function validNum(v,{min=-Infinity,max=Infinity,integer=false}={}){
 if(typeof v==='boolean'||v==null||Array.isArray(v)||typeof v==='object')return null;
 if(typeof v==='string'&&!/^-?\d+(\.\d+)?$/.test(v.trim()))return null;
 const n=Number(v);
 if(!Number.isFinite(n)||n<min||n>max)return null;
 if(integer&&!Number.isSafeInteger(n))return null;
 return n;}
const reqNum=(v,name,opts)=>{const n=validNum(v,opts);
 if(n==null)throw bad(`${name} must be a valid number`);return n;};
const optNum=(v,name,opts)=>v==null||v===''?null:reqNum(v,name,opts);
const reqInt=(v,name,opts={})=>reqNum(v,name,{...opts,integer:true});
const optInt=(v,name,opts={})=>optNum(v,name,{...opts,integer:true});
// Money/quantity amounts: never negative, bounded so a typo cannot write
// an absurd ledger figure.
const reqAmount=(v,name)=>reqNum(v,name,{min:0,max:1e12});
const optAmount=(v,name)=>optNum(v,name,{min:0,max:1e12});
const validBool=v=>v===true||v===false?v
 :(v===1||v==='1'||v==='true')?true:(v===0||v==='0'||v==='false')?false:null;
const reqBool=(v,name)=>{const b=validBool(v);
 if(b==null)throw bad(`${name} must be true or false`);return b;};
// Array validation: must really be an array, bounded length; id lists are
// de-duplicated strict ids, string lists are cleaned scalars only.
function reqArray(v,name,{min=0,max=500}={}){
 if(!Array.isArray(v))throw bad(`${name} must be a list`);
 if(v.length<min)throw bad(`${name} is required`);
 if(v.length>max)throw bad(`${name} has too many items (max ${max})`);
 return v;}
const optArray=(v,name,opts)=>v==null?[]:reqArray(v,name,opts);
function idArray(v,name,opts){
 const rows=reqArray(v,name,opts);const out=[];
 for(const item of rows){const n=id(item);
  if(!n)throw bad(`${name} contains an invalid id`);
  if(!out.includes(n))out.push(n);}
 return out;}
function strArray(v,name,{max=500,itemMax=255}={}){
 return reqArray(v,name,{max}).map(item=>{
  const s=clean(item,itemMax);
  if(!s)throw bad(`${name} contains an invalid value`);return s;});}
function dateRange(query){const today=dhakaToday();query=query||{};
 let from=query.from||query.start||null,to=query.to||query.end||null;
 if(from&&!validDate(from))throw bad('Invalid from date');
 if(to&&!validDate(to))throw bad('Invalid to date');
 if(!from&&!to){from=today;to=today;}
 if(from&&!to)to=from; if(to&&!from)from=to;
 if(from>to)throw bad('From date cannot be after to date');
 return{from,to};}
const like=s=>'%'+String(s).replace(/[%_\\]/g,'\\$&')+'%';
/* Audit module is derived from the action name so every log row shows
   its real module (Sale/Purchase/Product/...) — never a hardcoded
   "Settings". Order matters: specific prefixes first. */
const AUDIT_MODULES=[
 [/^(Sale|Invoice|Draft|Collection|Exchange|Advance Booking|Booking|Due)/,'invoice'],
 [/^(Quotation)/,'morefeatures'],
 [/^(Purchase|Supplier Payment|Supplier Refund)/,'purchase'],
 [/^(Supplier|Customer)/,'crm'],
 [/^(Product|Stock Update|Discount|Category\/Unit|Custom Barcode|Challan|Barcode)/,'product'],
 [/^(Stock Transfer|Warehouse|Rack|Product Rack|Product Bin)/,'warehouse'],
 [/^(Employee|Attendance|Leave|Salary|Payroll|HRM|Shift Swap)/,'hrm'],
 [/^(Expense|Account|Transfer|Opening Balance|Closing Balance|Counter|Cashier)/,'accounts'],
 [/^(Branch|Shop)/,'settings'],
 [/^(User|Role|Password)/,'settings'],
 [/^(Login|Logout)/,'settings'],
 [/^(Database|Settings|Loyalty|Category\/Head|Menu|Business)/,'settings']];
function auditModule(action){
 const a=String(action||'');
 for(const[re,m]of AUDIT_MODULES)if(re.test(a))return m;
 return 'settings';}
/* Short device label from User-Agent (browser + OS), no fingerprinting. */
function auditDevice(req){
 const ua=String(req?.headers?.['user-agent']||'');
 if(!ua)return null;
 const os=/Android/i.test(ua)?'Android':/iPhone|iPad/i.test(ua)?'iOS':
  /Windows/i.test(ua)?'Windows':/Mac OS/i.test(ua)?'Mac':/Linux/i.test(ua)?'Linux':'';
 const br=/Edg\//.test(ua)?'Edge':/OPR\//.test(ua)?'Opera':
  /Chrome\//.test(ua)?'Chrome':/Firefox\//.test(ua)?'Firefox':
  /Safari\//.test(ua)?'Safari':'';
 return clean([br,os].filter(Boolean).join(' / ')||ua,120);}
/* Meta may carry record/amount/before/after for the log details view.
   Secrets must never land in a log: drop sensitive keys at any depth
   and cap size so one row cannot bloat the table. */
function auditMeta(req,action,meta){
 const out={module:auditModule(action),
  role:clean(req?.user?.role,60),device:auditDevice(req)};
 const walk=(v,d)=>{
  if(v==null||d>4)return v==null?null:undefined;
  if(Array.isArray(v))return v.slice(0,50).map(x=>walk(x,d+1));
  if(typeof v==='object'){const o={};
   for(const[k,val]of Object.entries(v)){
    if(/pass|token|secret|otp|credential|authorization|cookie/i.test(k))continue;
    const w=walk(val,d+1);if(w!==undefined)o[k]=w;}
   return o;}
  if(typeof v==='string')return v.slice(0,500);
  if(typeof v==='number')return Number.isFinite(v)?v:null;
  if(typeof v==='boolean')return v;
  return undefined;};
 if(meta&&typeof meta==='object')Object.assign(out,walk(meta,0));
 try{const j=JSON.stringify(out);
  return j.length>8000?JSON.stringify({module:out.module,role:out.role,
   device:out.device,record:out.record||null,amount:out.amount??null}):j;}
 catch{return JSON.stringify({module:out.module});}}
async function audit(req,action,details,branchId,conn,meta){
 try{await q(`INSERT INTO activity_logs(user_id,branch_id,action,details,ip,meta)
  VALUES(?,?,?,?,?,?)`,[req?.user?.id||null,branchId??req?.branchId??null,
  clean(action,120),clean(details,500),req?.ip||null,
  auditMeta(req,action,meta)],conn);}catch{/* audit never breaks sale */}}
// Single cash ledger: every money movement writes one signed row.
// A non-zero movement with no account must FAIL the whole transaction —
// silently skipping the ledger would change stock/due without cash sync.
async function ledger(conn,{accountId,branchId,type,amount,refType,refId,date,userId}){
 if(!cents(amount))return;
 if(!accountId)throw bad('No active cash account found — create or activate an account first, then try again');
 await q(`INSERT INTO cash_ledger(account_id,branch_id,type,amount,ref_type,ref_id,entry_date,created_by)
  VALUES(?,?,?,?,?,?,?,?)`,[accountId,branchId,type,taka(cents(amount)),refType,refId||null,
  date||dhakaToday(),userId||null],conn);}
// Customer due = opening + completed invoice due - unallocated collections.
// Invoice.due is maintained transactionally; collections allocate oldest first.
async function customerDue(customerId,conn){
 const c=await one(`SELECT opening_due FROM customers WHERE id=?`,[customerId],conn);
 if(!c)return 0;
 const r=await one(`SELECT COALESCE(SUM(due),0) d FROM invoices
  WHERE customer_id=? AND status='completed'`,[customerId],conn);
 return taka(cents(c.opening_due)+cents(r.d));}
async function supplierDue(supplierId,conn){
 const s=await one(`SELECT opening_due FROM suppliers WHERE id=?`,[supplierId],conn);
 if(!s)return 0;
 const r=await one(`SELECT COALESCE(SUM(due),0) d FROM purchases
  WHERE supplier_id=? AND status='completed'`,[supplierId],conn);
 return taka(cents(s.opening_due)+cents(r.d));}
// Default account: the configured default only while it is still active
// (a stale/inactive setting must never receive ledger rows); otherwise the
// first active account, preferring this branch, then a global account.
// Returns null only when no active account exists at all.
async function defaultAccountId(conn,branchId){
 const s=await one(`SELECT v FROM settings WHERE k='default_account_id'`,[],conn).catch(()=>null);
 if(s){try{const v=id(JSON.parse(s.v));
  if(v){const a=await one(`SELECT id FROM accounts WHERE id=? AND status='active'`,[v],conn);
   if(a)return a.id;}}catch{}}
 const a=await one(`SELECT id FROM accounts WHERE status='active'
  ORDER BY (branch_id IS NOT NULL AND branch_id=?) DESC,
   (branch_id IS NULL) DESC,id LIMIT 1`,[branchId||0],conn);
 return a?a.id:null;}
// Resolve the account for a NEW money movement. A supplied account_id is
// validated strictly: it must exist, be active, and belong to this branch
// (or be global). Without one, the active default is used. No active
// account at all fails the transaction with a clear message instead of
// silently skipping the cash ledger.
async function resolveAccountId(conn,suppliedId,branchId){
 const supplied=id(suppliedId);
 if(supplied){
  // No FOR UPDATE: locking the shared Cash account row would serialize
  // every POS terminal on it. A plain validation read is enough here.
  const a=await one(`SELECT id,branch_id,status FROM accounts WHERE id=?`,
   [supplied],conn);
  if(!a)throw bad('Selected account was not found — select an active account and try again');
  if(a.status!=='active')
   throw bad('Selected account is not active — select an active account and try again');
  // Branch check is never skipped: a branch account used without a
  // branch context is rejected instead of silently passing.
  if(a.branch_id&&(!branchId||Number(a.branch_id)!==Number(branchId)))
   throw bad('Selected account belongs to another branch — select an account of this branch');
  return a.id;}
 const fallback=await defaultAccountId(conn,branchId);
 if(!fallback)
  throw bad('No active cash account found — create or activate an account first, then try again');
 return fallback;}
// Account for a REVERSAL (return/delete/restore/refund) of an existing
// document: keep the original account while the row still exists, even if
// it was deactivated since, so the reversal nets against the original
// entry. If the document has no account (old data), fall back to the
// active default so cash still syncs; resolveAccountId fails clearly
// when no active account exists.
async function ledgerAccountId(conn,storedId,branchId){
 const stored=id(storedId);
 if(stored){
  const a=await one(`SELECT id FROM accounts WHERE id=?`,[stored],conn);
  if(a)return a.id;}
 return resolveAccountId(conn,null,branchId);}
// Branch for a NEW money document (collection / supplier payment /
// expense / transfer): a branch is always required so the cash ledger
// row is branch-scoped and the account branch check can never be
// skipped. Order: explicit branch_id (must be assigned) -> the user's
// only branch (single-branch user) -> the selected account's branch
// (frontend transfer/admin-all flows send no branch_id; a branch
// account pins the document to its branch). A multi-branch/admin user
// with only global accounts must select a branch explicitly.
async function moneyBranch(req,requested,accountIds){
 const u=req.user;const explicit=id(requested);
 if(requested!=null&&requested!==''&&requested!=='all'&&!explicit)
  throw bad('Invalid branch_id');
 const assigned=b=>['admin','superadmin'].includes(u.role)||u.branch_ids.includes(Number(b));
 if(explicit){
  if(!assigned(explicit))
   throw forbidden('You can only access your assigned branch');
  req.branchId=explicit;return explicit;}
 if(!['admin','superadmin'].includes(u.role)&&u.branch_ids.length===1){
  req.branchId=u.branch_ids[0];return req.branchId;}
 const ids=[...new Set((accountIds||[]).map(id).filter(Boolean))];
 if(ids.length){
  const rows=await q(`SELECT branch_id FROM accounts
   WHERE id IN (${ids.map(()=>'?').join(',')})`,ids);
  if(!rows.length)
   throw bad('Selected account was not found — select an active account and try again');
  const branches=[...new Set(rows.map(r=>r.branch_id).filter(Boolean).map(Number))];
  if(branches.length>1)
   throw bad('Selected accounts belong to different branches — select accounts of the same branch');
  if(branches.length===1){
   if(!assigned(branches[0]))
    throw forbidden('You can only access your assigned branch');
   req.branchId=branches[0];return branches[0];}}
 throw bad('branch_id is required — select a branch for this entry');}
// Delete gate for money documents: branch record = assigned branch only;
// legacy null-branch record = Admin only (no branch to lock against).
function assertMoneyDeleteBranch(req,branchId){
 if(branchId){
  if(!['admin','superadmin'].includes(req.user.role)&&!req.user.branch_ids.includes(Number(branchId)))
   throw forbidden('You can only access your assigned branch');
  req.branchId=Number(branchId);return;}
 if(!['admin','superadmin'].includes(req.user.role))
  throw forbidden('Only Admin can delete this old entry without a branch');}
// Deleted Reports: a financial delete is only allowed with a written
// Cause of Delete, and the delete + report row commit in one transaction.
function deleteCause(req){
 const cause=clean(req.body&&req.body.cause,500);
 if(!cause)throw bad('Cause of Delete is required — write why this record is being deleted');
 return cause;}
async function logDeleted(conn,req,{branchId,type,recordId,recordNo,party,amount,due,detail,cause}){
 await q(`INSERT INTO deleted_reports(branch_id,record_type,record_id,record_no,
  party_name,amount,due_amount,detail,cause,deleted_by,deleted_by_name)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  [branchId||null,type,recordId||null,clean(recordNo,60),clean(party,160),
   taka(cents(amount||0)),taka(cents(due||0)),clean(detail,500),cause,
   req.user?.id||null,clean(req.user?.full_name||req.user?.username,120)],conn);}
module.exports={HttpError,bad,notFound,forbidden,conflict,clean,reqStr,id,reqId,deleteCause,logDeleted,
 paging,pageOut,dateRange,like,audit,auditModule,auditMeta,ledger,customerDue,supplierDue,defaultAccountId,
 resolveAccountId,ledgerAccountId,moneyBranch,assertMoneyDeleteBranch,
 validDate,parseDateInput,reqDate,optDate,validNum,reqNum,optNum,reqInt,optInt,
 reqAmount,optAmount,validBool,reqBool,reqArray,optArray,idArray,strArray};
