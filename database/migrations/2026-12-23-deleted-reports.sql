-- Deleted Reports: every financial delete (invoice/due invoice, purchase,
-- expense, due collection, supplier payment, transfer) records who deleted
-- it, when, the record detail and the mandatory Cause of Delete.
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
