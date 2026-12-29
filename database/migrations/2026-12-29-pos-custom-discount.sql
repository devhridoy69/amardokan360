-- POS Custom Discount permission (invoice > Custom Discount tick).
-- Existing Admin accounts with explicit saved ticks keep the custom
-- discount ability they already had; legacy Admin with no saved
-- ticks already gets preset('all') in code. Staff/Manager/salesman
-- users are NOT granted — HRIDOY ticks them manually. After this
-- one-time grant, Super Admin may untick an Admin and that Admin is
-- then blocked like everyone else.
INSERT INTO user_permissions(user_id,page,actions)
SELECT u.id,'customdiscount',JSON_ARRAY('view') FROM users u
 WHERE u.role='admin'
   AND EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id=u.id)
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
