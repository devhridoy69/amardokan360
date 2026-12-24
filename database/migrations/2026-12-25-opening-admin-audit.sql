-- Counter opening correction is Admin-only with cause; every amount
-- change lands in this audit/report table in the same transaction.

CREATE TABLE IF NOT EXISTS opening_balance_adjustments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 opening_balance_id BIGINT UNSIGNED NOT NULL,
 branch_id BIGINT UNSIGNED NULL,
 salesman_user_id BIGINT UNSIGNED NULL,
 salesman_name VARCHAR(160) NULL,
 entry_date DATE NULL,
 shift_name VARCHAR(60) NULL,
 old_amount DECIMAL(12,2) NOT NULL,
 new_amount DECIMAL(12,2) NOT NULL,
 cause VARCHAR(500) NOT NULL,
 created_by BIGINT UNSIGNED NULL,
 admin_name VARCHAR(160) NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_ob_adj_opening(opening_balance_id,created_at),
 INDEX idx_ob_adj_branch(branch_id,created_at),
 INDEX idx_ob_adj_salesman(salesman_user_id,created_at)) ENGINE=InnoDB;
