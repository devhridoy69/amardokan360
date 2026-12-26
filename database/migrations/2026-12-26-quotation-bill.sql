-- Quotation Bill (More Features): price estimate only.
-- Never touches stock, accounts, cash ledger, due or dashboard.
CREATE TABLE IF NOT EXISTS quotations(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 quotation_no VARCHAR(30) NOT NULL UNIQUE,
 branch_id BIGINT UNSIGNED NOT NULL,
 customer_id BIGINT UNSIGNED NULL,customer_name VARCHAR(160) NULL,
 phone VARCHAR(40) NULL,note VARCHAR(500) NULL,
 status ENUM('open','selected','cancelled') NOT NULL DEFAULT 'open',
 subtotal DECIMAL(14,2) NOT NULL DEFAULT 0,
 discount_total DECIMAL(14,2) NOT NULL DEFAULT 0,
 total DECIMAL(14,2) NOT NULL DEFAULT 0,
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_qt_branch_status(branch_id,status,created_at)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS quotation_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 quotation_id BIGINT UNSIGNED NOT NULL,
 product_id BIGINT UNSIGNED NULL,
 custom_barcode_id BIGINT UNSIGNED NULL,
 product_name VARCHAR(180) NOT NULL,code VARCHAR(80) NULL,
 qty DECIMAL(12,3) NOT NULL,rate DECIMAL(12,2) NOT NULL DEFAULT 0,
 discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 line_total DECIMAL(14,2) NOT NULL DEFAULT 0,
 INDEX idx_qti_qt(quotation_id)) ENGINE=InnoDB;
