-- Shift Cash Reconciliation upgrade (2026-12-21): terminal, movements,
-- denominations, variance approval, idempotency. Idempotent-ish: runner
-- records applied migrations once; ADD COLUMN IF NOT EXISTS guarded by information_schema
-- is not available in plain SQL, so this file runs exactly once per DB.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128) NULL UNIQUE;
ALTER TABLE cashier_shifts
 ADD COLUMN IF NOT EXISTS terminal_id VARCHAR(64) NULL,
 ADD COLUMN IF NOT EXISTS variance_status ENUM('none','pending','approved','rejected') NOT NULL DEFAULT 'none',
 ADD COLUMN IF NOT EXISTS approved_by BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP NULL,
 ADD COLUMN IF NOT EXISTS carry_forward_from BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128) NULL UNIQUE,
 ADD INDEX IF NOT EXISTS idx_cs_branch_terminal_status(branch_id,terminal_id,status);
CREATE TABLE IF NOT EXISTS cash_movements(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 shift_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 type ENUM('CASH_IN','CASH_OUT','SAFE_DROP','REFUND_CASH','ADJUSTMENT') NOT NULL,
 amount DECIMAL(12,2) NOT NULL, reason VARCHAR(500) NULL,
 idempotency_key VARCHAR(128) NULL UNIQUE,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_cm_shift FOREIGN KEY(shift_id) REFERENCES cashier_shifts(id),
 CONSTRAINT fk_cm_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 INDEX idx_cm_shift(shift_id,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS cash_shift_denominations(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 shift_id BIGINT UNSIGNED NOT NULL,
 denomination DECIMAL(12,2) NOT NULL, qty INT NOT NULL DEFAULT 0,
 amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 CONSTRAINT fk_csd_shift FOREIGN KEY(shift_id) REFERENCES cashier_shifts(id),
 UNIQUE KEY uq_csd_shift_denom(shift_id,denomination)) ENGINE=InnoDB;
ALTER TABLE cashier_shifts ADD COLUMN IF NOT EXISTS ledger_start_id BIGINT UNSIGNED NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS ledger_end_id BIGINT UNSIGNED NULL;
UPDATE cashier_shifts SET ledger_start_id=(SELECT COALESCE(MAX(id),0) FROM cash_ledger) WHERE status='open' AND ledger_start_id=0;
