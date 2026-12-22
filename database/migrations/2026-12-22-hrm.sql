-- HRM complete: employee profile/structure, attendance shift/leave/holiday,
-- payroll workflow, advances, documents. Idempotent column adds.
ALTER TABLE employees
 ADD COLUMN IF NOT EXISTS employee_code VARCHAR(40) NULL,
 ADD COLUMN IF NOT EXISTS photo_url MEDIUMTEXT NULL,
 ADD COLUMN IF NOT EXISTS emergency_contact VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS nid VARCHAR(40) NULL,
 ADD COLUMN IF NOT EXISTS employment_type VARCHAR(30) NOT NULL DEFAULT 'Full Time',
 ADD COLUMN IF NOT EXISTS basic_salary DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS house_rent DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS medical_allowance DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS transport_allowance DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS other_allowance DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS tax_deduction DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS pf_deduction DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30) NOT NULL DEFAULT 'Cash',
 ADD COLUMN IF NOT EXISTS bank_name VARCHAR(80) NULL,
 ADD COLUMN IF NOT EXISTS bank_account VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS mobile_banking_no VARCHAR(30) NULL,
 ADD COLUMN IF NOT EXISTS leave_balance DECIMAL(6,1) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS exit_date DATE NULL;
ALTER TABLE employees MODIFY status ENUM('active','inactive','resigned','terminated','archived') NOT NULL DEFAULT 'active';
UPDATE employees SET basic_salary=salary WHERE basic_salary=0 AND salary>0;
ALTER TABLE employee_attendance
 ADD COLUMN IF NOT EXISTS check_in TIME NULL,
 ADD COLUMN IF NOT EXISTS check_out TIME NULL,
 ADD COLUMN IF NOT EXISTS working_minutes INT NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS overtime_minutes INT NOT NULL DEFAULT 0;
ALTER TABLE employee_attendance MODIFY status ENUM('present','late','half_day','absent','leave','holiday') NOT NULL DEFAULT 'present';
ALTER TABLE salary_payments
 ADD COLUMN IF NOT EXISTS payroll_item_id BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30) NOT NULL DEFAULT 'Cash',
 ADD COLUMN IF NOT EXISTS transaction_ref VARCHAR(80) NULL,
 ADD COLUMN IF NOT EXISTS status ENUM('pending','partial','paid') NOT NULL DEFAULT 'paid';
CREATE TABLE IF NOT EXISTS hrm_shift_settings(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL UNIQUE,
 start_time TIME NOT NULL DEFAULT '09:00:00', end_time TIME NOT NULL DEFAULT '18:00:00',
 grace_minutes INT NOT NULL DEFAULT 15, half_day_minutes INT NOT NULL DEFAULT 240,
 late_penalty DECIMAL(12,2) NOT NULL DEFAULT 0,
 overtime_rate DECIMAL(12,2) NOT NULL DEFAULT 0,
 weekend_days VARCHAR(30) NOT NULL DEFAULT '5',
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_hrmshift_branch FOREIGN KEY(branch_id) REFERENCES branches(id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS employee_documents(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 employee_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 doc_type VARCHAR(40) NOT NULL, file_name VARCHAR(160) NOT NULL,
 mime_type VARCHAR(80) NULL, data_url MEDIUMTEXT NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_empdoc_emp FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
 CONSTRAINT fk_empdoc_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 INDEX idx_empdoc_emp(employee_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS holidays(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NULL, holiday_date DATE NOT NULL,
 name VARCHAR(120) NOT NULL, created_by BIGINT UNSIGNED NULL,
 UNIQUE KEY uq_holiday(branch_id,holiday_date),
 CONSTRAINT fk_holiday_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE CASCADE,
 INDEX idx_holiday_date(holiday_date)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS leave_requests(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 employee_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 from_date DATE NOT NULL, to_date DATE NOT NULL, days DECIMAL(6,1) NOT NULL DEFAULT 1,
 leave_type VARCHAR(40) NOT NULL DEFAULT 'Casual', reason VARCHAR(500) NULL,
 status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
 reviewed_by BIGINT UNSIGNED NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_leave_emp FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
 CONSTRAINT fk_leave_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 INDEX idx_leave_branch_status(branch_id,status)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS employee_advances(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 employee_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 amount DECIMAL(12,2) NOT NULL, paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 installment DECIMAL(12,2) NOT NULL DEFAULT 0,
 advance_date DATE NOT NULL, note VARCHAR(500) NULL,
 status ENUM('active','closed') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_adv_emp FOREIGN KEY(employee_id) REFERENCES employees(id),
 CONSTRAINT fk_adv_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 INDEX idx_adv_emp_status(employee_id,status)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS payrolls(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, month_label VARCHAR(7) NOT NULL,
 status ENUM('draft','approved','locked','paid') NOT NULL DEFAULT 'draft',
 total_gross DECIMAL(14,2) NOT NULL DEFAULT 0,
 total_additions DECIMAL(14,2) NOT NULL DEFAULT 0,
 total_deductions DECIMAL(14,2) NOT NULL DEFAULT 0,
 total_net DECIMAL(14,2) NOT NULL DEFAULT 0,
 total_paid DECIMAL(14,2) NOT NULL DEFAULT 0,
 created_by BIGINT UNSIGNED NULL, approved_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_payroll_branch_month(branch_id,month_label),
 CONSTRAINT fk_payroll_branch FOREIGN KEY(branch_id) REFERENCES branches(id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS payroll_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 payroll_id BIGINT UNSIGNED NOT NULL, employee_id BIGINT UNSIGNED NOT NULL,
 branch_id BIGINT UNSIGNED NOT NULL,
 gross DECIMAL(12,2) NOT NULL DEFAULT 0, additions DECIMAL(12,2) NOT NULL DEFAULT 0,
 deductions DECIMAL(12,2) NOT NULL DEFAULT 0, net DECIMAL(12,2) NOT NULL DEFAULT 0,
 paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 present_days DECIMAL(6,1) NOT NULL DEFAULT 0, late_days INT NOT NULL DEFAULT 0,
 absent_days DECIMAL(6,1) NOT NULL DEFAULT 0, leave_days DECIMAL(6,1) NOT NULL DEFAULT 0,
 overtime_hours DECIMAL(8,2) NOT NULL DEFAULT 0,
 breakdown JSON NULL,
 status ENUM('pending','partial','paid') NOT NULL DEFAULT 'pending',
 payment_method VARCHAR(30) NULL, transaction_ref VARCHAR(80) NULL,
 payment_date DATE NULL, account_id BIGINT UNSIGNED NULL,
 UNIQUE KEY uq_payroll_item(payroll_id,employee_id),
 CONSTRAINT fk_pitem_payroll FOREIGN KEY(payroll_id) REFERENCES payrolls(id) ON DELETE CASCADE,
 CONSTRAINT fk_pitem_emp FOREIGN KEY(employee_id) REFERENCES employees(id),
 CONSTRAINT fk_pitem_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 INDEX idx_pitem_emp(employee_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS payroll_adjustments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 payroll_item_id BIGINT UNSIGNED NOT NULL,
 kind ENUM('addition','deduction') NOT NULL, label VARCHAR(80) NOT NULL,
 amount DECIMAL(12,2) NOT NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_padj_item FOREIGN KEY(payroll_item_id) REFERENCES payroll_items(id) ON DELETE CASCADE,
 INDEX idx_padj_item(payroll_item_id)) ENGINE=InnoDB;
