-- Staff must not update stock (2026-12-24): remove Stock Update and
-- Multi Shop Stock Update (same stock endpoint) from existing staff
-- users and staff-based roles. Admin can re-grant manually afterwards;
-- this migration runs once (schema_migrations), so a re-grant sticks.
-- Idempotent: deleting absent rows / JSON_REMOVE of absent keys is a no-op.
DELETE up FROM user_permissions up
 JOIN users u ON u.id=up.user_id
 WHERE u.role='staff'
   AND up.page IN ('stockupdate','multishopstock');
UPDATE roles
 SET permissions=JSON_REMOVE(permissions,'$.stockupdate','$.multishopstock')
 WHERE base_role='staff' AND permissions IS NOT NULL;
