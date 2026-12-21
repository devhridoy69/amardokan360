-- Custom Barcode products: label-only items, no stock/inventory effect.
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
