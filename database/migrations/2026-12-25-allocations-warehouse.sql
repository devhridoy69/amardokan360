-- Exact allocation reversal + separate warehouse balance (2026-12-25).
-- Idempotent: safe to re-run.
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
ALTER TABLE supplier_payments
 ADD COLUMN IF NOT EXISTS expense_category VARCHAR(80) NULL,
 ADD COLUMN IF NOT EXISTS supplier_group VARCHAR(80) NULL;
ALTER TABLE purchases
 ADD COLUMN IF NOT EXISTS warehouse_id BIGINT UNSIGNED NULL,
 ADD INDEX IF NOT EXISTS idx_pur_warehouse(warehouse_id);
ALTER TABLE product_damage
 ADD COLUMN IF NOT EXISTS warehouse_id BIGINT UNSIGNED NULL;
-- Warehouse stock becomes a SEPARATE balance. Historically it was an
-- allocation subset of branch_stock (put-away allocated branch stock
-- into a warehouse without reducing the branch), so convert once:
-- cap each warehouse row at the branch balance, then move that qty
-- out of branch_stock. Total stock is unchanged by the conversion.
-- Guarded by a settings marker so a re-run never moves stock twice.
INSERT IGNORE INTO settings(k,v) VALUES('warehouse_separate_v1','"pending"');
UPDATE warehouse_stock ws
 JOIN branch_stock bs ON bs.branch_id=ws.branch_id
  AND bs.product_id=ws.product_id
 SET ws.qty=LEAST(ws.qty,GREATEST(bs.qty,0))
 WHERE EXISTS(SELECT 1 FROM settings
  WHERE k='warehouse_separate_v1' AND v='"pending"');
UPDATE branch_stock bs
 JOIN (SELECT branch_id,product_id,SUM(qty) q FROM warehouse_stock
  GROUP BY branch_id,product_id) w
  ON w.branch_id=bs.branch_id AND w.product_id=bs.product_id
 SET bs.qty=GREATEST(bs.qty-w.q,0)
 WHERE EXISTS(SELECT 1 FROM settings
  WHERE k='warehouse_separate_v1' AND v='"pending"');
UPDATE settings SET v='"done"' WHERE k='warehouse_separate_v1' AND v='"pending"';
