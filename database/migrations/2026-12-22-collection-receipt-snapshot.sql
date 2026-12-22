-- Due collection receipt snapshot: previous/remaining due at payment time.
ALTER TABLE collections
  ADD COLUMN previous_due DECIMAL(12,2) NULL,
  ADD COLUMN remaining_due DECIMAL(12,2) NULL;
