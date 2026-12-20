'use strict';
const {q,one}=require('./db');const {cents,taka}=require('./money');
class HttpError extends Error{constructor(status,code,message,details){super(message);this.status=status;this.code=code;this.details=details||null;}}
const bad=(m='Invalid input')=>new HttpError(400,'VALIDATION',m);
const notFound=(m='Not found')=>new HttpError(404,'NOT_FOUND',m);
const forbidden=(m='Permission required — ask Admin')=>new HttpError(403,'FORBIDDEN',m);
const conflict=m=>new HttpError(409,'CONFLICT',m);
// Strip control chars / angle brackets from stored text (XSS defense in depth;
// API returns JSON and frontend must still escape on render).
const clean=(v,max=255)=>v==null?null:String(v).replace(/[\u0000-\u001f\u007f<>]/g,'').trim().slice(0,max)||null;
const reqStr=(v,name,max=255)=>{const s=clean(v,max);if(!s)throw bad(`${name} is required`);return s;};
const id=v=>{const n=Number(v);return Number.isInteger(n)&&n>0?n:null;};
const reqId=(v,name)=>{const n=id(v);if(!n)throw bad(`${name} is required`);return n;};
function paging(query){const page=Math.max(1,Number(query.page)||1);
 const limit=Math.min(200,Math.max(1,Number(query.limit)||50));
 return{page,limit,offset:(page-1)*limit};}
const pageOut=(rows,total,p)=>({data:rows,page:p.page,limit:p.limit,total,total_pages:Math.max(1,Math.ceil(total/p.limit))});
const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
function dateRange(query){const today=new Date().toISOString().slice(0,10);
 let from=query.from||query.start||null,to=query.to||query.end||null;
 if(from&&!DATE_RE.test(from))throw bad('Invalid from date');
 if(to&&!DATE_RE.test(to))throw bad('Invalid to date');
 if(!from&&!to){from=today;to=today;}
 if(from&&!to)to=from; if(to&&!from)from=to;
 if(from>to)throw bad('From date cannot be after to date');
 return{from,to};}
const like=s=>'%'+String(s).replace(/[%_\\]/g,'\\$&')+'%';
async function audit(req,action,details,branchId,conn){
 try{await q(`INSERT INTO activity_logs(user_id,branch_id,action,details,ip,meta)
  VALUES(?,?,?,?,?,?)`,[req?.user?.id||null,branchId??req?.branchId??null,
  clean(action,120),clean(details,500),req?.ip||null,null],conn);}catch{/* audit never breaks sale */}}
// Single cash ledger: every money movement writes one signed row.
async function ledger(conn,{accountId,branchId,type,amount,refType,refId,date,userId}){
 if(!accountId||!cents(amount))return;
 await q(`INSERT INTO cash_ledger(account_id,branch_id,type,amount,ref_type,ref_id,entry_date,created_by)
  VALUES(?,?,?,?,?,?,?,?)`,[accountId,branchId,type,taka(cents(amount)),refType,refId||null,
  date||new Date().toISOString().slice(0,10),userId||null],conn);}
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
async function defaultAccountId(conn){
 const s=await one(`SELECT v FROM settings WHERE k='default_account_id'`,[],conn).catch(()=>null);
 if(s){try{const v=JSON.parse(s.v);if(id(v))return id(v);}catch{}}
 const a=await one(`SELECT id FROM accounts WHERE status='active' ORDER BY id LIMIT 1`,[],conn);
 return a?a.id:null;}
module.exports={HttpError,bad,notFound,forbidden,conflict,clean,reqStr,id,reqId,
 paging,pageOut,dateRange,like,audit,ledger,customerDue,supplierDue,defaultAccountId};
