-- POS draft hold cancel (2026-12-24): a POS (staff) user must be able to
-- cancel his own held draft from the Draft Sales tab. Cancelling only
-- releases the held stock; no money ever moved for a draft.
-- Grant Draft Sales Delete once to existing staff users/roles that can
-- already view drafts; Admin can untick it per user/role afterwards.
-- Idempotent: JSON_CONTAINS guard makes re-runs no-ops.
UPDATE user_permissions up
 JOIN users u ON u.id=up.user_id
 SET up.actions=JSON_ARRAY_APPEND(up.actions,'$','delete')
 WHERE up.page='draftlist' AND u.role='staff'
   AND JSON_CONTAINS(up.actions,'"view"')
   AND NOT JSON_CONTAINS(up.actions,'"delete"');
UPDATE roles
 SET permissions=JSON_SET(permissions,'$.draftlist',
   JSON_ARRAY_APPEND(JSON_EXTRACT(permissions,'$.draftlist'),'$','delete'))
 WHERE base_role='staff' AND permissions IS NOT NULL
   AND JSON_CONTAINS(JSON_EXTRACT(permissions,'$.draftlist'),'"view"')
   AND NOT JSON_CONTAINS(JSON_EXTRACT(permissions,'$.draftlist'),'"delete"');
