-- Opening Balance day sheet (salesman): expense notes only.
-- Isolated table: posts nothing to cash_ledger / dashboard / account.
-- Opening itself reuses opening_balances counter rows (applied=0).
CREATE TABLE IF NOT EXISTS opening_day_expenses(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL,
 salesman_user_id BIGINT UNSIGNED NOT NULL,
 expense_date DATE NOT NULL,
 shift_name VARCHAR(60) NOT NULL DEFAULT 'Full-Day',
 paid_to VARCHAR(160) NOT NULL,
 amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 note VARCHAR(500) NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 KEY idx_ode_sheet(salesman_user_id,branch_id,expense_date,shift_name),
 CONSTRAINT fk_ode_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_ode_salesman FOREIGN KEY(salesman_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
-- Separate permission: Settings > Opening Balance Day Sheet.
-- Existing users who already had Opening Balance view keep working;
-- Admin can untick anyone afterwards and access stops immediately.
INSERT INTO user_permissions(user_id,page,actions)
SELECT DISTINCT up.user_id,'openingdaysheet',
 JSON_ARRAY('view','create','edit','delete','print')
 FROM user_permissions up
 WHERE up.page='openingbalance'
   AND JSON_CONTAINS(up.actions,JSON_QUOTE('view'))
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
INSERT INTO user_permissions(user_id,page,actions)
SELECT u.id,'openingdaysheet',
 JSON_ARRAY('view','create','edit','delete','print')
 FROM users u WHERE u.role='admin'
   AND EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id=u.id)
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
