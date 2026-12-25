'use strict';
/* Exact money allocation records.
   A supplier payment / collection / extra payment on a purchase or sale
   is allocated to opening due and/or specific purchase/invoice rows.
   Every allocation is recorded in money_allocations inside the same
   transaction, so edit/delete can reverse EXACTLY what was applied —
   due never vanishes or reappears on the wrong invoice. Legacy rows
   created before this table have no allocation rows; callers fall back
   to the old total-exact reversal for those and the limit is reported. */
const {q,one}=require('./db');
const {bad}=require('./helpers');
const {cents,taka}=require('./money');

async function recordAlloc(conn,{sourceType,sourceId,partyType,partyId,
 targetType,targetId,amountC}){
 if(!amountC)return;
 await q(`INSERT INTO money_allocations
  (source_type,source_id,party_type,party_id,target_type,target_id,amount)
  VALUES(?,?,?,?,?,?,?)`,
  [sourceType,sourceId,partyType,partyId,targetType,targetId||null,
   taka(amountC)],conn);
}
async function allocRows(conn,sourceType,sourceId){
 return q(`SELECT * FROM money_allocations
  WHERE source_type=? AND source_id=? ORDER BY id FOR UPDATE`,
  [sourceType,sourceId],conn);
}
/* Reverse every allocation of one source. Returns total cents reversed,
   or null when the source has no allocation rows (legacy record). */
async function reverseAllocations(conn,sourceType,sourceId){
 const rows=await allocRows(conn,sourceType,sourceId);
 if(!rows.length)return null;
 let totalC=0;
 for(const a of rows){
  const amtC=cents(a.amount);totalC+=amtC;
  if(a.target_type==='opening'){
   const table=a.party_type==='supplier'?'suppliers':'customers';
   await q(`UPDATE ${table} SET opening_due=opening_due+? WHERE id=?`,
    [taka(amtC),a.party_id],conn);
  }else if(a.target_type==='purchase'){
   const p=await one(`SELECT status,payment FROM purchases WHERE id=? FOR UPDATE`,
    [a.target_id],conn);
   if(!p||p.status!=='completed')
    throw bad('This payment is applied to a returned/deleted purchase — it cannot be changed');
   if(cents(p.payment)<amtC)
    throw bad('Applied payment does not match the purchase — refresh and try again');
   await q(`UPDATE purchases SET payment=payment-?,due=due+? WHERE id=?`,
    [taka(amtC),taka(amtC),a.target_id],conn);
  }else if(a.target_type==='invoice'){
   const inv=await one(`SELECT status,payment FROM invoices WHERE id=? FOR UPDATE`,
    [a.target_id],conn);
   if(!inv||inv.status!=='completed')
    throw bad('This collection is applied to a returned/deleted invoice — it cannot be changed');
   if(cents(inv.payment)<amtC)
    throw bad('Applied collection does not match the invoice — refresh and try again');
   await q(`UPDATE invoices SET payment=payment-?,due=due+? WHERE id=?`,
    [taka(amtC),taka(amtC),a.target_id],conn);
  }
 }
 await q(`DELETE FROM money_allocations WHERE source_type=? AND source_id=?`,
  [sourceType,sourceId],conn);
 return totalC;
}
/* Re-apply allocations captured before a delete (invoice/purchase restore). */
async function applyAllocations(conn,rows){
 for(const a of rows){
  const amtC=cents(a.amount);
  if(a.target_type==='opening'){
   const table=a.party_type==='supplier'?'suppliers':'customers';
   const party=await one(`SELECT opening_due FROM ${table} WHERE id=? FOR UPDATE`,
    [a.party_id],conn);
   if(!party||cents(party.opening_due)<amtC)
    throw bad('Opening due changed — this record cannot be restored safely');
   await q(`UPDATE ${table} SET opening_due=opening_due-? WHERE id=?`,
    [taka(amtC),a.party_id],conn);
  }else if(a.target_type==='purchase'){
   const p=await one(`SELECT status,due FROM purchases WHERE id=? FOR UPDATE`,
    [a.target_id],conn);
   if(!p||p.status!=='completed'||cents(p.due)<amtC)
    throw bad('Purchase due changed — this record cannot be restored safely');
   await q(`UPDATE purchases SET payment=payment+?,due=due-? WHERE id=?`,
    [taka(amtC),taka(amtC),a.target_id],conn);
  }else if(a.target_type==='invoice'){
   const inv=await one(`SELECT status,due FROM invoices WHERE id=? FOR UPDATE`,
    [a.target_id],conn);
   if(!inv||inv.status!=='completed'||cents(inv.due)<amtC)
    throw bad('Invoice due changed — this record cannot be restored safely');
   await q(`UPDATE invoices SET payment=payment+?,due=due-? WHERE id=?`,
    [taka(amtC),taka(amtC),a.target_id],conn);
  }
  await recordAlloc(conn,{sourceType:a.source_type,sourceId:a.source_id,
   partyType:a.party_type,partyId:a.party_id,targetType:a.target_type,
   targetId:a.target_id,amountC:amtC});
 }
}
/* Allocate a supplier-side payment. Selected purchase = that purchase
   only (never oldest-first ignoring the selection). No selection =
   opening due first, then oldest purchase due. Records allocations. */
