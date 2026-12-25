-- Barcode history branch scope + reprint label data; custom barcode
-- POS sale lines (2026-12-25). Idempotent column adds.
ALTER TABLE barcode_history
 ADD COLUMN IF NOT EXISTS branch_id BIGINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS price DECIMAL(12,2) NULL,
 ADD COLUMN IF NOT EXISTS discount DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS original_price DECIMAL(12,2) NULL,
 ADD INDEX IF NOT EXISTS idx_bh_branch_date(branch_id,created_at);
ALTER TABLE invoice_items
 ADD COLUMN IF NOT EXISTS custom_barcode_id BIGINT UNSIGNED NULL;
ALTER TABLE invoice_items MODIFY product_id BIGINT UNSIGNED NULL;
