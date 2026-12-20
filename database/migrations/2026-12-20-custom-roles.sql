-- Custom roles + role display-name rename. Existing users unchanged
-- (role_id stays NULL, their saved permissions keep working).
CREATE TABLE IF NOT EXISTS roles(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 slug VARCHAR(60) NOT NULL UNIQUE, name VARCHAR(80) NOT NULL UNIQUE,
 base_role ENUM('admin','manager','staff') NOT NULL DEFAULT 'staff',
 is_system TINYINT(1) NOT NULL DEFAULT 0,
 permissions JSON NULL, created_by BIGINT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX idx_roles_system(is_system)) ENGINE=InnoDB;
INSERT IGNORE INTO roles(slug,name,base_role,is_system,permissions) VALUES
 ('admin','Admin','admin',1,NULL),('manager','Manager','manager',1,NULL),
 ('staff','Staff','staff',1,NULL),('custom','Custom','staff',1,NULL);
ALTER TABLE users ADD COLUMN IF NOT EXISTS role_id BIGINT UNSIGNED NULL AFTER role;
ALTER TABLE users ADD INDEX IF NOT EXISTS idx_users_role(role_id);