async function allocateSupplier(conn,{supplierId,amountC,selectedPurchaseId,
 sourceType,sourceId,excludePurchaseId,branchId}){
 const out=[];let left=amountC;
 const sup=await one(`SELECT * FROM suppliers WHERE id=? FOR UPDATE`,
  [supplierId],conn);
 if(!sup)throw bad('Supplier not found');
 if(selectedPurchaseId){
  const p=await one(`SELECT * FROM purchases WHERE id=? FOR UPDATE`,
   [selectedPurchaseId],conn);
  if(!p||Number(p.supplier_id)!==Number(supplierId))
   throw bad('Selected purchase does not belong to this supplier');
  if(p.status!=='completed')throw bad('Selected purchase is not completed');
  if(branchId&&Number(p.branch_id)!==Number(branchId))
   throw bad('Selected purchase belongs to another branch — pay it from that branch');
  if(cents(p.due)<amountC)
   throw bad(`Amount is more than selected purchase due ${taka(cents(p.due))}`);
  await q(`UPDATE purchases SET payment=payment+?,due=due-? WHERE id=?`,
   [taka(amountC),taka(amountC),p.id],conn);
  await recordAlloc(conn,{sourceType,sourceId,partyType:'supplier',
   partyId:supplierId,targetType:'purchase',targetId:p.id,amountC});
  out.push({target_type:'purchase',target_id:p.id,amount:taka(amountC)});
  return out;
 }
 // Opening due counted once: a branch party's opening due is payable
 // only from its own branch; a global party's from any one branch.
 const openPay=branchId&&sup.branch_id&&Number(sup.branch_id)!==Number(branchId)
  ?0:Math.min(left,Math.max(0,cents(sup.opening_due)));
 if(openPay>0){
  await q(`UPDATE suppliers SET opening_due=opening_due-? WHERE id=?`,
   [taka(openPay),supplierId],conn);
  await recordAlloc(conn,{sourceType,sourceId,partyType:'supplier',
   partyId:supplierId,targetType:'opening',targetId:null,amountC:openPay});
  out.push({target_type:'opening',target_id:null,amount:taka(openPay)});
  left-=openPay;
 }
 if(left>0){
  const olds=await q(`SELECT id,due FROM purchases WHERE supplier_id=?
   AND status='completed' AND due>0 AND id<>?
   ${branchId?'AND branch_id=?':''}
   ORDER BY purchase_date,id FOR UPDATE`,
   branchId?[supplierId,excludePurchaseId||0,branchId]
    :[supplierId,excludePurchaseId||0],conn);
  for(const o of olds){if(left<=0)break;
   const pay=Math.min(left,cents(o.due));
   await q(`UPDATE purchases SET payment=payment+?,due=due-? WHERE id=?`,
    [taka(pay),taka(pay),o.id],conn);
   await recordAlloc(conn,{sourceType,sourceId,partyType:'supplier',
    partyId:supplierId,targetType:'purchase',targetId:o.id,amountC:pay});
   out.push({target_type:'purchase',target_id:o.id,amount:taka(pay)});
   left-=pay;}
 }
 if(left>0)throw bad('Payment cannot exceed supplier due');
 return out;
}
/* Customer-side mirror. Selected invoice = that invoice only. */
async function allocateCustomer(conn,{customerId,amountC,selectedInvoiceId,
 sourceType,sourceId,excludeInvoiceId,branchId}){
 const out=[];let left=amountC;
 const cust=await one(`SELECT * FROM customers WHERE id=? FOR UPDATE`,
  [customerId],conn);
 if(!cust)throw bad('Customer not found');
 if(selectedInvoiceId){
  const inv=await one(`SELECT * FROM invoices WHERE id=? FOR UPDATE`,
   [selectedInvoiceId],conn);
  if(!inv||Number(inv.customer_id)!==Number(customerId))
   throw bad('Selected invoice does not belong to this customer');
  if(inv.status!=='completed')throw bad('Selected invoice is not completed');
  if(branchId&&Number(inv.branch_id)!==Number(branchId))
   throw bad('Selected invoice belongs to another branch — pay it from that branch');
  if(cents(inv.due)<amountC)
   throw bad(`Amount is more than selected invoice due ${taka(cents(inv.due))}`);
  await q(`UPDATE invoices SET payment=payment+?,due=due-? WHERE id=?`,
   [taka(amountC),taka(amountC),inv.id],conn);
  await recordAlloc(conn,{sourceType,sourceId,partyType:'customer',
   partyId:customerId,targetType:'invoice',targetId:inv.id,amountC});
  out.push({target_type:'invoice',target_id:inv.id,amount:taka(amountC)});
  return out;
 }
 const openPay=branchId&&cust.branch_id&&Number(cust.branch_id)!==Number(branchId)
  ?0:Math.min(left,Math.max(0,cents(cust.opening_due)));
 if(openPay>0){
  await q(`UPDATE customers SET opening_due=opening_due-? WHERE id=?`,
   [taka(openPay),customerId],conn);
  await recordAlloc(conn,{sourceType,sourceId,partyType:'customer',
   partyId:customerId,targetType:'opening',targetId:null,amountC:openPay});
  out.push({target_type:'opening',target_id:null,amount:taka(openPay)});
  left-=openPay;
 }
 if(left>0){
  const invs=await q(`SELECT id,due FROM invoices WHERE customer_id=?
   AND status='completed' AND due>0 AND id<>?
   ${branchId?'AND branch_id=?':''}
   ORDER BY sale_date,id FOR UPDATE`,
   branchId?[customerId,excludeInvoiceId||0,branchId]
    :[customerId,excludeInvoiceId||0],conn);
  for(const inv of invs){if(left<=0)break;
   const pay=Math.min(left,cents(inv.due));
   await q(`UPDATE invoices SET payment=payment+?,due=due-? WHERE id=?`,
    [taka(pay),taka(pay),inv.id],conn);
   await recordAlloc(conn,{sourceType,sourceId,partyType:'customer',
    partyId:customerId,targetType:'invoice',targetId:inv.id,amountC:pay});
   out.push({target_type:'invoice',target_id:inv.id,amount:taka(pay)});
   left-=pay;}
 }
 if(left>0)throw bad('Collection cannot exceed customer due');
 return out;
}
/* Due payable from ONE branch: party opening due + that branch's
   completed invoice/purchase due. Used to cap due-pay so a branch
   user can never settle (or learn) another branch's due. */
