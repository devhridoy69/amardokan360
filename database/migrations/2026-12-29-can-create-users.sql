-- Can Create User ID becomes an explicit stored flag for Admin too.
-- Existing Admin/Super Admin accounts keep the user-creation power
-- they already had by role; after this one-time migration, Super
-- Admin can set an Admin user (e.g. lokman) to Yes or No and the
-- stored value persists. Super Admin remains always Yes in code.
UPDATE users SET can_create_users=1
 WHERE role IN ('admin','superadmin');
