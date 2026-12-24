-- Product Purchase redesign (2026-12-24): purchase Group field.
-- Idempotent: safe to re-run.
SET @pg=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='purchases'
 AND COLUMN_NAME='purchase_group');
SET @pg_sql=IF(@pg=0,
 'ALTER TABLE purchases ADD COLUMN purchase_group VARCHAR(80) NULL AFTER expense_category',
 'SELECT 1');
PREPARE pg_stmt FROM @pg_sql;EXECUTE pg_stmt;DEALLOCATE PREPARE pg_stmt;
