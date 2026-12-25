'use strict';
/* Previous/opening due is money already owed. Editing a customer or
   supplier must never silently reduce (or invent) that due: cash
   collection / supplier payment is the normal way down, and any
   direct correction is an Admin adjustment with a written cause,
   recorded in due_adjustments + activity log in the same transaction. */
const {bad,forbidden,clean}=require('./helpers');
const {cents,taka}=require('./money');
const {can}=require('./permissions');

function openingDueChange(req,current,next,label){
 if(next===undefined||next===null)return null;
 const oldC=cents(current),newC=cents(next);
 if(oldC===newC)return null;
 // Opening Due permission (openingdue edit) or Admin, always with a
 // written cause recorded in due_adjustments. Nobody else may move
 // Previous Due by editing the party.
 if(!req.user||!can(req.user,'openingdue','edit'))
  throw forbidden(`Previous Due cannot be changed here — Opening Due `+
   `permission is required. `+
   (label==='Supplier'
    ?'Pay the supplier due first, or ask Admin for an adjustment with cause'
    :'Collect the customer due first, or ask Admin for an adjustment with cause'));
 const cause=clean(req.body&&req.body.adjustment_cause,500);
 if(!cause)throw bad('Adjustment Cause is required — write why Previous Due is being changed');
 return{oldC,newC,oldDue:taka(oldC),newDue:taka(newC),cause};
}

async function recordDueAdjustment(conn,req,{partyType,partyId,partyName,branchId,change}){
 if(!change)return;
 const {q}=require('./db');
 await q(`INSERT INTO due_adjustments
  (party_type,party_id,party_name,branch_id,old_due,new_due,cause,created_by)
  VALUES(?,?,?,?,?,?,?,?)`,
  [partyType,partyId,clean(partyName,160),branchId||null,
   change.oldDue,change.newDue,change.cause,req.user.id],conn);
}
// Opening due entered on a NEW customer/supplier is the same direct
// due adjustment: Opening Due edit permission + written cause.
// Returns a change record (0 -> amount) for due_adjustments, or null.
function openingDueCreate(req,amount,label){
 const newC=cents(amount);
 if(!(newC>0))return null;
 if(!req.user||!can(req.user,'openingdue','edit'))
  throw forbidden('Opening Due permission is required to enter '+
   `Previous Due for this ${label.toLowerCase()} — ask Admin`);
 const cause=clean(req.body&&req.body.adjustment_cause,500);
 if(!cause)throw bad('Adjustment Cause is required — write why '+
  'Previous Due is being entered');
 return{oldC:0,newC,oldDue:0,newDue:taka(newC),cause};}
module.exports={openingDueChange,openingDueCreate,recordDueAdjustment};
