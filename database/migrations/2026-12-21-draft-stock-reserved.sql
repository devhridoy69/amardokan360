-- Draft stock reserve marker. Drafts created before the reserve feature
-- never deducted branch stock, so deleting them must not release stock
-- (that would inflate inventory). Existing rows default to 0 = no reserve
-- held; every new/updated/restored draft sets 1 when it takes a reserve.
ALTER TABLE invoices
 ADD COLUMN IF NOT EXISTS stock_reserved TINYINT(1) NOT NULL DEFAULT 0
  AFTER status;
