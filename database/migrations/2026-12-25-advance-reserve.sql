-- Advance booking reserve: every open booking reserves its qty
-- (virtual reserve — branch_stock stays physical, availability
-- excludes booked qty until convert/cancel).
UPDATE advance_bookings SET reserve_stock=1 WHERE status='booked';
