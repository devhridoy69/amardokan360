-- Salesman counter Opening/Closing workflow (2026-12-23).
-- A salesman submits the cash in hand before sitting at the counter
-- (opening_balances.salesman_user_id set, applied=0 so the account /
-- dashboard balance is NOT double-counted — the cash is already in the
-- drawer). Day-end closing is per salesman/branch/date/shift and is
-- received_from = owner/manager who handed the cash to the salesman.
-- Locking a counter closing submits the final summary + physical cash
-- to the owner/manager (handover_status submitted -> accepted by boss).
-- computed from that salesman's own cash-ledger entries (sales +
-- collection - expense). Existing opening/closing data is preserved.
-- Idempotent: safe to re-run.
ALTER TABLE opening_balances
 ADD COLUMN IF NOT EXISTS salesman_user_id BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS shift_name VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS received_from VARCHAR(160) NULL;
ALTER TABLE closing_balances
 ADD COLUMN IF NOT EXISTS salesman_user_id BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS sales_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS collection_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS expense_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS other_in DECIMAL(14,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS other_out DECIMAL(14,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS submitted_to VARCHAR(160) NULL,
 ADD COLUMN IF NOT EXISTS handover_status
  ENUM('pending','submitted','accepted') NOT NULL DEFAULT 'pending',
 ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP NULL,
 ADD COLUMN IF NOT EXISTS accepted_by BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMP NULL;
-- One counter opening per salesman/branch/date/shift (NULL salesman =
-- legacy rows stay unrestricted). One closing per salesman too, so two
-- salesmen on the same counter/shift no longer collide.
ALTER TABLE opening_balances
 ADD UNIQUE INDEX IF NOT EXISTS uq_counter_opening
  (salesman_user_id,branch_id,entry_date,shift_name);
ALTER TABLE closing_balances DROP INDEX IF EXISTS uq_closing_period;
ALTER TABLE closing_balances
 ADD UNIQUE INDEX IF NOT EXISTS uq_closing_period
  (branch_id,account_id,period_type,period_date,shift_name,salesman_user_id);
