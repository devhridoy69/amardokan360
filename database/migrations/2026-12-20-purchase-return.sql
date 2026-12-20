-- Purchase return (supplier return): partial/whole, stock/due/account sync.
ALTER TABLE purchases
 ADD COLUMN IF NOT EXISTS returned_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS return_date DATE NULL;
ALTER TABLE purchase_items
 ADD COLUMN IF NOT EXISTS returned_qty DECIMAL(12,3) NOT NULL DEFAULT 0;
