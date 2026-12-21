-- AmarDokan360 production schema — MariaDB 10.6+ ONLY (InnoDB, utf8mb4).
-- Fresh install:  mariadb -u root -p < database/schema.sql
--                 mariadb -u root -p amardokan360 < database/seed.sql
-- Existing DB:    apply database/migrations/2026-12-19-backend-v2.sql instead.
-- Optimized: composite indexes match API query patterns (branch+date+status,
-- barcode, mobile, search), DECIMAL money, FK integrity, CHECK guards.
CREATE DATABASE IF NOT EXISTS amardokan360 CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE amardokan360;
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS branches(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 code VARCHAR(30) NULL UNIQUE, name VARCHAR(120) NOT NULL,
 address VARCHAR(255) NULL, mobile VARCHAR(30) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_branches_status(status)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS roles(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 slug VARCHAR(60) NOT NULL UNIQUE, name VARCHAR(80) NOT NULL UNIQUE,
 base_role ENUM('admin','manager','staff') NOT NULL DEFAULT 'staff',
 is_system TINYINT(1) NOT NULL DEFAULT 0,
 permissions JSON NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_roles_system(is_system)) ENGINE=InnoDB;
INSERT IGNORE INTO roles(slug,name,base_role,is_system,permissions) VALUES
 ('admin','Admin','admin',1,NULL),('manager','Manager','manager',1,NULL),
 ('staff','Staff','staff',1,NULL),('custom','Custom','staff',1,NULL);

CREATE TABLE IF NOT EXISTS users(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 username VARCHAR(60) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL,
 full_name VARCHAR(120) NOT NULL, email VARCHAR(160) NULL, mobile VARCHAR(30) NULL,
 role ENUM('admin','manager','staff') NOT NULL DEFAULT 'staff',
 role_id BIGINT UNSIGNED NULL,
 branch_id BIGINT UNSIGNED NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 token_version INT NOT NULL DEFAULT 0,
 can_create_users TINYINT(1) NOT NULL DEFAULT 0, created_by BIGINT UNSIGNED NULL,
 failed_attempts INT NOT NULL DEFAULT 0, locked_until TIMESTAMP NULL,
 last_login_at TIMESTAMP NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_users_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE SET NULL,
 CONSTRAINT fk_users_role FOREIGN KEY(role_id) REFERENCES roles(id) ON DELETE SET NULL,
 INDEX idx_users_role(role_id),
 INDEX idx_users_branch_status(branch_id,status)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS refresh_tokens(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL, token_hash CHAR(64) NOT NULL UNIQUE,
 family CHAR(36) NOT NULL, expires_at TIMESTAMP NOT NULL,
 revoked_at TIMESTAMP NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_rt_user(user_id), INDEX idx_rt_family(family),
 CONSTRAINT fk_rt_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_branches(
 user_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 PRIMARY KEY(user_id,branch_id),
 CONSTRAINT fk_ub_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
 CONSTRAINT fk_ub_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE CASCADE,
 INDEX idx_ub_branch(branch_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_permissions(
 user_id BIGINT UNSIGNED NOT NULL, page VARCHAR(60) NOT NULL,
 actions JSON NOT NULL, PRIMARY KEY(user_id,page),
 CONSTRAINT fk_up_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS product_groups(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(80) NOT NULL UNIQUE) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS product_units(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(40) NOT NULL UNIQUE) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(180) NOT NULL, barcode VARCHAR(64) NOT NULL UNIQUE,
 group_name VARCHAR(80) NOT NULL DEFAULT 'General', unit VARCHAR(40) NOT NULL DEFAULT 'Pcs',
 description VARCHAR(255) NULL,
 buy_price DECIMAL(12,2) NOT NULL DEFAULT 0, sell_price DECIMAL(12,2) NOT NULL DEFAULT 0,
 alert_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT chk_product_price CHECK(buy_price>=0 AND sell_price>=buy_price),
 INDEX idx_products_name(name), INDEX idx_products_group_status(group_name,status),
 FULLTEXT INDEX ft_products_name(name)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS branch_stock(
 branch_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 qty DECIMAL(12,3) NOT NULL DEFAULT 0, discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY(branch_id,product_id),
 CONSTRAINT fk_bs_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE CASCADE,
 CONSTRAINT fk_bs_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE,
 INDEX idx_bs_product(product_id), INDEX idx_bs_branch_qty(branch_id,qty)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS stock_updates(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 qty_added DECIMAL(12,3) NOT NULL, new_stock DECIMAL(12,3) NOT NULL,
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_su_branch_date(branch_id,created_at), INDEX idx_su_product(product_id),
 INDEX idx_su_user_date(created_by,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS discount_updates(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 discount DECIMAL(12,2) NOT NULL, new_price DECIMAL(12,2) NOT NULL,
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_du_branch_date(branch_id,created_at), INDEX idx_du_user_date(created_by,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS product_damage(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 qty DECIMAL(12,3) NOT NULL, loss_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 note VARCHAR(255) NULL, created_by BIGINT UNSIGNED NULL,
 damage_date DATE NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_dmg_branch_date(branch_id,damage_date)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS customer_groups(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(80) NOT NULL UNIQUE) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS customers(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(120) NOT NULL, mobile VARCHAR(30) NULL, email VARCHAR(160) NULL,
 address VARCHAR(255) NULL, group_name VARCHAR(80) NOT NULL DEFAULT 'General',
 branch_id BIGINT UNSIGNED NULL, opening_due DECIMAL(12,2) NOT NULL DEFAULT 0,
 points INT NOT NULL DEFAULT 0,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_customers_mobile(mobile), INDEX idx_customers_name(name),
 INDEX idx_customers_group(group_name)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS suppliers(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 company_name VARCHAR(160) NOT NULL, proprietor_name VARCHAR(120) NULL,
 mobile VARCHAR(30) NULL, email VARCHAR(160) NULL, address VARCHAR(255) NULL,
 group_name VARCHAR(80) NOT NULL DEFAULT 'General',
 opening_due DECIMAL(12,2) NOT NULL DEFAULT 0,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_suppliers_mobile(mobile), INDEX idx_suppliers_name(company_name)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS accounts(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(100) NOT NULL UNIQUE, type VARCHAR(40) NOT NULL DEFAULT 'cash',
 opening_balance DECIMAL(14,2) NOT NULL DEFAULT 0,
 branch_id BIGINT UNSIGNED NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS invoices(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 invoice_no VARCHAR(30) NOT NULL UNIQUE,
 branch_id BIGINT UNSIGNED NOT NULL, customer_id BIGINT UNSIGNED NULL,
 customer_name VARCHAR(120) NOT NULL DEFAULT 'Walking Customer',
 customer_mobile VARCHAR(30) NULL, customer_address VARCHAR(255) NULL,
 created_by BIGINT UNSIGNED NULL, account_id BIGINT UNSIGNED NULL,
 subtotal DECIMAL(12,2) NOT NULL DEFAULT 0, discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 vat DECIMAL(12,2) NOT NULL DEFAULT 0, transport DECIMAL(12,2) NOT NULL DEFAULT 0,
 total_bill DECIMAL(12,2) NOT NULL DEFAULT 0, cost_total DECIMAL(12,2) NOT NULL DEFAULT 0,
 payment DECIMAL(12,2) NOT NULL DEFAULT 0, due DECIMAL(12,2) NOT NULL DEFAULT 0,
 receive DECIMAL(12,2) NOT NULL DEFAULT 0, change_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 points_earned INT NOT NULL DEFAULT 0, points_used INT NOT NULL DEFAULT 0,
 previous_due DECIMAL(12,2) NOT NULL DEFAULT 0,
 account VARCHAR(60) NOT NULL DEFAULT 'cash', payment_method VARCHAR(60) NOT NULL DEFAULT 'COD',
 customer_note VARCHAR(500) NULL, due_collection_date DATE NULL,
 sale_date DATE NULL, return_date DATE NULL,
 returned_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 status ENUM('completed','draft','returned','deleted') NOT NULL DEFAULT 'completed',
 deleted_from_status ENUM('completed','draft','returned') NULL,
 stock_reserved TINYINT(1) NOT NULL DEFAULT 0,
 idempotency_key VARCHAR(128) NULL UNIQUE,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_inv_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_inv_customer FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE SET NULL,
 CONSTRAINT fk_inv_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 CONSTRAINT fk_inv_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 INDEX idx_inv_branch_status_date(branch_id,status,sale_date),
 INDEX idx_inv_customer_status(customer_id,status),
 INDEX idx_inv_status_date(status,sale_date), INDEX idx_inv_user_date(created_by,sale_date),
 INDEX idx_inv_mobile(customer_mobile)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS invoice_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 invoice_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 product_name VARCHAR(180) NOT NULL, description VARCHAR(255) NULL,
 rate DECIMAL(12,2) NOT NULL, discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 price DECIMAL(12,2) NOT NULL, buy_price DECIMAL(12,2) NOT NULL DEFAULT 0,
 qty DECIMAL(12,3) NOT NULL, returned_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 line_total DECIMAL(12,2) NOT NULL,
 CONSTRAINT fk_ii_invoice FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
 CONSTRAINT fk_ii_product FOREIGN KEY(product_id) REFERENCES products(id),
 INDEX idx_ii_invoice(invoice_id), INDEX idx_ii_product(product_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS collections(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 customer_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NULL,
 account_id BIGINT UNSIGNED NULL, amount DECIMAL(12,2) NOT NULL,
 collection_date DATE NOT NULL, note VARCHAR(255) NULL,
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_col_customer_date(customer_id,collection_date),
 INDEX idx_col_branch_date(branch_id,collection_date)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS invoice_payments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 invoice_id BIGINT UNSIGNED NOT NULL, collection_id BIGINT UNSIGNED NULL,
 amount DECIMAL(12,2) NOT NULL, kind VARCHAR(30) NOT NULL DEFAULT 'collection',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_ip_invoice(invoice_id), INDEX idx_ip_collection(collection_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS purchases(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 purchase_no VARCHAR(30) NULL UNIQUE, challan_no VARCHAR(40) NULL,
 supplier_note VARCHAR(255) NULL, due_collection_date DATE NULL,
 expense_category VARCHAR(80) NULL, previous_due DECIMAL(12,2) NOT NULL DEFAULT 0,
 branch_id BIGINT UNSIGNED NOT NULL,
 supplier_id BIGINT UNSIGNED NULL, supplier_name VARCHAR(160) NULL,
 account_id BIGINT UNSIGNED NULL,
 subtotal DECIMAL(12,2) NOT NULL DEFAULT 0, discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 vat DECIMAL(12,2) NOT NULL DEFAULT 0, transport DECIMAL(12,2) NOT NULL DEFAULT 0,
 total_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 payment DECIMAL(12,2) NOT NULL DEFAULT 0, due DECIMAL(12,2) NOT NULL DEFAULT 0,
 returned_amount DECIMAL(12,2) NOT NULL DEFAULT 0, return_date DATE NULL,
 purchase_date DATE NULL, status ENUM('completed','draft','returned','deleted') NOT NULL DEFAULT 'completed',
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_pur_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_pur_supplier FOREIGN KEY(supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
 INDEX idx_pur_branch_status_date(branch_id,status,purchase_date),
 INDEX idx_pur_supplier_status(supplier_id,status)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS purchase_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 purchase_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 product_name VARCHAR(180) NOT NULL, buy_price DECIMAL(12,2) NOT NULL,
 sell_price DECIMAL(12,2) NOT NULL DEFAULT 0, qty DECIMAL(12,3) NOT NULL,
 returned_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 line_total DECIMAL(12,2) NOT NULL,
 CONSTRAINT fk_pi_purchase FOREIGN KEY(purchase_id) REFERENCES purchases(id) ON DELETE CASCADE,
 INDEX idx_pi_purchase(purchase_id), INDEX idx_pi_product(product_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS supplier_payments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 supplier_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NULL,
 account_id BIGINT UNSIGNED NULL, purchase_id BIGINT UNSIGNED NULL,
 amount DECIMAL(12,2) NOT NULL, payment_date DATE NOT NULL, note VARCHAR(255) NULL,
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_sp_supplier_date(supplier_id,payment_date),
 INDEX idx_sp_branch_date(branch_id,payment_date)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS expenses(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NULL, account_id BIGINT UNSIGNED NULL,
 title VARCHAR(160) NOT NULL, category VARCHAR(80) NULL, subcategory VARCHAR(80) NULL,
 amount DECIMAL(12,2) NOT NULL DEFAULT 0, expense_date DATE NULL,
 status ENUM('active','deleted') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_exp_branch_date(branch_id,expense_date), INDEX idx_exp_cat_date(category,expense_date)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS transfers(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 from_account_id BIGINT UNSIGNED NOT NULL, to_account_id BIGINT UNSIGNED NOT NULL,
 branch_id BIGINT UNSIGNED NULL, amount DECIMAL(12,2) NOT NULL,
 transfer_date DATE NOT NULL, note VARCHAR(255) NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_tr_date(transfer_date)) ENGINE=InnoDB;

-- Single cash ledger: balance/statement/closing all derive from here.
CREATE TABLE IF NOT EXISTS cash_ledger(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 account_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NULL,
 type VARCHAR(40) NOT NULL, amount DECIMAL(14,2) NOT NULL,
 ref_type VARCHAR(40) NULL, ref_id BIGINT UNSIGNED NULL,
 entry_date DATE NOT NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_ledger_account_date(account_id,entry_date,id),
 INDEX idx_ledger_branch_date(branch_id,entry_date),
 INDEX idx_ledger_ref(ref_type,ref_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS settings(
 k VARCHAR(80) PRIMARY KEY, v JSON NOT NULL,
 updated_by BIGINT UNSIGNED NULL,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS point_lots(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 customer_id BIGINT UNSIGNED NOT NULL, invoice_id BIGINT UNSIGNED NULL,
 points INT NOT NULL, remaining INT NOT NULL, expires_at DATE NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_lots_customer_exp(customer_id,expires_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS point_history(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 customer_id BIGINT UNSIGNED NOT NULL, type VARCHAR(30) NOT NULL,
 points INT NOT NULL, balance INT NOT NULL, source VARCHAR(120) NULL,
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_ph_customer_date(customer_id,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS barcode_history(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 product_id BIGINT UNSIGNED NULL, product_name VARCHAR(180) NULL, code VARCHAR(64) NULL,
 qty INT NOT NULL DEFAULT 1, size VARCHAR(20) NULL, type VARCHAR(20) NULL,
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_bh_date(created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS activity_logs(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NULL, branch_id BIGINT UNSIGNED NULL,
 action VARCHAR(120) NOT NULL, details VARCHAR(500) NULL,
 ip VARCHAR(64) NULL, meta JSON NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_log_date(created_at), INDEX idx_log_user_date(user_id,created_at),
 INDEX idx_log_branch_date(branch_id,created_at)) ENGINE=InnoDB;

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
 terminal_id VARCHAR(64) NULL,
 variance_status ENUM('none','pending','approved','rejected') NOT NULL DEFAULT 'none',
 approved_by BIGINT UNSIGNED NULL, approved_at TIMESTAMP NULL,
 carry_forward_from BIGINT UNSIGNED NULL,
 idempotency_key VARCHAR(128) NULL UNIQUE,
 opened_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 closed_at TIMESTAMP NULL, note VARCHAR(500) NULL,
 ledger_start_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
 ledger_end_id BIGINT UNSIGNED NULL,
 CONSTRAINT fk_cs_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_cs_user FOREIGN KEY(user_id) REFERENCES users(id),
 CONSTRAINT fk_cs_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 INDEX idx_cs_user_branch_status(user_id,branch_id,status),
 INDEX idx_cs_branch_status_date(branch_id,status,opened_at),
 INDEX idx_cs_branch_terminal_status(branch_id,terminal_id,status)) ENGINE=InnoDB;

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

CREATE TABLE IF NOT EXISTS custom_barcode_products(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, name VARCHAR(180) NOT NULL,
 code VARCHAR(60) NOT NULL, price DECIMAL(12,2) NOT NULL DEFAULT 0,
 discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_cbp_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_cbp_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 UNIQUE KEY uq_cbp_code(code), INDEX idx_cbp_branch(branch_id,created_at)) ENGINE=InnoDB;
