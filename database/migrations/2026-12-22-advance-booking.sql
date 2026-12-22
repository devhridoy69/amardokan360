-- Advance Booking (2026-12-22): per-item discount. Rate stays locked
-- to the product final price; discount may not go below Purchase Price
-- (enforced in backend). Idempotent: safe to re-run.
SET @bk_disc=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='advance_booking_items'
 AND COLUMN_NAME='discount');
SET @bk_sql=IF(@bk_disc=0,
 'ALTER TABLE advance_booking_items ADD COLUMN discount DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER rate',
 'SELECT 1');
PREPARE bk_stmt FROM @bk_sql;EXECUTE bk_stmt;DEALLOCATE PREPARE bk_stmt;
