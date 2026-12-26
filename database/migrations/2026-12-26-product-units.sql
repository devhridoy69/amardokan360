-- Pre-added product units for every branch/user (idempotent, existing units preserved)
INSERT IGNORE INTO product_units(name) VALUES
 ('KG'),('Pcs'),('Grams'),('Packet'),('Bag'),('Box'),('ML'),('L');
