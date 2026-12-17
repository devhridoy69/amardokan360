-- AmarDokan360 seed data: 3 branches, demo users, sample products.
-- Demo passwords (change before production!):
--   admin    / admin123     (Owner Admin, all branches)
--   manager1 / manager123   (Manager, Branch 1)
--   staff1   / staff123     (Staff, Branch 2)
-- Hashes below are bcrypt ($2a$10$...) of those passwords.

USE amardokan360;

INSERT INTO branches (id, name, address, mobile) VALUES
  (1, 'Branch 1', 'Demo Market, Dhaka',   '01XXX-400001'),
  (2, 'Branch 2', 'Demo Road, Gazipur',   '01XXX-400002'),
  (3, 'Branch 3', 'Demo Bazar, Kaliakoir','01XXX-400003')
ON DUPLICATE KEY UPDATE name = VALUES(name);

-- Users are created by backend/scripts/seed-users.js (real bcrypt hashes):
--   cd backend && npm run seed:users

INSERT INTO products (id, name, barcode, group_name, buy_price, sell_price) VALUES
  (1, 'Pran Chips',        '1006', 'Snacks',  7.00,  10.00),
  (2, 'Rice 5kg',          '1001', 'Grocery', 320.00, 380.00),
  (3, 'Soybean Oil 1L',    '1002', 'Grocery', 165.00, 190.00),
  (4, 'Sugar 1kg',         '1003', 'Grocery', 115.00, 135.00),
  (5, 'Milk Powder 400g',  '1004', 'Dairy',   380.00, 450.00),
  (6, 'Tea Leaf 200g',     '1005', 'Grocery', 95.00,  120.00)
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT INTO branch_stock (branch_id, product_id, qty, discount) VALUES
  (1,1,100,2),(2,1,80,2),(3,1,60,2),
  (1,2,40,0),(2,2,35,10),(3,2,20,0),
  (1,3,50,5),(2,3,45,5),(3,3,30,0),
  (1,4,60,0),(2,4,55,0),(3,4,40,5),
  (1,5,25,20),(2,5,20,20),(3,5,15,0),
  (1,6,70,0),(2,6,65,5),(3,6,50,0)
ON DUPLICATE KEY UPDATE qty = VALUES(qty), discount = VALUES(discount);

INSERT INTO customers (id, name, mobile, address, points) VALUES
  (1, 'Walking Customer', NULL, NULL, 0),
  (2, 'Demo Customer', '01XXX-500001', 'Demo Market, Dhaka', 120),
  (3, 'Regular Customer', '01XXX-500002', 'Demo Road, Gazipur', 45)
ON DUPLICATE KEY UPDATE name = VALUES(name);
