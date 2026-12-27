-- Durable offline sync (2026-12-27): client_uuid is the stable unique
-- ID generated on the POS device before an offline sale/purchase/
-- return/exchange/due-pay is queued in IndexedDB. The same client_uuid
-- is reused on every auto-sync retry, so a timeout-after-commit or a
-- duplicate retry replays the original result instead of duplicating
-- money/stock. Idempotent: safe to re-run.
ALTER TABLE idempotency_keys
 ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(128) NULL AFTER idem_key;
UPDATE idempotency_keys SET client_uuid=idem_key WHERE client_uuid IS NULL;
ALTER TABLE idempotency_keys
 ADD UNIQUE INDEX IF NOT EXISTS uq_idem_client_uuid(client_uuid);