async function customerBranchDueC(conn,customerId,branchId){
 const c=await one(`SELECT opening_due,branch_id FROM customers WHERE id=?`,[customerId],conn);
 if(!c)return 0;
 const openingC=c.branch_id&&Number(c.branch_id)!==Number(branchId)
  ?0:Math.max(0,cents(c.opening_due));
 const r=await one(`SELECT COALESCE(SUM(due),0) d FROM invoices
  WHERE customer_id=? AND status='completed' AND branch_id=?`,
  [customerId,branchId],conn);
 return openingC+cents(r.d);}
async function supplierBranchDueC(conn,supplierId,branchId){
 const s2=await one(`SELECT opening_due,branch_id FROM suppliers WHERE id=?`,[supplierId],conn);
 if(!s2)return 0;
 const openingC=s2.branch_id&&Number(s2.branch_id)!==Number(branchId)
  ?0:Math.max(0,cents(s2.opening_due));
 const r=await one(`SELECT COALESCE(SUM(due),0) d FROM purchases
  WHERE supplier_id=? AND status='completed' AND branch_id=?`,
  [supplierId,branchId],conn);
 return openingC+cents(r.d);}
module.exports={recordAlloc,allocRows,reverseAllocations,applyAllocations,
 allocateSupplier,allocateCustomer,customerBranchDueC,supplierBranchDueC};
