-- AmarDokan360 seed (MariaDB). Demo data — change/remove before production.
-- Users: cd backend && npm run seed:users
USE amardokan360;
INSERT INTO branches(id,name,address,mobile) VALUES
 (1,'Branch 1','Demo Market, Dhaka','01XXX-400001'),
 (2,'Branch 2','Demo Road, Gazipur','01XXX-400002'),
 (3,'Branch 3','Demo Bazar, Kaliakoir','01XXX-400003')
ON DUPLICATE KEY UPDATE name=VALUES(name);
INSERT INTO accounts(id,name,type,opening_balance) VALUES
 (1,'Cash','cash',0),(2,'Bank','bank',0)
ON DUPLICATE KEY UPDATE name=VALUES(name);
INSERT INTO settings(k,v) VALUES
 ('default_account_id','1'),
 ('loyalty','{"enabled":true,"money_amount":100,"points":1,"validity_days":365,"expiry_date":null}'),
 ('business','{"name":"AmarDokan360"}')
ON DUPLICATE KEY UPDATE v=VALUES(v);
INSERT INTO product_groups(name) VALUES('General'),('Grocery'),('Snacks')
ON DUPLICATE KEY UPDATE name=VALUES(name);
INSERT INTO product_units(name) VALUES('KG'),('Pcs'),('Grams'),('Packet'),('Bag'),('Box'),('ML'),('L')
ON DUPLICATE KEY UPDATE name=VALUES(name);
INSERT INTO products(id,name,barcode,group_name,buy_price,sell_price,alert_qty) VALUES
 (1,'Pran Chips','1006','Snacks',7.00,10.00,10),
 (2,'Rice 5kg','1001','Grocery',320.00,380.00,5),
 (3,'Soybean Oil 1L','1002','Grocery',165.00,190.00,5),
 (4,'Sugar 1kg','1003','Grocery',115.00,135.00,5),
 (5,'Milk Powder 400g','1004','Grocery',380.00,450.00,5),
 (6,'Tea Leaf 200g','1005','Grocery',95.00,120.00,5)
ON DUPLICATE KEY UPDATE name=VALUES(name);
INSERT INTO branch_stock(branch_id,product_id,qty,discount) VALUES
 (1,1,100,2),(2,1,80,2),(3,1,60,2),(1,2,40,0),(2,2,35,10),(3,2,20,0),
 (1,3,50,5),(2,3,45,5),(3,3,30,0),(1,4,60,0),(2,4,55,0),(3,4,40,5),
 (1,5,25,20),(2,5,20,20),(3,5,15,0),(1,6,70,0),(2,6,65,5),(3,6,50,0)
ON DUPLICATE KEY UPDATE qty=VALUES(qty),discount=VALUES(discount);
INSERT INTO customers(id,name,mobile,address,points,opening_due) VALUES
 (1,'Walking Customer',NULL,NULL,0,0),
 (2,'Demo Customer','01XXX-500001','Demo Market, Dhaka',120,0),
 (3,'Regular Customer','01XXX-500002','Demo Road, Gazipur',45,0)
ON DUPLICATE KEY UPDATE name=VALUES(name);
