-- Payroll isolation (2026-12-22).
-- HRM/payroll money is confined to the HRM category: it must never
-- plus/minus supershop dashboard, accounts, cash ledger, expenses or
-- profit. New code writes no expense/ledger rows for advances, manual
-- salary payments or payroll payments. This migration safely reverses
-- the old sync: HRM ledger rows are archived (not lost) then removed
-- from cash_ledger, generated Salary expense rows are soft-deleted,
-- and HRM records lose their supershop account link. HRM salary,
-- advance, payroll, payslip and report data are preserved.
-- Idempotent: safe to re-run.
CREATE TABLE IF NOT EXISTS hrm_payroll_ledger_archive(
 original_id BIGINT UNSIGNED PRIMARY KEY,
 account_id BIGINT UNSIGNED NULL, branch_id BIGINT UNSIGNED NULL,
 type VARCHAR(40) NOT NULL, amount DECIMAL(14,2) NOT NULL,
 ref_type VARCHAR(40) NULL, ref_id BIGINT UNSIGNED NULL,
 entry_date DATE NOT NULL, created_by BIGINT UNSIGNED NULL,
 original_created_at TIMESTAMP NULL,
 archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 reason VARCHAR(120) NOT NULL DEFAULT 'payroll-isolation',
 INDEX idx_hrm_archive_ref(ref_type,ref_id)) ENGINE=InnoDB;

INSERT IGNORE INTO hrm_payroll_ledger_archive
 (original_id,account_id,branch_id,type,amount,ref_type,ref_id,
  entry_date,created_by,original_created_at)
SELECT id,account_id,branch_id,type,amount,ref_type,ref_id,
 entry_date,created_by,created_at
FROM cash_ledger
WHERE ref_type IN ('salary_payment','employee_advance')
   OR type IN ('salary','salary_delete');

DELETE FROM cash_ledger
WHERE ref_type IN ('salary_payment','employee_advance')
   OR type IN ('salary','salary_delete');

-- Only the exact expense rows the old HRM sync generated (matched to a
-- salary payment / employee advance), never a manual Salary expense.
UPDATE expenses e SET e.status='deleted'
WHERE e.status='active' AND e.category='Salary' AND (
 EXISTS(SELECT 1 FROM salary_payments sp
   JOIN employees emp ON emp.id=sp.employee_id
   WHERE sp.branch_id=e.branch_id AND sp.amount=e.amount
     AND sp.payment_date=e.expense_date
     AND (sp.account_id=e.account_id OR sp.account_id IS NULL)
     AND (sp.created_by=e.created_by OR sp.created_by IS NULL
          OR e.created_by IS NULL)
     AND e.title=CONCAT('Salary - ',emp.name,' (',sp.month_label,')'))
 OR EXISTS(SELECT 1 FROM employee_advances a
   JOIN employees emp ON emp.id=a.employee_id
   WHERE a.branch_id=e.branch_id AND a.amount=e.amount
     AND a.advance_date=e.expense_date
     AND (a.created_by=e.created_by OR a.created_by IS NULL
          OR e.created_by IS NULL)
     AND e.title=CONCAT('Salary Advance - ',emp.name)));

UPDATE salary_payments SET account_id=NULL WHERE account_id IS NOT NULL;
UPDATE payroll_items SET account_id=NULL WHERE account_id IS NOT NULL;
