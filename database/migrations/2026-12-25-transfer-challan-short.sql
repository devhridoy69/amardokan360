-- Transfer challan before/after stock snapshots, short record, and
-- rack-allocation restore data for cancel (2026-12-25). Idempotent.
ALTER TABLE stock_transfer_items
 ADD COLUMN IF NOT EXISTS short_qty DECIMAL(12,3) NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS source_before DECIMAL(12,3) NULL,
 ADD COLUMN IF NOT EXISTS source_after DECIMAL(12,3) NULL,
 ADD COLUMN IF NOT EXISTS dest_before DECIMAL(12,3) NULL,
 ADD COLUMN IF NOT EXISTS dest_after DECIMAL(12,3) NULL,
 ADD COLUMN IF NOT EXISTS rack_restore TEXT NULL;
