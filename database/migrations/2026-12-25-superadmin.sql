-- Super Admin: admin id is Super Admin, above Admin.
ALTER TABLE users MODIFY role ENUM('superadmin','admin','manager','staff') NOT NULL DEFAULT 'staff';
ALTER TABLE roles MODIFY base_role ENUM('superadmin','admin','manager','staff') NOT NULL DEFAULT 'staff';
INSERT IGNORE INTO roles(slug,name,base_role,is_system,permissions)
 VALUES('superadmin','Super Admin','superadmin',1,NULL);
UPDATE users SET role='superadmin' WHERE username='admin';
UPDATE users u JOIN roles r ON r.slug='superadmin' SET u.role_id=r.id
 WHERE u.username='admin' AND u.role='superadmin';
