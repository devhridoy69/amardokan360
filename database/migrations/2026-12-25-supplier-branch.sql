-- Supplier branch ownership (branch-leak fix, 2026-12-25).
-- branch_id NULL = global supplier (all existing rows stay global,
-- visible to every branch); a set branch_id makes the supplier
-- visible/editable only from that branch (Admin sees all).
-- New suppliers created by a branch user get their branch in code.
-- Idempotent: safe to re-run.
ALTER TABLE suppliers
 ADD COLUMN IF NOT EXISTS branch_id BIGINT UNSIGNED NULL AFTER group_name,
 ADD INDEX IF NOT EXISTS idx_suppliers_branch(branch_id);
