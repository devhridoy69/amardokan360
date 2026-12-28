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
