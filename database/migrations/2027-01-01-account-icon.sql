-- Payment channel icon (data URL, resized client-side). Nullable, safe.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS icon MEDIUMTEXT NULL AFTER opening_balance;
