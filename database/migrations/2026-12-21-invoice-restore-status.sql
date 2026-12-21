-- Invoice restore safety: remember the status an invoice had when it was
-- deleted, so restore returns it to exactly that status. A returned or
-- draft invoice must never come back as a completed sale (cash would
-- double-count). Invoices deleted before this migration keep NULL and
-- their restore is blocked with a clear message instead of guessing.
ALTER TABLE invoices
 ADD COLUMN IF NOT EXISTS deleted_from_status
  ENUM('completed','draft','returned') NULL AFTER status;
