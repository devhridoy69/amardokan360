-- Who processed a sales return / exchange (Sales Return Report).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS returned_by BIGINT UNSIGNED NULL AFTER return_date;
ALTER TABLE invoices ADD INDEX IF NOT EXISTS idx_inv_returned_by_date(returned_by,return_date);
-- Old rows: recover the actor from the audit log first, then cash ledger.
UPDATE invoices i SET i.returned_by=(
 SELECT l.user_id FROM activity_logs l
 WHERE l.action IN ('Sale Return','Exchange') AND l.details=i.invoice_no
 ORDER BY l.id DESC LIMIT 1)
WHERE i.returned_by IS NULL AND (i.status='returned' OR i.returned_amount>0);
UPDATE invoices i SET i.returned_by=(
 SELECT l.created_by FROM cash_ledger l
 WHERE l.ref_type='invoice' AND l.ref_id=i.id
   AND l.type IN ('sale_return','exchange_refund','exchange_payment')
 ORDER BY l.id DESC LIMIT 1)
WHERE i.returned_by IS NULL AND (i.status='returned' OR i.returned_amount>0);
