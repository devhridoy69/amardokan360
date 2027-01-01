-- Invoice Edit permission: Business Information editors and Admin keep access.
INSERT INTO user_permissions(user_id,page,actions)
SELECT DISTINCT up.user_id,'invoiceedit',JSON_ARRAY('view','edit','print')
 FROM user_permissions up
 WHERE up.page='businessinfo'
   AND JSON_CONTAINS(up.actions,JSON_QUOTE('edit'))
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
INSERT INTO user_permissions(user_id,page,actions)
SELECT u.id,'invoiceedit',JSON_ARRAY('view','edit','print')
 FROM users u WHERE u.role='admin'
   AND EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id=u.id)
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
