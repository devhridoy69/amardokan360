-- AmarDokan360 production schema (MariaDB 10.6+ / MySQL 8)
-- Run:  mysql -u root -p < database/schema.sql
-- Then: mysql -u root -p amardokan360 < database/seed.sql

CREATE DATABASE IF NOT EXISTS amardokan360
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE amardokan360;

CREATE TABLE IF NOT EXISTS branches (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(120) NOT NULL,
  address     VARCHAR(255) NULL,
  mobile      VARCHAR(30)  NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(60)  NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  full_name     VARCHAR(120) NOT NULL,
  role          ENUM('admin','manager','staff') NOT NULL DEFAULT 'staff',
  -- NULL branch = all branches (admin only). Manager/staff must have a branch.
  branch_id     BIGINT UNSIGNED NULL,
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_branch FOREIGN KEY (branch_id) REFERENCES branches(id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  INDEX idx_users_branch (branch_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(180) NOT NULL,
  barcode     VARCHAR(64)  NOT NULL UNIQUE,
  group_name  VARCHAR(80)  NOT NULL DEFAULT 'General',
  buy_price   DECIMAL(12,2) NOT NULL DEFAULT 0,
  sell_price  DECIMAL(12,2) NOT NULL DEFAULT 0,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_products_name (name)
) ENGINE=InnoDB;

-- Per-branch stock + discount for each product.
CREATE TABLE IF NOT EXISTS branch_stock (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  branch_id  BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  qty        INT NOT NULL DEFAULT 0,
  discount   DECIMAL(12,2) NOT NULL DEFAULT 0,  -- per-unit discount in this branch
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_branch_product (branch_id, product_id),
  CONSTRAINT fk_bs_branch  FOREIGN KEY (branch_id)  REFERENCES branches(id) ON DELETE CASCADE,
  CONSTRAINT fk_bs_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  INDEX idx_bs_product (product_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS customers (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name       VARCHAR(120) NOT NULL,
  mobile     VARCHAR(30) NULL,
  address    VARCHAR(255) NULL,
  points     INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_customers_mobile (mobile),
  INDEX idx_customers_name (name)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS invoices (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  invoice_no     VARCHAR(30) NOT NULL UNIQUE,       -- e.g. INV-1001
  branch_id      BIGINT UNSIGNED NOT NULL,
  customer_id    BIGINT UNSIGNED NULL,
  customer_name  VARCHAR(120) NOT NULL DEFAULT 'Walking Customer',
  customer_mobile VARCHAR(30) NULL,
  customer_address VARCHAR(255) NULL,
  created_by     BIGINT UNSIGNED NULL,
  subtotal       DECIMAL(12,2) NOT NULL DEFAULT 0,
  discount       DECIMAL(12,2) NOT NULL DEFAULT 0,  -- bill-level discount
  vat            DECIMAL(12,2) NOT NULL DEFAULT 0,
  transport      DECIMAL(12,2) NOT NULL DEFAULT 0,
  total_bill     DECIMAL(12,2) NOT NULL DEFAULT 0,
  payment        DECIMAL(12,2) NOT NULL DEFAULT 0,
  due            DECIMAL(12,2) NOT NULL DEFAULT 0,
  receive        DECIMAL(12,2) NOT NULL DEFAULT 0,
  change_amount  DECIMAL(12,2) NOT NULL DEFAULT 0,
  points_earned  INT NOT NULL DEFAULT 0,
  points_used    INT NOT NULL DEFAULT 0,   -- 1 point = ৳1 off the bill
  previous_due   DECIMAL(12,2) NOT NULL DEFAULT 0, -- customer due before this invoice
  account        VARCHAR(60) NOT NULL DEFAULT 'cash',
  payment_method VARCHAR(60) NOT NULL DEFAULT 'COD',
  customer_note  VARCHAR(500) NULL,
  due_collection_date DATE NULL,
  sale_date      DATE NULL,               -- business date (created_at = exact time)
  status         ENUM('completed','draft','returned','deleted') NOT NULL DEFAULT 'completed',
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_inv_branch   FOREIGN KEY (branch_id)   REFERENCES branches(id),
  CONSTRAINT fk_inv_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  CONSTRAINT fk_inv_user     FOREIGN KEY (created_by)  REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_inv_branch_date (branch_id, created_at),
  INDEX idx_inv_date (created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS invoice_items (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  invoice_id   BIGINT UNSIGNED NOT NULL,
  product_id   BIGINT UNSIGNED NOT NULL,
  product_name VARCHAR(180) NOT NULL,
  description  VARCHAR(255) NULL,
  rate         DECIMAL(12,2) NOT NULL,  -- sell price / MRP
  discount     DECIMAL(12,2) NOT NULL DEFAULT 0, -- per-unit discount applied
  price        DECIMAL(12,2) NOT NULL,  -- rate - discount
  qty          INT NOT NULL,
  line_total   DECIMAL(12,2) NOT NULL,
  CONSTRAINT fk_ii_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
  CONSTRAINT fk_ii_product FOREIGN KEY (product_id) REFERENCES products(id),
  INDEX idx_ii_invoice (invoice_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS purchases (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  branch_id    BIGINT UNSIGNED NOT NULL,
  supplier_name VARCHAR(120) NULL,
  total_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  payment      DECIMAL(12,2) NOT NULL DEFAULT 0,
  due          DECIMAL(12,2) NOT NULL DEFAULT 0,
  created_by   BIGINT UNSIGNED NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pur_branch FOREIGN KEY (branch_id) REFERENCES branches(id),
  CONSTRAINT fk_pur_user   FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pur_branch_date (branch_id, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS expenses (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  branch_id   BIGINT UNSIGNED NOT NULL,
  title       VARCHAR(160) NOT NULL,
  amount      DECIMAL(12,2) NOT NULL DEFAULT 0,
  created_by  BIGINT UNSIGNED NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_exp_branch FOREIGN KEY (branch_id) REFERENCES branches(id),
  CONSTRAINT fk_exp_user   FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_exp_branch_date (branch_id, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS activity_logs (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    BIGINT UNSIGNED NULL,
  branch_id  BIGINT UNSIGNED NULL,
  action     VARCHAR(120) NOT NULL,
  details    VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_log_user   FOREIGN KEY (user_id)   REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_log_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL,
  INDEX idx_log_date (created_at)
) ENGINE=InnoDB;
