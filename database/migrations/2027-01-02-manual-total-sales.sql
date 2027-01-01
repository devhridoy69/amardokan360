-- Manual Total Sales: totally separate isolated module.
-- User enters total sales by hand; posts NOTHING to cash_ledger,
-- dashboard, account or reports. Opening Balance day sheet reads it
-- for Final Cash only.
CREATE TABLE IF NOT EXISTS manual_total_sales(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL,
 salesman_user_id BIGINT UNSIGNED NOT NULL,
 entry_date DATE NOT NULL,
 shift_name VARCHAR(60) NOT NULL DEFAULT 'Full-Day',
 amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 note VARCHAR(500) NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_mts_sheet(branch_id,salesman_user_id,entry_date,shift_name),
 KEY idx_mts_date(entry_date,branch_id),
 CONSTRAINT fk_mts_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_mts_salesman FOREIGN KEY(salesman_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
-- Existing Opening Balance / day-sheet users keep working; Admin can
-- untick Manual Total Sales afterwards and access stops immediately.
INSERT INTO user_permissions(user_id,page,actions)
SELECT DISTINCT up.user_id,'manualtotalsales',
 JSON_ARRAY('view','create','edit','delete','print')
 FROM user_permissions up
 WHERE up.page IN ('openingbalance','openingdaysheet')
   AND JSON_CONTAINS(up.actions,JSON_QUOTE('view'))
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
