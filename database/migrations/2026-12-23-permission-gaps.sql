-- Permission gaps (2026-12-23): Warehouse/Rack Print and Salary Delete
-- become real checkboxes. Existing Warehouse/Rack viewers could already
-- print through View, so grant them Print once to preserve behaviour;
-- Admin can untick it per user/role afterwards. Salary Delete is NOT
-- auto-granted (new destructive right, Admin ticks it deliberately).
-- Idempotent: JSON_CONTAINS guard makes re-runs no-ops.
UPDATE user_permissions
 SET actions=JSON_ARRAY_APPEND(actions,'$','print')
 WHERE page IN ('warehouses','rackmanagement')
   AND JSON_CONTAINS(actions,'"view"')
   AND NOT JSON_CONTAINS(actions,'"print"');
UPDATE roles
 SET permissions=JSON_SET(permissions,'$.warehouses',
   JSON_ARRAY_APPEND(JSON_EXTRACT(permissions,'$.warehouses'),'$','print'))
 WHERE permissions IS NOT NULL
   AND JSON_CONTAINS(JSON_EXTRACT(permissions,'$.warehouses'),'"view"')
   AND NOT JSON_CONTAINS(JSON_EXTRACT(permissions,'$.warehouses'),'"print"');
UPDATE roles
 SET permissions=JSON_SET(permissions,'$.rackmanagement',
   JSON_ARRAY_APPEND(JSON_EXTRACT(permissions,'$.rackmanagement'),'$','print'))
 WHERE permissions IS NOT NULL
   AND JSON_CONTAINS(JSON_EXTRACT(permissions,'$.rackmanagement'),'"view"')
   AND NOT JSON_CONTAINS(JSON_EXTRACT(permissions,'$.rackmanagement'),'"print"');
