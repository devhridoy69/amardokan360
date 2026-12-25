'use strict';
const {q,one}=require('./db');
const {HttpError}=require('./helpers');
// Advance-booking reserve is virtual: branch_stock.qty stays the
// physical stock, and booked booking qty is unavailable to POS sale,
// draft, exchange, branch transfer and damage. Converting that booking
// excludes its own reserve; cancelling releases it by status change.
// A stock-out booking reserves future arrivals too: availability can
// go negative until enough stock arrives for the booking.
async function reservedQty(conn,branchId,productId,excludeBookingId=null){
 const row=await one(`SELECT COALESCE(SUM(abi.qty),0) qty
  FROM advance_booking_items abi
  JOIN advance_bookings ab ON ab.id=abi.booking_id
  WHERE ab.branch_id=? AND abi.product_id=? AND ab.status='booked'
   AND ab.reserve_stock=1 ${excludeBookingId?'AND ab.id<>?':''}`,
  excludeBookingId?[branchId,productId,excludeBookingId]
   :[branchId,productId],conn);
 return Number(row?.qty||0);}
const RESERVED_SQL=`COALESCE((SELECT SUM(abi.qty) FROM advance_booking_items abi
 JOIN advance_bookings ab ON ab.id=abi.booking_id
 WHERE ab.branch_id=bs.branch_id AND abi.product_id=bs.product_id
  AND ab.status='booked' AND ab.reserve_stock=1),0)`;
// Stock may never be SET below the advance-booking reserve: booked
// customers already own that qty. Returns the reserved qty.
async function assertNotBelowReserve(conn,branchId,productId,newQty,
 productName){
 const reserved=await reservedQty(conn,branchId,productId);
 if(Number(newQty)<reserved-0.0001)
  throw new HttpError(400,'RESERVED_STOCK',
   `Stock cannot be set below advance-booking reserve for `+
   `${productName||'this product'} — reserved ${reserved}, `+
   `entered ${Number(newQty)}. Convert or cancel the booking first`,
   {product_id:productId,branch_id:branchId,reserved_qty:reserved,
    requested:Number(newQty)});
 return reserved;}
// Duplicate product lines must be judged on their SUM: two lines of
// 6 against stock 10 each pass alone but together go negative.
function aggregateQty(items){
 const by=new Map();
 for(const it of items||[]){
  const pid=Number(it.product_id),qty=Number(it.qty);
  if(!pid||!(qty>0))continue;
  const cur=by.get(pid)||{...it,product_id:pid,qty:0};
  cur.qty+=qty;by.set(pid,cur);}
 return[...by.values()].sort((a,b)=>a.product_id-b.product_id);}
module.exports={reservedQty,RESERVED_SQL,assertNotBelowReserve,aggregateQty};
