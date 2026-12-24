-- Audit fixes 14-20 (2026-12-25): Previous Due adjustment audit,
-- payroll advance allocation reversal, multi-tab session rotation,
-- advance booking Dhaka date. Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS due_adjustments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 party_type ENUM('customer','supplier') NOT NULL,
 party_id BIGINT UNSIGNED NOT NULL,
 party_name VARCHAR(160) NULL,
 branch_id BIGINT UNSIGNED NULL,
 old_due DECIMAL(12,2) NOT NULL,
 new_due DECIMAL(12,2) NOT NULL,
 cause VARCHAR(500) NOT NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_due_adj_party(party_type,party_id,created_at),
 INDEX idx_due_adj_branch(branch_id,created_at)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payroll_advance_allocations(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 salary_payment_id BIGINT UNSIGNED NOT NULL,
 payroll_item_id BIGINT UNSIGNED NOT NULL,
 employee_advance_id BIGINT UNSIGNED NOT NULL,
 amount DECIMAL(12,2) NOT NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE KEY uq_pay_adv_alloc(salary_payment_id,employee_advance_id),
 INDEX idx_pay_adv_item(payroll_item_id),
 INDEX idx_pay_adv_advance(employee_advance_id)) ENGINE=InnoDB;

ALTER TABLE refresh_tokens
 ADD COLUMN IF NOT EXISTS revoke_reason VARCHAR(30) NULL AFTER revoked_at,
 ADD COLUMN IF NOT EXISTS replaced_by_id BIGINT UNSIGNED NULL AFTER revoke_reason,
 ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMP NULL AFTER replaced_by_id,
 ADD INDEX IF NOT EXISTS idx_rt_family_active(family,revoked_at);

ALTER TABLE advance_bookings
 ADD COLUMN IF NOT EXISTS booking_date DATE NULL AFTER delivery_date;
UPDATE advance_bookings SET booking_date=DATE(created_at)
 WHERE booking_date IS NULL;
