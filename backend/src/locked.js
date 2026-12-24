'use strict';
/* Locked closing enforcement.
   A locked legacy closing freezes its branch (and account, when the
   closing names one) up to period_date: any money/stock mutation
   whose document date OR effective ledger date falls in the locked
   period is blocked — for Admin too. The only way through is the
   existing Admin unlock flow (POST /closing-balances/:id/unlock),
   then re-lock after the correction.
   A locked salesman counter closing freezes only that salesman's
   own entries for that date; other salesmen keep working. */
const {one}=require('./db');
const {HttpError}=require('./helpers');
const iso=v=>String(v||'').slice(0,10);
const {dhakaToday}=require('./dhaka-date');
const today=dhakaToday;
async function assertPeriodOpen(conn,{branchId,date,accountId,userId,label}){
 const d=iso(date)||today();
 if(!branchId)return;
 const legacy=await one(`SELECT id,period_date FROM closing_balances
  WHERE branch_id=? AND status='locked' AND salesman_user_id IS NULL
   AND period_date>=? AND (account_id IS NULL OR account_id=?)
  ORDER BY period_date LIMIT 1`,[branchId,d,accountId||0],conn);
 if(legacy)throw new HttpError(409,'PERIOD_LOCKED',
  `Period is locked up to ${iso(legacy.period_date)} for this branch — `+
  `${label||'This entry'} cannot be saved, edited or deleted in a locked period. `+
  'Ask Admin to unlock the closing first, or use a later date.');
 if(userId){
  const counter=await one(`SELECT id,period_date FROM closing_balances
   WHERE branch_id=? AND status='locked' AND salesman_user_id=?
    AND period_date=? ORDER BY period_date LIMIT 1`,
   [branchId,userId,d],conn);
  if(counter)throw new HttpError(409,'PERIOD_LOCKED',
   `Your day closing for ${iso(counter.period_date)} is locked — `+
   `${label||'This entry'} cannot be changed now. `+
   'Ask Admin to unlock the closing first.');}
}
/* Document date + effective date: a return/delete today of a locked
   day's invoice still rewrites that locked day, so both must be open. */
async function assertDatesOpen(conn,opts,dates){
 const seen=new Set();
 for(const date of dates){
  const d=iso(date)||today();
  if(seen.has(d))continue;seen.add(d);
  await assertPeriodOpen(conn,{...opts,date:d});}
}
module.exports={assertPeriodOpen,assertDatesOpen,today};
