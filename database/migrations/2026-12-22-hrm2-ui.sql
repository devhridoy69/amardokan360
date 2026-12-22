-- HRM ultra-simple UI: guarantor, pay type, rotational weekly
-- off, break timer, shift swap, payroll cycle.
ALTER TABLE employees
 ADD COLUMN IF NOT EXISTS guarantor_name VARCHAR(120) NULL,
 ADD COLUMN IF NOT EXISTS guarantor_phone VARCHAR(30) NULL,
 ADD COLUMN IF NOT EXISTS guarantor_relation VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS guarantor_nid VARCHAR(40) NULL,
 ADD COLUMN IF NOT EXISTS pay_type VARCHAR(20) NOT NULL DEFAULT 'Fixed',
 ADD COLUMN IF NOT EXISTS hourly_rate DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS daily_rate DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS shift_name VARCHAR(30) NOT NULL DEFAULT 'Full-Day',
 ADD COLUMN IF NOT EXISTS weekly_off_day TINYINT NULL,
 ADD COLUMN IF NOT EXISTS user_id BIGINT UNSIGNED NULL;
ALTER TABLE employee_attendance
 ADD COLUMN IF NOT EXISTS shift_name VARCHAR(30) NULL,
 ADD COLUMN IF NOT EXISTS break_out TIME NULL,
 ADD COLUMN IF NOT EXISTS break_in TIME NULL,
 ADD COLUMN IF NOT EXISTS break_minutes INT NOT NULL DEFAULT 0;
ALTER TABLE employee_attendance MODIFY status
 ENUM('present','late','half_day','absent','leave','holiday','weekly_off')
 NOT NULL DEFAULT 'present';
ALTER TABLE payrolls
 MODIFY month_label VARCHAR(40) NOT NULL,
 ADD COLUMN IF NOT EXISTS cycle VARCHAR(20) NOT NULL DEFAULT 'Monthly',
 ADD COLUMN IF NOT EXISTS period_start DATE NULL,
 ADD COLUMN IF NOT EXISTS period_end DATE NULL;
ALTER TABLE payrolls ADD INDEX IF NOT EXISTS idx_payroll_branch (branch_id);
ALTER TABLE payrolls DROP INDEX IF EXISTS uq_payroll_branch_month;
ALTER TABLE payrolls ADD UNIQUE KEY IF NOT EXISTS uq_payroll_branch_cycle_period
 (branch_id,cycle,month_label);
CREATE TABLE IF NOT EXISTS hrm_shifts(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, name VARCHAR(30) NOT NULL,
 start_time TIME NOT NULL, end_time TIME NOT NULL,
 grace_minutes INT NOT NULL DEFAULT 15,
 created_by BIGINT UNSIGNED NULL,
 UNIQUE KEY uq_hrm_shift(branch_id,name),
 CONSTRAINT fk_hrmshift2_branch FOREIGN KEY(branch_id) REFERENCES branches(id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS shift_swaps(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL,
 employee_id BIGINT UNSIGNED NOT NULL,
 swap_employee_id BIGINT UNSIGNED NULL,
 swap_date DATE NOT NULL,
 from_shift VARCHAR(30) NOT NULL, to_shift VARCHAR(30) NOT NULL,
 reason VARCHAR(500) NULL,
 status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
 reviewed_by BIGINT UNSIGNED NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_swap_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_swap_emp FOREIGN KEY(employee_id) REFERENCES employees(id),
 CONSTRAINT fk_swap_emp2 FOREIGN KEY(swap_employee_id) REFERENCES employees(id),
 INDEX idx_swap_branch_date(branch_id,swap_date)) ENGINE=InnoDB;

ALTER TABLE employee_advances
 ADD COLUMN IF NOT EXISTS cause VARCHAR(60) NOT NULL DEFAULT 'Advance';
