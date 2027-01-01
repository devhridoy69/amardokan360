-- Server-side report search/filter/pagination indexes.
-- Each index serves a report-rows scope (branch + status + date)
-- or a search/join column. IF NOT EXISTS keeps re-runs safe.
ALTER TABLE invoices ADD INDEX IF NOT EXISTS idx_inv_branch_status_return(branch_id,status,return_date,id);
ALTER TABLE invoices ADD INDEX IF NOT EXISTS idx_inv_branch_account_date(branch_id,account_id,sale_date);
ALTER TABLE invoices ADD INDEX IF NOT EXISTS idx_inv_customer_name(customer_name);
ALTER TABLE purchases ADD INDEX IF NOT EXISTS idx_pur_branch_status_date(branch_id,status,purchase_date,id);
ALTER TABLE purchases ADD INDEX IF NOT EXISTS idx_pur_supplier_name(supplier_name);
ALTER TABLE invoice_items ADD INDEX IF NOT EXISTS idx_ii_product_invoice(product_id,invoice_id);
ALTER TABLE purchase_items ADD INDEX IF NOT EXISTS idx_pi_product_purchase(product_id,purchase_id);
ALTER TABLE cash_ledger ADD INDEX IF NOT EXISTS idx_ledger_branch_date_type(branch_id,entry_date,type,id);
ALTER TABLE expenses ADD INDEX IF NOT EXISTS idx_exp_branch_status_date(branch_id,status,expense_date,id);
ALTER TABLE collections ADD INDEX IF NOT EXISTS idx_col_branch_date_id(branch_id,collection_date,id);
ALTER TABLE activity_logs ADD INDEX IF NOT EXISTS idx_log_action_branch(action,branch_id,id);
ALTER TABLE stock_transfers ADD INDEX IF NOT EXISTS idx_st_from_date(from_branch_id,created_at,id);
ALTER TABLE stock_transfers ADD INDEX IF NOT EXISTS idx_st_to_date(to_branch_id,created_at,id);
ALTER TABLE customers ADD INDEX IF NOT EXISTS idx_cust_branch_status_name(branch_id,status,name);
ALTER TABLE products ADD INDEX IF NOT EXISTS idx_prod_status_group_name(status,group_name,name);
