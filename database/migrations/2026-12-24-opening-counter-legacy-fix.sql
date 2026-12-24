-- Legacy account-opening anchor rows are not salesman counter openings.
-- Applied rows (applied=1), rows carried from a locked closing, and
-- non-cash opening rows must not carry salesman/shift: otherwise they
-- show as phantom salesman entries and can collide with the unique
-- counter-opening key, blocking the salesman from submitting his own
-- cash in hand ("already submitted"). Counter openings are always
-- balance_type='cash', applied=0, source_closing_id NULL, with
-- salesman_user_id + shift_name set, so this never touches them.
-- Idempotent: safe to re-run.
UPDATE opening_balances
 SET salesman_user_id=NULL, shift_name=NULL
 WHERE salesman_user_id IS NOT NULL
   AND (applied=1 OR source_closing_id IS NOT NULL
        OR balance_type<>'cash');
