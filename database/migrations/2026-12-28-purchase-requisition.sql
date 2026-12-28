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
