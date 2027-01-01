-- Pay Channel Reports permission: existing Sales Report viewers keep
-- working; Admin can untick anyone afterwards.
INSERT INTO user_permissions(user_id,page,actions)
SELECT DISTINCT up.user_id,'paychannelreport',JSON_ARRAY('view','print')
 FROM user_permissions up
 WHERE up.page='salesreport'
   AND JSON_CONTAINS(up.actions,JSON_QUOTE('view'))
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
INSERT INTO user_permissions(user_id,page,actions)
SELECT u.id,'paychannelreport',JSON_ARRAY('view','print')
 FROM users u WHERE u.role='admin'
   AND EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id=u.id)
ON DUPLICATE KEY UPDATE actions=VALUES(actions);
