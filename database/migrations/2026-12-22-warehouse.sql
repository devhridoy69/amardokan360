-- Warehouse complete (2026-12-22): warehouse profile + per-warehouse stock,
-- transfer Draft/Pending/In Transit/Received workflow with shipping and
-- discrepancy fields, rack hierarchy + quantity put-away assignments.
-- Idempotent column/table adds; safe to re-run after a crash.
ALTER TABLE warehouses
 ADD COLUMN IF NOT EXISTS code VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS warehouse_type VARCHAR(40) NOT NULL DEFAULT 'Main Warehouse',
 ADD COLUMN IF NOT EXISTS phone VARCHAR(30) NULL,
 ADD COLUMN IF NOT EXISTS manager_name VARCHAR(120) NULL,
 ADD COLUMN IF NOT EXISTS capacity DECIMAL(14,3) NULL;
ALTER TABLE warehouses ADD UNIQUE INDEX IF NOT EXISTS uq_warehouse_code(code);

CREATE TABLE IF NOT EXISTS warehouse_stock(
 warehouse_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL,
 branch_id BIGINT UNSIGNED NOT NULL,
 qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY(warehouse_id,product_id),
 CONSTRAINT fk_ws_warehouse FOREIGN KEY(warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE,
 CONSTRAINT fk_ws_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE,
 CONSTRAINT fk_ws_branch FOREIGN KEY(branch_id) REFERENCES branches(id) ON DELETE CASCADE,
 INDEX idx_ws_branch_product(branch_id,product_id),
 INDEX idx_ws_product(product_id)) ENGINE=InnoDB;

ALTER TABLE stock_transfers
 MODIFY status ENUM('draft','pending','in_transit','received','cancelled',
  'approved','completed','rejected') NOT NULL DEFAULT 'pending';
ALTER TABLE stock_transfers
 ADD COLUMN IF NOT EXISTS from_warehouse_id BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS to_warehouse_id BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS transfer_date DATE NULL,
 ADD COLUMN IF NOT EXISTS reference_no VARCHAR(80) NULL,
 ADD COLUMN IF NOT EXISTS driver_name VARCHAR(120) NULL,
 ADD COLUMN IF NOT EXISTS vehicle_no VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS transport_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS account_id BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS discrepancy_note VARCHAR(500) NULL,
 ADD COLUMN IF NOT EXISTS dispatched_by BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMP NULL,
 ADD COLUMN IF NOT EXISTS received_by BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS received_at TIMESTAMP NULL;
ALTER TABLE stock_transfer_items
 ADD COLUMN IF NOT EXISTS barcode VARCHAR(64) NULL,
 ADD COLUMN IF NOT EXISTS batch_no VARCHAR(80) NULL,
 ADD COLUMN IF NOT EXISTS received_qty DECIMAL(12,3) NULL,
 ADD COLUMN IF NOT EXISTS damage_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS discrepancy_note VARCHAR(500) NULL;

ALTER TABLE racks
 ADD COLUMN IF NOT EXISTS zone VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS aisle VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS shelf VARCHAR(60) NULL,
 ADD COLUMN IF NOT EXISTS capacity_qty DECIMAL(12,3) NULL,
 ADD COLUMN IF NOT EXISTS location_code VARCHAR(120) NULL;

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
INSERT IGNORE INTO product_rack_assignments
 (product_id,branch_id,warehouse_id,rack_id,bin,batch_no,qty)
 SELECT pr.product_id,pr.branch_id,r.warehouse_id,pr.rack_id,
  COALESCE(pr.bin,''),'',0
 FROM product_racks pr JOIN racks r ON r.id=pr.rack_id;
