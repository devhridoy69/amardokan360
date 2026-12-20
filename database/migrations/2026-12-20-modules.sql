-- New modules 2026-12-20: warehouses, stock transfers, racks/product_racks,
-- cashier shifts, HRM (employees/attendance/salary), advance bookings.
-- Idempotent: CREATE TABLE IF NOT EXISTS only (safe to re-run).

-- ===== New modules (2026-12-20): warehouse / stock transfer / rack,
-- cashier shift, HRM (employees/attendance/salary), advance booking =====
CREATE TABLE IF NOT EXISTS warehouses(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, name VARCHAR(120) NOT NULL,
 address VARCHAR(255) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_wh_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_wh_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_wh_branch_status(branch_id,status)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS stock_transfers(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 transfer_no VARCHAR(30) NOT NULL UNIQUE,
 from_branch_id BIGINT UNSIGNED NOT NULL, to_branch_id BIGINT UNSIGNED NOT NULL,
 warehouse_id BIGINT UNSIGNED NULL,
 status ENUM('pending','approved','completed','rejected','cancelled')
   NOT NULL DEFAULT 'pending',
 note VARCHAR(500) NULL, created_by BIGINT UNSIGNED NULL,
 approved_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 completed_at TIMESTAMP NULL,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_st_from FOREIGN KEY(from_branch_id) REFERENCES branches(id),
 CONSTRAINT fk_st_to FOREIGN KEY(to_branch_id) REFERENCES branches(id),
 CONSTRAINT fk_st_wh FOREIGN KEY(warehouse_id) REFERENCES warehouses(id) ON DELETE SET NULL,
 CONSTRAINT fk_st_creator FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 CONSTRAINT fk_st_approver FOREIGN KEY(approved_by) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_st_from_status_date(from_branch_id,status,created_at),
 INDEX idx_st_to_status_date(to_branch_id,status,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS stock_transfer_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 transfer_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 product_name VARCHAR(180) NOT NULL, qty DECIMAL(12,3) NOT NULL,
 CONSTRAINT fk_sti_transfer FOREIGN KEY(transfer_id) REFERENCES stock_transfers(id) ON DELETE CASCADE,
 CONSTRAINT fk_sti_product FOREIGN KEY(product_id) REFERENCES products(id),
 INDEX idx_sti_transfer(transfer_id), INDEX idx_sti_product(product_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS cashier_shifts(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, user_id BIGINT UNSIGNED NOT NULL,
 account_id BIGINT UNSIGNED NULL,
 opening_cash DECIMAL(12,2) NOT NULL DEFAULT 0,
 expected_cash DECIMAL(12,2) NULL, counted_cash DECIMAL(12,2) NULL,
 difference DECIMAL(12,2) NULL,
 status ENUM('open','closed') NOT NULL DEFAULT 'open',
 opened_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 closed_at TIMESTAMP NULL, note VARCHAR(500) NULL,
 CONSTRAINT fk_cs_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_cs_user FOREIGN KEY(user_id) REFERENCES users(id),
 CONSTRAINT fk_cs_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 INDEX idx_cs_user_branch_status(user_id,branch_id,status),
 INDEX idx_cs_branch_status_date(branch_id,status,opened_at)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS employees(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, name VARCHAR(120) NOT NULL,
 phone VARCHAR(30) NULL, email VARCHAR(160) NULL,
 designation VARCHAR(80) NULL, department VARCHAR(80) NULL,
 salary DECIMAL(12,2) NOT NULL DEFAULT 0, join_date DATE NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_emp_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_emp_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_emp_branch_status(branch_id,status), INDEX idx_emp_name(name)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS employee_attendance(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 employee_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 att_date DATE NOT NULL,
 status ENUM('present','absent','leave') NOT NULL DEFAULT 'present',
 note VARCHAR(255) NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_att_employee_date(employee_id,att_date),
 CONSTRAINT fk_att_employee FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
 CONSTRAINT fk_att_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 INDEX idx_att_branch_date(branch_id,att_date)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS salary_payments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 employee_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 account_id BIGINT UNSIGNED NULL, month_label VARCHAR(40) NOT NULL,
 amount DECIMAL(12,2) NOT NULL, payment_date DATE NOT NULL,
 note VARCHAR(500) NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_sal_employee FOREIGN KEY(employee_id) REFERENCES employees(id),
 CONSTRAINT fk_sal_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_sal_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 CONSTRAINT fk_sal_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_sal_branch_date(branch_id,payment_date),
 INDEX idx_sal_employee_date(employee_id,payment_date)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS advance_bookings(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 booking_no VARCHAR(30) NOT NULL UNIQUE,
 branch_id BIGINT UNSIGNED NOT NULL, customer_id BIGINT UNSIGNED NULL,
 customer_name VARCHAR(120) NOT NULL, phone VARCHAR(30) NULL,
 total DECIMAL(12,2) NOT NULL DEFAULT 0, advance DECIMAL(12,2) NOT NULL DEFAULT 0,
 due DECIMAL(12,2) NOT NULL DEFAULT 0, delivery_date DATE NULL,
 status ENUM('booked','converted','cancelled') NOT NULL DEFAULT 'booked',
 invoice_id BIGINT UNSIGNED NULL, account_id BIGINT UNSIGNED NULL,
 note VARCHAR(500) NULL, reserve_stock TINYINT(1) NOT NULL DEFAULT 0,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_ab_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_ab_customer FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE SET NULL,
 CONSTRAINT fk_ab_invoice FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE SET NULL,
 CONSTRAINT fk_ab_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 CONSTRAINT fk_ab_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_ab_branch_status_date(branch_id,status,created_at),
 INDEX idx_ab_customer(customer_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS advance_booking_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 booking_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 product_name VARCHAR(180) NOT NULL, rate DECIMAL(12,2) NOT NULL,
 qty DECIMAL(12,3) NOT NULL, line_total DECIMAL(12,2) NOT NULL,
 CONSTRAINT fk_abi_booking FOREIGN KEY(booking_id) REFERENCES advance_bookings(id) ON DELETE CASCADE,
 CONSTRAINT fk_abi_product FOREIGN KEY(product_id) REFERENCES products(id),
 INDEX idx_abi_booking(booking_id), INDEX idx_abi_product(product_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS racks(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, warehouse_id BIGINT UNSIGNED NULL,
 name VARCHAR(120) NOT NULL, code VARCHAR(60) NULL, description VARCHAR(255) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_rack_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_rack_wh FOREIGN KEY(warehouse_id) REFERENCES warehouses(id) ON DELETE SET NULL,
 INDEX idx_rack_branch_status(branch_id,status)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS product_racks(
 product_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 rack_id BIGINT UNSIGNED NOT NULL, bin VARCHAR(60) NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY(product_id,branch_id),
 CONSTRAINT fk_pr_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE,
 CONSTRAINT fk_pr_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE CASCADE,
 CONSTRAINT fk_pr_rack FOREIGN KEY(rack_id) REFERENCES racks(id) ON DELETE CASCADE,
 INDEX idx_pr_rack(rack_id), INDEX idx_pr_branch(branch_id)) ENGINE=InnoDB;
