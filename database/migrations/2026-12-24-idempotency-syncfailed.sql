-- Idempotency + Sync Failed (2026-12-24): unique request ID per money
-- save attempt. Claim + money/stock change commit in one transaction;
-- retry/double-click/timeout replays the original response.
-- Idempotent: safe to re-run.
CREATE TABLE IF NOT EXISTS idempotency_keys(
 idem_key VARCHAR(128) NOT NULL PRIMARY KEY,
 operation VARCHAR(80) NOT NULL,
 user_id BIGINT UNSIGNED NULL,
 branch_id BIGINT UNSIGNED NULL,
 request_hash CHAR(64) NOT NULL,
 status ENUM('in_progress','completed') NOT NULL DEFAULT 'in_progress',
 response_json JSON NULL,
 resource_id BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 completed_at TIMESTAMP NULL,
 INDEX idx_idem_user_op(user_id,operation),
 INDEX idx_idem_branch_created(branch_id,created_at)) ENGINE=InnoDB;
