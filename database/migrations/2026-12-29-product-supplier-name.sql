-- Add Product supplier is product information only. Opening stock no
-- longer creates a Product Purchase/Opening Purchase invoice, supplier
-- due or payment; keep the selected supplier name on the product so it
-- survives refresh without creating any bill/invoice.
ALTER TABLE products
 ADD COLUMN IF NOT EXISTS supplier_name VARCHAR(160) NULL AFTER group_name;
