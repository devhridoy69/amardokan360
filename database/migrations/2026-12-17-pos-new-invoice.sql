-- POS New Invoice page: customer picker, draft sales, account/method,
-- note, due collection date, sale date, points used, previous due.
-- For existing databases only; fresh installs get this from schema.sql.
-- Run: mysql -u root -p amardokan360 < database/migrations/2026-12-17-pos-new-invoice.sql

USE amardokan360;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS points_used INT NOT NULL DEFAULT 0 AFTER points_earned,
  ADD COLUMN IF NOT EXISTS previous_due DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER points_used,
  ADD COLUMN IF NOT EXISTS account VARCHAR(60) NOT NULL DEFAULT 'cash' AFTER previous_due,
  ADD COLUMN IF NOT EXISTS payment_method VARCHAR(60) NOT NULL DEFAULT 'COD' AFTER account,
  ADD COLUMN IF NOT EXISTS customer_note VARCHAR(500) NULL AFTER payment_method,
  ADD COLUMN IF NOT EXISTS due_collection_date DATE NULL AFTER customer_note,
  ADD COLUMN IF NOT EXISTS sale_date DATE NULL AFTER due_collection_date;

ALTER TABLE invoices
  MODIFY status ENUM('completed','draft','returned','deleted')
    NOT NULL DEFAULT 'completed';

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS description VARCHAR(255) NULL AFTER product_name;

ALTER TABLE customers
  ADD INDEX IF NOT EXISTS idx_customers_name (name);
