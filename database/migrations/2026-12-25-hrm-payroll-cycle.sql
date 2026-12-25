-- Weekly/Daily payroll labels are full dates: widen label and make the
-- unique key cycle-aware so weekly and daily payrolls starting the
-- same day/month never collide.
ALTER TABLE payrolls MODIFY month_label VARCHAR(40) NOT NULL;
ALTER TABLE payrolls DROP INDEX IF EXISTS uq_payroll_branch_month;
ALTER TABLE payrolls ADD UNIQUE KEY IF NOT EXISTS uq_payroll_branch_cycle_period
 (branch_id,cycle,month_label);
