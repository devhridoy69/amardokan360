'use strict';
const {q,one}=require('./db');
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
module.exports={reservedQty,RESERVED_SQL};
