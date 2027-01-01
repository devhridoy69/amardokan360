-- AmarDokan360 production schema — MariaDB 10.6+ ONLY (InnoDB, utf8mb4).
-- Fresh install:  mariadb -u root -p < database/schema.sql
--                 (auto-migration then adds Main Branch + Cash + env Admin)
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
 base_role ENUM('superadmin','admin','manager','staff') NOT NULL DEFAULT 'staff',
 is_system TINYINT(1) NOT NULL DEFAULT 0,
 permissions JSON NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_roles_system(is_system)) ENGINE=InnoDB;
INSERT IGNORE INTO roles(slug,name,base_role,is_system,permissions) VALUES
 ('superadmin','Super Admin','superadmin',1,NULL),('admin','Admin','admin',1,NULL),('manager','Manager','manager',1,NULL),
 ('staff','Staff','staff',1,NULL),('custom','Custom','staff',1,NULL);

CREATE TABLE IF NOT EXISTS users(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 username VARCHAR(60) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL,
 full_name VARCHAR(120) NOT NULL, email VARCHAR(160) NULL, mobile VARCHAR(30) NULL,
 role ENUM('superadmin','admin','manager','staff') NOT NULL DEFAULT 'staff',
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
 group_name VARCHAR(80) NOT NULL DEFAULT 'General', supplier_name VARCHAR(160) NULL,
 unit VARCHAR(40) NOT NULL DEFAULT 'Pcs',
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
 warehouse_id BIGINT UNSIGNED NULL,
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
 branch_id BIGINT UNSIGNED NULL,
 opening_due DECIMAL(12,2) NOT NULL DEFAULT 0,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_suppliers_mobile(mobile), INDEX idx_suppliers_name(company_name),
 INDEX idx_suppliers_branch(branch_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS accounts(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(100) NOT NULL UNIQUE, type VARCHAR(40) NOT NULL DEFAULT 'cash',
 opening_balance DECIMAL(14,2) NOT NULL DEFAULT 0,
 icon MEDIUMTEXT NULL,
 branch_id BIGINT UNSIGNED NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS invoices(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 invoice_no VARCHAR(30) NOT NULL UNIQUE,
 branch_id BIGINT UNSIGNED NOT NULL, customer_id BIGINT UNSIGNED NULL,
 customer_name VARCHAR(120) NOT NULL DEFAULT 'Walking Customer',
 customer_mobile VARCHAR(30) NULL, customer_address VARCHAR(255) NULL,
 created_by BIGINT UNSIGNED NULL, account_id BIGINT UNSIGNED NULL, warehouse_id BIGINT UNSIGNED NULL,
 subtotal DECIMAL(12,2) NOT NULL DEFAULT 0, discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 vat DECIMAL(12,2) NOT NULL DEFAULT 0, transport DECIMAL(12,2) NOT NULL DEFAULT 0,
 total_bill DECIMAL(12,2) NOT NULL DEFAULT 0, cost_total DECIMAL(12,2) NOT NULL DEFAULT 0,
 payment DECIMAL(12,2) NOT NULL DEFAULT 0, due DECIMAL(12,2) NOT NULL DEFAULT 0,
 receive DECIMAL(12,2) NOT NULL DEFAULT 0, change_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 points_earned INT NOT NULL DEFAULT 0, points_used INT NOT NULL DEFAULT 0,
 previous_due DECIMAL(12,2) NOT NULL DEFAULT 0,
 account VARCHAR(60) NOT NULL DEFAULT 'cash', payment_method VARCHAR(60) NOT NULL DEFAULT 'COD',
 customer_note VARCHAR(500) NULL, due_collection_date DATE NULL,
 sale_date DATE NULL, return_date DATE NULL, returned_by BIGINT UNSIGNED NULL,
 returned_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 status ENUM('completed','draft','returned','deleted') NOT NULL DEFAULT 'completed',
 deleted_from_status ENUM('completed','draft','returned') NULL,
 stock_reserved TINYINT(1) NOT NULL DEFAULT 0,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_inv_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_inv_customer FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE SET NULL,
 CONSTRAINT fk_inv_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 CONSTRAINT fk_inv_returned_by FOREIGN KEY(returned_by) REFERENCES users(id) ON DELETE SET NULL,
 CONSTRAINT fk_inv_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 INDEX idx_inv_branch_status_date(branch_id,status,sale_date),
 INDEX idx_inv_customer_status(customer_id,status),
 INDEX idx_inv_status_date(status,sale_date), INDEX idx_inv_user_date(created_by,sale_date),
 INDEX idx_inv_returned_by_date(returned_by,return_date),
 INDEX idx_inv_mobile(customer_mobile)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS invoice_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 invoice_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NULL,
 custom_barcode_id BIGINT UNSIGNED NULL,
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
 previous_due DECIMAL(12,2) NULL, remaining_due DECIMAL(12,2) NULL,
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
 expense_category VARCHAR(80) NULL, purchase_group VARCHAR(80) NULL, previous_due DECIMAL(12,2) NOT NULL DEFAULT 0,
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
 discount DECIMAL(12,2) NOT NULL DEFAULT 0, note VARCHAR(255) NULL,
 returned_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 line_total DECIMAL(12,2) NOT NULL,
 CONSTRAINT fk_pi_purchase FOREIGN KEY(purchase_id) REFERENCES purchases(id) ON DELETE CASCADE,
 INDEX idx_pi_purchase(purchase_id), INDEX idx_pi_product(product_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS supplier_payments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 supplier_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NULL,
 account_id BIGINT UNSIGNED NULL, purchase_id BIGINT UNSIGNED NULL,
 amount DECIMAL(12,2) NOT NULL, payment_date DATE NOT NULL, note VARCHAR(255) NULL,
 expense_category VARCHAR(80) NULL, supplier_group VARCHAR(80) NULL,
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
 product_id BIGINT UNSIGNED NULL, branch_id BIGINT UNSIGNED NULL,
 product_name VARCHAR(180) NULL, code VARCHAR(64) NULL,
 qty INT NOT NULL DEFAULT 1, size VARCHAR(20) NULL, type VARCHAR(20) NULL,
 price DECIMAL(12,2) NULL, discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 original_price DECIMAL(12,2) NULL,
 created_by BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_bh_date(created_at), INDEX idx_bh_branch_date(branch_id,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS activity_logs(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NULL, branch_id BIGINT UNSIGNED NULL,
 action VARCHAR(120) NOT NULL, details VARCHAR(500) NULL,
 ip VARCHAR(64) NULL, meta JSON NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_log_date(created_at), INDEX idx_log_user_date(user_id,created_at),
 INDEX idx_log_branch_date(branch_id,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS deleted_reports(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NULL,
 record_type VARCHAR(40) NOT NULL,
 record_id BIGINT UNSIGNED NULL,
 record_no VARCHAR(60) NULL,
 party_name VARCHAR(160) NULL,
 amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 due_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 detail VARCHAR(500) NULL,
 cause VARCHAR(500) NOT NULL,
 deleted_by BIGINT UNSIGNED NULL,
 deleted_by_name VARCHAR(120) NULL,
 deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_delrep_date(deleted_at),
 INDEX idx_delrep_branch_date(branch_id,deleted_at),
 INDEX idx_delrep_type_date(record_type,deleted_at),
 INDEX idx_delrep_user(deleted_by)) ENGINE=InnoDB;

-- ===== New modules (2026-12-20): warehouse / stock transfer / rack,
-- cashier shift, HRM (employees/attendance/salary), advance booking =====
CREATE TABLE IF NOT EXISTS warehouses(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, name VARCHAR(120) NOT NULL,
 code VARCHAR(60) NULL UNIQUE,
 warehouse_type VARCHAR(40) NOT NULL DEFAULT 'Main Warehouse',
 address VARCHAR(255) NULL, phone VARCHAR(30) NULL,
 manager_name VARCHAR(120) NULL, capacity DECIMAL(14,3) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_wh_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_wh_user FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_wh_branch_status(branch_id,status)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS warehouse_stock(
 warehouse_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 branch_id BIGINT UNSIGNED NOT NULL, qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY(warehouse_id,product_id),
 CONSTRAINT fk_ws_warehouse FOREIGN KEY(warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE,
 CONSTRAINT fk_ws_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE,
 CONSTRAINT fk_ws_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE CASCADE,
 INDEX idx_ws_branch_product(branch_id,product_id),
 INDEX idx_ws_product(product_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS delivery_men(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(120) NOT NULL, phone VARCHAR(30) NULL,
 vehicle_no VARCHAR(60) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_delivery_men_name(name), INDEX idx_delivery_men_phone(phone)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS vehicles(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 vehicle_no VARCHAR(60) NOT NULL UNIQUE, vehicle_type VARCHAR(60) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_vehicles_no(vehicle_no)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS stock_transfers(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 transfer_no VARCHAR(30) NOT NULL UNIQUE,
 from_branch_id BIGINT UNSIGNED NOT NULL, to_branch_id BIGINT UNSIGNED NOT NULL,
 warehouse_id BIGINT UNSIGNED NULL,
 from_warehouse_id BIGINT UNSIGNED NULL, to_warehouse_id BIGINT UNSIGNED NULL,
 transfer_date DATE NULL, reference_no VARCHAR(80) NULL,
 delivery_man_id BIGINT UNSIGNED NULL,
 driver_name VARCHAR(120) NULL, vehicle_id BIGINT UNSIGNED NULL,
 vehicle_no VARCHAR(60) NULL,
 transport_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
 account_id BIGINT UNSIGNED NULL, discrepancy_note VARCHAR(500) NULL,
 status ENUM('draft','pending','in_transit','received','cancelled',
  'approved','completed','rejected') NOT NULL DEFAULT 'pending',
 note VARCHAR(500) NULL, created_by BIGINT UNSIGNED NULL,
 approved_by BIGINT UNSIGNED NULL, dispatched_by BIGINT UNSIGNED NULL,
 dispatched_at TIMESTAMP NULL, received_by BIGINT UNSIGNED NULL,
 received_at TIMESTAMP NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 completed_at TIMESTAMP NULL,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_st_from FOREIGN KEY(from_branch_id) REFERENCES branches(id),
 CONSTRAINT fk_st_to FOREIGN KEY(to_branch_id) REFERENCES branches(id),
 CONSTRAINT fk_st_wh FOREIGN KEY(warehouse_id) REFERENCES warehouses(id) ON DELETE SET NULL,
 CONSTRAINT fk_st_delivery_man FOREIGN KEY(delivery_man_id) REFERENCES delivery_men(id) ON DELETE SET NULL,
 CONSTRAINT fk_st_vehicle FOREIGN KEY(vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
 CONSTRAINT fk_st_creator FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
 CONSTRAINT fk_st_approver FOREIGN KEY(approved_by) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_st_from_status_date(from_branch_id,status,created_at),
 INDEX idx_st_to_status_date(to_branch_id,status,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS stock_transfer_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 transfer_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 product_name VARCHAR(180) NOT NULL, qty DECIMAL(12,3) NOT NULL,
 barcode VARCHAR(64) NULL, batch_no VARCHAR(80) NULL,
 received_qty DECIMAL(12,3) NULL,
 damage_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 short_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 source_before DECIMAL(12,3) NULL, source_after DECIMAL(12,3) NULL,
 dest_before DECIMAL(12,3) NULL, dest_after DECIMAL(12,3) NULL,
 rack_restore TEXT NULL,
 discrepancy_note VARCHAR(500) NULL,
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
 note VARCHAR(500) NULL, reserve_stock TINYINT(1) NOT NULL DEFAULT 1,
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
 discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 qty DECIMAL(12,3) NOT NULL, line_total DECIMAL(12,2) NOT NULL,
 CONSTRAINT fk_abi_booking FOREIGN KEY(booking_id) REFERENCES advance_bookings(id) ON DELETE CASCADE,
 CONSTRAINT fk_abi_product FOREIGN KEY(product_id) REFERENCES products(id),
 INDEX idx_abi_booking(booking_id), INDEX idx_abi_product(product_id)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS racks(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL, warehouse_id BIGINT UNSIGNED NULL,
 name VARCHAR(120) NOT NULL, code VARCHAR(60) NULL, description VARCHAR(255) NULL,
 zone VARCHAR(60) NULL, aisle VARCHAR(60) NULL, shelf VARCHAR(60) NULL,
 capacity_qty DECIMAL(12,3) NULL, location_code VARCHAR(120) NULL,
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
CREATE TABLE IF NOT EXISTS product_rack_assignments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 product_id BIGINT UNSIGNED NOT NULL, branch_id BIGINT UNSIGNED NOT NULL,
 warehouse_id BIGINT UNSIGNED NULL, rack_id BIGINT UNSIGNED NOT NULL,
 bin VARCHAR(60) NOT NULL DEFAULT '', batch_no VARCHAR(80) NOT NULL DEFAULT '',
 qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_pra_product_rack_bin_batch(product_id,branch_id,rack_id,bin,batch_no),
 CONSTRAINT fk_pra_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE,
 CONSTRAINT fk_pra_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE CASCADE,
 CONSTRAINT fk_pra_warehouse FOREIGN KEY(warehouse_id) REFERENCES warehouses(id) ON DELETE SET NULL,
 CONSTRAINT fk_pra_rack FOREIGN KEY(rack_id) REFERENCES racks(id) ON DELETE CASCADE,
 INDEX idx_pra_rack(rack_id), INDEX idx_pra_branch(branch_id),
 INDEX idx_pra_warehouse(warehouse_id)) ENGINE=InnoDB;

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
-- Opening Balance + Closing Balance split modules (2026-12-22).
-- Existing account opening balances / ledger data preserved; these tables
-- only add dated opening entries and period closing/lock records.
CREATE TABLE IF NOT EXISTS opening_balances(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL,
 account_id BIGINT UNSIGNED NULL,
 customer_id BIGINT UNSIGNED NULL,
 supplier_id BIGINT UNSIGNED NULL,
 balance_type ENUM('cash','bank_mfs','supplier_due','customer_due','stock_value')
  NOT NULL DEFAULT 'cash',
 entry_date DATE NOT NULL,
 amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 direction ENUM('receivable','payable') NOT NULL DEFAULT 'receivable',
 note VARCHAR(500) NULL,
 applied TINYINT(1) NOT NULL DEFAULT 1,
 salesman_user_id BIGINT UNSIGNED NULL,
 shift_name VARCHAR(60) NULL,
 received_from VARCHAR(160) NULL,
 source_closing_id BIGINT UNSIGNED NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_opening_source_closing(source_closing_id),
 UNIQUE KEY uq_counter_opening(salesman_user_id,branch_id,entry_date,shift_name),
 CONSTRAINT fk_ob_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_ob_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 CONSTRAINT fk_ob_customer FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE SET NULL,
 CONSTRAINT fk_ob_supplier FOREIGN KEY(supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
 CONSTRAINT fk_ob_salesman FOREIGN KEY(salesman_user_id) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_ob_branch_date(branch_id,entry_date),
 INDEX idx_ob_type_date(balance_type,entry_date)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS closing_balances(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL,
 account_id BIGINT UNSIGNED NULL,
 period_type ENUM('day','shift','month') NOT NULL DEFAULT 'day',
 period_date DATE NOT NULL,
 period_start DATE NOT NULL,
 shift_name VARCHAR(60) NULL,
 salesman_user_id BIGINT UNSIGNED NULL,
 opening_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 total_in DECIMAL(14,2) NOT NULL DEFAULT 0,
 total_out DECIMAL(14,2) NOT NULL DEFAULT 0,
 sales_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 collection_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 expense_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 other_in DECIMAL(14,2) NOT NULL DEFAULT 0,
 other_out DECIMAL(14,2) NOT NULL DEFAULT 0,
 submitted_to VARCHAR(160) NULL,
 handover_status ENUM('pending','submitted','accepted')
  NOT NULL DEFAULT 'pending',
 submitted_at TIMESTAMP NULL,
 accepted_by BIGINT UNSIGNED NULL,
 accepted_at TIMESTAMP NULL,
 closing_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 physical_cash DECIMAL(14,2) NULL,
 difference DECIMAL(14,2) NOT NULL DEFAULT 0,
 difference_reason VARCHAR(500) NULL,
 status ENUM('draft','locked') NOT NULL DEFAULT 'draft',
 locked_by BIGINT UNSIGNED NULL,
 locked_at TIMESTAMP NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_closing_period(branch_id,account_id,period_type,period_date,shift_name,salesman_user_id),
 CONSTRAINT fk_cb_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_cb_account FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE SET NULL,
 CONSTRAINT fk_cb_salesman FOREIGN KEY(salesman_user_id) REFERENCES users(id) ON DELETE SET NULL,
 INDEX idx_cb_branch_date(branch_id,period_date),
 INDEX idx_cb_status(status)) ENGINE=InnoDB;

-- Payroll isolation (2026-12-22).
-- HRM/payroll money is confined to the HRM category: it must never
-- plus/minus supershop dashboard, accounts, cash ledger, expenses or
-- profit. New code writes no expense/ledger rows for advances, manual
-- salary payments or payroll payments. This migration safely reverses
-- the old sync: HRM ledger rows are archived (not lost) then removed
-- from cash_ledger, generated Salary expense rows are soft-deleted,
-- and HRM records lose their supershop account link. HRM salary,
-- advance, payroll, payslip and report data are preserved.
-- Idempotent: safe to re-run.
CREATE TABLE IF NOT EXISTS hrm_payroll_ledger_archive(
 original_id BIGINT UNSIGNED PRIMARY KEY,
 account_id BIGINT UNSIGNED NULL, branch_id BIGINT UNSIGNED NULL,
 type VARCHAR(40) NOT NULL, amount DECIMAL(14,2) NOT NULL,
 ref_type VARCHAR(40) NULL, ref_id BIGINT UNSIGNED NULL,
 entry_date DATE NOT NULL, created_by BIGINT UNSIGNED NULL,
 original_created_at TIMESTAMP NULL,
 archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 reason VARCHAR(120) NOT NULL DEFAULT 'payroll-isolation',
 INDEX idx_hrm_archive_ref(ref_type,ref_id)) ENGINE=InnoDB;

INSERT IGNORE INTO hrm_payroll_ledger_archive
 (original_id,account_id,branch_id,type,amount,ref_type,ref_id,
  entry_date,created_by,original_created_at)
SELECT id,account_id,branch_id,type,amount,ref_type,ref_id,
 entry_date,created_by,created_at
FROM cash_ledger
WHERE ref_type IN ('salary_payment','employee_advance')
   OR type IN ('salary','salary_delete');

DELETE FROM cash_ledger
WHERE ref_type IN ('salary_payment','employee_advance')
   OR type IN ('salary','salary_delete');

-- Only the exact expense rows the old HRM sync generated (matched to a
-- salary payment / employee advance), never a manual Salary expense.
UPDATE expenses e SET e.status='deleted'
WHERE e.status='active' AND e.category='Salary' AND (
 EXISTS(SELECT 1 FROM salary_payments sp
   JOIN employees emp ON emp.id=sp.employee_id
   WHERE sp.branch_id=e.branch_id AND sp.amount=e.amount
     AND sp.payment_date=e.expense_date
     AND (sp.account_id=e.account_id OR sp.account_id IS NULL)
     AND (sp.created_by=e.created_by OR sp.created_by IS NULL
          OR e.created_by IS NULL)
     AND e.title=CONCAT('Salary - ',emp.name,' (',sp.month_label,')'))
 OR EXISTS(SELECT 1 FROM employee_advances a
   JOIN employees emp ON emp.id=a.employee_id
   WHERE a.branch_id=e.branch_id AND a.amount=e.amount
     AND a.advance_date=e.expense_date
     AND (a.created_by=e.created_by OR a.created_by IS NULL
          OR e.created_by IS NULL)
     AND e.title=CONCAT('Salary Advance - ',emp.name)));

UPDATE salary_payments SET account_id=NULL WHERE account_id IS NOT NULL;
UPDATE payroll_items SET account_id=NULL WHERE account_id IS NOT NULL;

-- Idempotency keys (2026-12-24): see migrations/2026-12-24-idempotency-syncfailed.sql
CREATE TABLE IF NOT EXISTS idempotency_keys(
 idem_key VARCHAR(128) NOT NULL PRIMARY KEY,
 client_uuid VARCHAR(128) NULL UNIQUE,
 operation VARCHAR(80) NOT NULL,
 user_id BIGINT UNSIGNED NULL,
 branch_id BIGINT UNSIGNED NULL,
 request_hash CHAR(64) NOT NULL,
 status ENUM('in_progress','completed') NOT NULL DEFAULT 'in_progress',
 response_json JSON NULL,
 resource_id BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 completed_at TIMESTAMP NULL,
 INDEX idx_idem_user_op(user_id,operation),
 INDEX idx_idem_branch_created(branch_id,created_at)) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS money_allocations(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 source_type VARCHAR(40) NOT NULL,
 source_id BIGINT UNSIGNED NOT NULL,
 party_type ENUM('supplier','customer') NOT NULL,
 party_id BIGINT UNSIGNED NOT NULL,
 target_type ENUM('opening','purchase','invoice') NOT NULL,
 target_id BIGINT UNSIGNED NULL,
 amount DECIMAL(12,2) NOT NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_alloc_source(source_type,source_id),
 INDEX idx_alloc_target(target_type,target_id),
 INDEX idx_alloc_party(party_type,party_id)) ENGINE=InnoDB;
-- Audit fixes 14-20 (2026-12-25): Previous Due adjustment audit,
-- payroll advance allocation reversal, multi-tab session rotation,
-- advance booking Dhaka date. Idempotent: safe to re-run.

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
-- Purchase Requisition / Order: separate request note only.
-- Never touches stock, accounts, cash ledger, supplier due or dashboard.
-- Tables existed lazily in code; this migration makes bootstrap/history
-- reliable on fresh and existing installs alike.
CREATE TABLE IF NOT EXISTS purchase_requisitions(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 requisition_no VARCHAR(30) NOT NULL UNIQUE,
 branch_id BIGINT UNSIGNED NOT NULL,
 supplier_id BIGINT UNSIGNED NULL,supplier_name VARCHAR(160) NULL,
 status ENUM('draft','pending','approved','rejected','ordered','cancelled')
  NOT NULL DEFAULT 'pending',
 required_date DATE NULL,requisition_date DATE NULL,note VARCHAR(500) NULL,
 total_estimated DECIMAL(14,2) NOT NULL DEFAULT 0,
 created_by BIGINT UNSIGNED NULL,reviewed_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_preq_branch_status(branch_id,status,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS purchase_requisition_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 requisition_id BIGINT UNSIGNED NOT NULL,
 product_id BIGINT UNSIGNED NULL,product_name VARCHAR(180) NOT NULL,
 qty DECIMAL(12,3) NOT NULL,estimated_price DECIMAL(12,2) NOT NULL DEFAULT 0,
 line_total DECIMAL(14,2) NOT NULL DEFAULT 0,note VARCHAR(255) NULL,
 INDEX idx_preqi_req(requisition_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS purchase_requisition_history(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 requisition_id BIGINT UNSIGNED NOT NULL,
 action VARCHAR(40) NOT NULL,from_status VARCHAR(20) NULL,
 to_status VARCHAR(20) NULL,note VARCHAR(500) NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_preqh_req(requisition_id,created_at)) ENGINE=InnoDB;
ALTER TABLE purchase_requisitions
 ADD COLUMN IF NOT EXISTS requisition_date DATE NULL;
UPDATE purchase_requisitions SET requisition_date=DATE(created_at)
 WHERE requisition_date IS NULL;

-- Invoice Edit List history + Purchase Draft (database-backed).
CREATE TABLE IF NOT EXISTS invoice_edit_log(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 doc_type VARCHAR(20) NOT NULL DEFAULT 'purchase',
 doc_id BIGINT UNSIGNED NULL,doc_no VARCHAR(40) NOT NULL,
 branch_id BIGINT UNSIGNED NULL,edited_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_editlog_doc(doc_type,doc_id,created_at),
 INDEX idx_editlog_branch(branch_id,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS purchase_drafts(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 branch_id BIGINT UNSIGNED NOT NULL,
 supplier_id BIGINT UNSIGNED NULL,supplier_name VARCHAR(160) NULL,
 payload JSON NOT NULL,total DECIMAL(14,2) NOT NULL DEFAULT 0,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_pdraft_branch(branch_id,updated_at)) ENGINE=InnoDB;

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
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_mts_sheet(branch_id,salesman_user_id,entry_date,shift_name),
 KEY idx_mts_date(entry_date,branch_id),
 CONSTRAINT fk_mts_branch FOREIGN KEY(branch_id) REFERENCES branches(id),
 CONSTRAINT fk_mts_salesman FOREIGN KEY(salesman_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
-- Server-side report search/filter/pagination indexes.
-- Each index serves a report-rows scope (branch + status + date)
-- or a search/join column. IF NOT EXISTS keeps re-runs safe.
ALTER TABLE invoices ADD INDEX IF NOT EXISTS idx_inv_branch_status_return(branch_id,status,return_date,id);
ALTER TABLE invoices ADD INDEX IF NOT EXISTS idx_inv_branch_account_date(branch_id,account_id,sale_date);
ALTER TABLE invoices ADD INDEX IF NOT EXISTS idx_inv_customer_name(customer_name);
ALTER TABLE purchases ADD INDEX IF NOT EXISTS idx_pur_branch_status_date(branch_id,status,purchase_date,id);
ALTER TABLE purchases ADD INDEX IF NOT EXISTS idx_pur_supplier_name(supplier_name);
ALTER TABLE invoice_items ADD INDEX IF NOT EXISTS idx_ii_product_invoice(product_id,invoice_id);
ALTER TABLE purchase_items ADD INDEX IF NOT EXISTS idx_pi_product_purchase(product_id,purchase_id);
ALTER TABLE cash_ledger ADD INDEX IF NOT EXISTS idx_ledger_branch_date_type(branch_id,entry_date,type,id);
ALTER TABLE expenses ADD INDEX IF NOT EXISTS idx_exp_branch_status_date(branch_id,status,expense_date,id);
ALTER TABLE collections ADD INDEX IF NOT EXISTS idx_col_branch_date_id(branch_id,collection_date,id);
ALTER TABLE activity_logs ADD INDEX IF NOT EXISTS idx_log_action_branch(action,branch_id,id);
ALTER TABLE stock_transfers ADD INDEX IF NOT EXISTS idx_st_from_date(from_branch_id,created_at,id);
ALTER TABLE stock_transfers ADD INDEX IF NOT EXISTS idx_st_to_date(to_branch_id,created_at,id);
ALTER TABLE customers ADD INDEX IF NOT EXISTS idx_cust_branch_status_name(branch_id,status,name);
ALTER TABLE products ADD INDEX IF NOT EXISTS idx_prod_status_group_name(status,group_name,name);
