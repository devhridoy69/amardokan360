'use strict';
/* Idempotency for money/stock creates.
   Client sends a stable unique request ID per save attempt
   (body.idempotency_key or Idempotency-Key header). The claim row is
   inserted INSIDE the same DB transaction as the money/stock change
   and completed with the exact response before commit, so:
   - retry / double-click / timeout-after-commit returns the original
     result, never a second sale/payment/stock move;
   - a validation/stock rejection rolls the claim back too, so a
     corrected retry with the same key is judged on its merits;
   - concurrent duplicates block on the unique key until the first
     transaction commits or rolls back (InnoDB), then replay.
   Same key + different payload/operation = 409 conflict, never merged.
   No key = legacy behaviour (old clients keep working). */
const crypto=require('crypto');
const {q,one}=require('./db');
const {HttpError,bad}=require('./helpers');

const KEY_RE=/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
function keyOf(req){
 const raw=(req.body&&(req.body.client_uuid||req.body.idempotency_key))||
  (req.headers&&req.headers['idempotency-key'])||null;
 if(raw==null||raw==='')return null;
 const key=String(raw).trim();
 if(!KEY_RE.test(key))throw bad('Invalid idempotency_key — please refresh and try again');
 return key;
}
// Canonical JSON: key order must not change the fingerprint.
function canonical(v){
 if(v==null||typeof v!=='object')return JSON.stringify(v);
 if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
 return '{'+Object.keys(v).sort()
  .filter(k=>k!=='idempotency_key'&&k!=='client_uuid'&&k!=='password'&&k!=='current_password'&&v[k]!==undefined)
  .map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
}
const hashOf=(operation,params,body)=>crypto.createHash('sha256')
 .update(operation+'\n'+canonical(params||{})+'\n'+canonical(body||{}))
 .digest('hex');

/* Call first inside the handler transaction.
   Returns {replay} when this exact attempt already committed, else a
   context to pass to idemComplete() before returning the result. */
async function idemBegin(conn,req,operation,branchId){
 const key=keyOf(req);
 if(!key)return{key:null,replay:null};
 const hash=hashOf(operation,req.params,req.body);
 try{
  try{
   await q(`INSERT INTO idempotency_keys
    (idem_key,client_uuid,operation,user_id,branch_id,request_hash,status)
    VALUES(?,?,?,?,?,?,'in_progress')`,
    [key,key,operation,req.user?req.user.id:null,branchId||null,hash],conn);
  }catch(e2){
   if(e2.code!=='ER_BAD_FIELD_ERROR')throw e2;
   // Partial deploy before migration: idem_key alone still dedupes.
   await q(`INSERT INTO idempotency_keys
    (idem_key,operation,user_id,branch_id,request_hash,status)
    VALUES(?,?,?,?,?,'in_progress')`,
    [key,operation,req.user?req.user.id:null,branchId||null,hash],conn);
  }
  return{key,hash,replay:null};
 }catch(e){
  if(e.code!=='ER_DUP_ENTRY')throw e;
 }
 const row=await one(`SELECT * FROM idempotency_keys WHERE idem_key=? FOR UPDATE`,
  [key],conn);
 if(!row)throw new HttpError(409,'IDEMPOTENCY_CONFLICT',
  'This save is already being processed — please wait, then check before saving again');
 if(row.operation!==operation||row.request_hash!==hash)
  throw new HttpError(409,'IDEMPOTENCY_CONFLICT',
   'This request ID was already used for a different save — refresh and save again');
 // Another user's committed attempt: never hand them the result and
 // never re-apply the money. Admin may replay (Sync Failed retry).
 if(row.user_id&&req.user&&Number(row.user_id)!==Number(req.user.id)
    &&!['admin','superadmin'].includes(req.user.role))
  throw new HttpError(409,'IDEMPOTENCY_CONFLICT',
   'This save was already processed by another user — do not save it again');
 if(row.status!=='completed'||!row.response_json)
  throw new HttpError(409,'IDEMPOTENCY_CONFLICT',
   'This save is already being processed — please wait, then check before saving again');
 let replay;
 try{replay=typeof row.response_json==='string'
  ?JSON.parse(row.response_json):row.response_json;}
 catch{throw new HttpError(409,'IDEMPOTENCY_CONFLICT',
  'This save was already processed — do not save it again');}
 return{key,hash,replay:{...replay,idempotent_replay:true}};
}
async function idemComplete(conn,ctx,response,resourceId){
 if(!ctx||!ctx.key||ctx.replay)return response;
 await q(`UPDATE idempotency_keys SET status='completed',
  response_json=?,resource_id=?,completed_at=CURRENT_TIMESTAMP
  WHERE idem_key=?`,
  [JSON.stringify(response),resourceId||null,ctx.key],conn);
 return response;
}
module.exports={keyOf,canonical,hashOf,idemBegin,idemComplete,KEY_RE};
