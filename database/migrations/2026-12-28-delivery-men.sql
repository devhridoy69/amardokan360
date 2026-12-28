-- Delivery Man master for Stock Transfer: saved once, searched/selected
-- on every transfer; the transfer keeps delivery_man_id + name snapshot
-- so history/report/print stay correct even if the man is later edited.
CREATE TABLE IF NOT EXISTS delivery_men(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(120) NOT NULL, phone VARCHAR(30) NULL,
 vehicle_no VARCHAR(60) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_delivery_men_name(name),
 INDEX idx_delivery_men_phone(phone)) ENGINE=InnoDB;
ALTER TABLE stock_transfers
 ADD COLUMN IF NOT EXISTS delivery_man_id BIGINT UNSIGNED NULL
 AFTER reference_no;
ALTER TABLE stock_transfers
 ADD INDEX IF NOT EXISTS idx_st_delivery_man(delivery_man_id);
-- Backfill master rows from old free-text driver names (once).
INSERT INTO delivery_men(name,vehicle_no)
 SELECT d.driver_name,MAX(d.vehicle_no) FROM (
  SELECT driver_name,vehicle_no FROM stock_transfers
  WHERE driver_name IS NOT NULL AND TRIM(driver_name)<>'') d
 WHERE NOT EXISTS(SELECT 1 FROM delivery_men m
  WHERE LOWER(m.name)=LOWER(d.driver_name))
 GROUP BY d.driver_name;
UPDATE stock_transfers t JOIN delivery_men m
 ON LOWER(m.name)=LOWER(t.driver_name)
 SET t.delivery_man_id=m.id
 WHERE t.delivery_man_id IS NULL
  AND t.driver_name IS NOT NULL AND TRIM(t.driver_name)<>'';
-- Vehicle master: same pattern as Delivery Man.
CREATE TABLE IF NOT EXISTS vehicles(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 vehicle_no VARCHAR(60) NOT NULL UNIQUE, vehicle_type VARCHAR(60) NULL,
 status ENUM('active','inactive') NOT NULL DEFAULT 'active',
 created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_vehicles_no(vehicle_no)) ENGINE=InnoDB;
ALTER TABLE stock_transfers
 ADD COLUMN IF NOT EXISTS vehicle_id BIGINT UNSIGNED NULL
 AFTER driver_name;
ALTER TABLE stock_transfers
 ADD INDEX IF NOT EXISTS idx_st_vehicle(vehicle_id);
INSERT IGNORE INTO vehicles(vehicle_no)
 SELECT DISTINCT TRIM(vehicle_no) FROM stock_transfers
 WHERE vehicle_no IS NOT NULL AND TRIM(vehicle_no)<>'';
INSERT IGNORE INTO vehicles(vehicle_no)
 SELECT DISTINCT TRIM(vehicle_no) FROM delivery_men
 WHERE vehicle_no IS NOT NULL AND TRIM(vehicle_no)<>'';
UPDATE stock_transfers t JOIN vehicles v
 ON LOWER(v.vehicle_no)=LOWER(TRIM(t.vehicle_no))
 SET t.vehicle_id=v.id
 WHERE t.vehicle_id IS NULL
  AND t.vehicle_no IS NOT NULL AND TRIM(t.vehicle_no)<>'';
