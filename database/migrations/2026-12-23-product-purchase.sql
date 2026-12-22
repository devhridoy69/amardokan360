-- Product Purchase form (2026-12-23): per-product Discount from Sell
-- Price (never below Buy Price, enforced in backend) + per-product Note.
-- Idempotent: safe to re-run.
SET @pp_disc=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='purchase_items'
 AND COLUMN_NAME='discount');
SET @pp_sql=IF(@pp_disc=0,
 'ALTER TABLE purchase_items ADD COLUMN discount DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER qty',
 'SELECT 1');
PREPARE pp_stmt FROM @pp_sql;EXECUTE pp_stmt;DEALLOCATE PREPARE pp_stmt;
SET @pp_note=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='purchase_items'
 AND COLUMN_NAME='note');
SET @pp_sql2=IF(@pp_note=0,
 'ALTER TABLE purchase_items ADD COLUMN note VARCHAR(255) NULL AFTER discount',
 'SELECT 1');
PREPARE pp_stmt2 FROM @pp_sql2;EXECUTE pp_stmt2;DEALLOCATE PREPARE pp_stmt2;
