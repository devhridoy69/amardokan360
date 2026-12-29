'use strict';
const {q,one,tx}=require('../db');const {hashPassword,passwordError}=require('../auth');
const {revokeAllSessions}=require('../session');
const {requireAuth,adminOnly,requirePerm}=require('../middleware');
const {forbidden}=require('../helpers');
const {preset,sanitizePerms,PAGES,excessPerms,can}=require('../permissions');
const {reqStr,clean,reqId,id,notFound,bad,audit,conflict,like,paging,pageOut}=require('../helpers');
const parsePerms=v=>{try{return typeof v==='string'?JSON.parse(v):(v||{})}catch{return{}}};
// Writes exactly the permission set the caller resolved + grant-checked.
// No implicit preset fallback here: an edit that omits permissions must
// keep the existing set (caller passes it), never silently reset to the
// manager/staff preset (that was a delegated-creator escalation hole).
async function saveAccess(conn,userId,role,branchIds,permissions){
 await q(`DELETE FROM user_branches WHERE user_id=?`,[userId],conn);
 await q(`DELETE FROM user_permissions WHERE user_id=?`,[userId],conn);
 if(role!=='superadmin'){
  if(role!=='admin')for(const bid of branchIds)
   await q(`INSERT IGNORE INTO user_branches(user_id,branch_id) VALUES(?,?)`,[userId,bid],conn);
  // Admin ticks are saved exactly as Super Admin selected them.
  const perms=sanitizePerms(permissions||{},role);
  for(const [page,acts]of Object.entries(perms))
   await q(`INSERT INTO user_permissions(user_id,page,actions) VALUES(?,?,?)`,
    [userId,page,JSON.stringify(acts)],conn);}}
// Branch ids being assigned must exist and be active (clean 400, never an
// FK 500). A branch already assigned to this user is grandfathered if it
// was deactivated later, so unrelated edits are not blocked; newly
// assigning an inactive branch is blocked.
async function parseAccess(b,role,existingBranchIds=[]){
 // Admin/Super Admin access is all branches by role; branch_ids in the
 // payload (incl. an inactive branch) must never block the update.
 if(['admin','superadmin'].includes(role))return[];
 let branchIds=Array.isArray(b.branch_ids)?b.branch_ids.map(id).filter(Boolean):[];
 if(!branchIds.length&&id(b.branch_id))branchIds=[id(b.branch_id)];
 branchIds=[...new Set(branchIds)];
 if(!['admin','superadmin'].includes(role)&&!branchIds.length)throw bad('Select at least one branch for this user');
 if(branchIds.length){
  const rows=await q(`SELECT id,status FROM branches
   WHERE id IN (${branchIds.map(()=>'?').join(',')})`,branchIds);
  const byId=new Map(rows.map(r=>[Number(r.id),r.status]));
  for(const bid of branchIds){
   if(!byId.has(bid))throw bad('Selected branch was not found');
   if(byId.get(bid)!=='active'&&!existingBranchIds.includes(bid))
    throw bad('Inactive branch cannot be assigned to a user');}}
 return branchIds;}
const userSelect=`SELECT u.id,u.username,u.full_name,u.email,u.mobile,u.role,u.role_id,r.name role_name,r.slug role_slug,u.branch_id,
 u.status,u.last_login_at,u.created_at,u.can_create_users,u.created_by,b.name branch_name,
 (SELECT JSON_ARRAYAGG(ub.branch_id) FROM user_branches ub WHERE ub.user_id=u.id) branch_ids
 FROM users u LEFT JOIN branches b ON b.id=u.branch_id LEFT JOIN roles r ON r.id=u.role_id`;
const shape=u=>({...u,can_create_users:u.role==='superadmin'||!!u.can_create_users,
 branch_ids:(()=>{try{return JSON.parse(u.branch_ids||'[]');}catch{return[];}})()});
const isAdmin=req=>['admin','superadmin'].includes(req.user.role);
const isSuper=req=>req.user.role==='superadmin';
// Can Create User ID is an explicit stored flag for Admin too. Only
// Super Admin is always Yes; an Admin role or a users:create tick
// never silently bypasses an explicit No.
const hasCreateFlag=req=>isSuper(req)||!!req.user.can_create_users;
const canCreate=req=>hasCreateFlag(req);
const canViewUsers=req=>isAdmin(req)||hasCreateFlag(req)
 ||can(req.user,'users','view')||can(req.user,'users','edit');
const canEditUsers=req=>isAdmin(req)||hasCreateFlag(req)
 ||can(req.user,'users','edit');
const RANK={staff:1,manager:2,admin:3,superadmin:4};
// Permissions the grantor actually holds for subset checks. The
// user-management hierarchy (Admin / Can Create Yes) gives entry to
// manage lower users, but it is NOT a grantable extra tick: User1
// with ABCD can grant only ABCD, never User & Permission ticks they
// do not themselves hold.
function grantorPerms(req){
 const out={};
 for(const [page,acts]of Object.entries(req.user.permissions||{}))
  out[page]=[...acts];
 return out;}
// Server-side grant limit. Super Admin is unrestricted (except the
// one-Super-Admin rule enforced by callers). Admin/Lokman and every
// other creator may grant only their own permission/branch subset,
// may pass Can Create Yes only when they hold Yes, and may not create
// or promote an Admin/Super Admin.
function enforceGrant(req,role,branchIds,permissions,canCreateFlag){
 if(role==='superadmin')
  throw forbidden('Super Admin already exists — another Super Admin cannot be created');
 if(isSuper(req))return;
 if(role==='admin')
  throw forbidden('Only Super Admin can create or promote an Admin user');
 if((RANK[role]||0)>(RANK[req.user.role]||0))
  throw forbidden('You cannot create or promote a user above your own rank');
 if(canCreateFlag&&!hasCreateFlag(req))
  throw forbidden('You cannot grant user-creation permission');
 if(!isAdmin(req))for(const bid of branchIds)
  if(!req.user.branch_ids.includes(bid))
   throw forbidden('You can only assign branches you have access to');
 const excess=excessPerms(permissions,grantorPerms(req));
 if(excess.length)throw forbidden('You cannot grant permissions you do not have: '+excess.slice(0,5).join(', '));}
const permsKey=p=>JSON.stringify(Object.fromEntries(Object.entries(p||{})
 .filter(([,a])=>Array.isArray(a)&&a.length)
 .sort(([a],[b])=>a<b?-1:1).map(([k,a])=>[k,[...a].sort()])));
async function targetBranchOverlap(req,target){
 const mine=req.user.branch_ids||[];
 if(!mine.length)return false;
 if(target.branch_id&&mine.includes(Number(target.branch_id)))return true;
 const rows=await q(`SELECT branch_id FROM user_branches WHERE user_id=?`,
  [target.id]);
 return rows.some(r=>mine.includes(Number(r.branch_id)));}
async function manageGuard(req,target,action){
 if(target.role==='superadmin'&&!isSuper(req))
  throw forbidden('Only Super Admin can manage a Super Admin user');
 if(isSuper(req))return;
 if(req.user.role==='admin'){
  // Lokman/Admin manages users below Admin. Another Admin is Super
  // Admin territory; his own record is basic-edit only (the update
  // route blocks own role/permission/Can Create changes). Deleting a
  // user needs the explicit User & Permission Delete tick, so Super
  // Admin unticking it is effective for Admin too.
  if(target.role==='admin'&&Number(target.id)!==Number(req.user.id))
   throw forbidden('Only Super Admin can manage an Admin user');
  if(action==='delete'&&Number(target.id)!==Number(req.user.id)
   &&!can(req.user,'users','delete'))
   throw forbidden('Permission required: User & Permission Access — Delete');
  return;}
 const ok=action==='delete'?can(req.user,'users','delete')
  :action==='edit'?canEditUsers(req):canCreate(req);
 if(!ok)throw forbidden('Permission required: User & Permission Access — ask Admin');
 if(['admin','superadmin'].includes(target.role))
  throw forbidden('Only Super Admin can manage an Admin user');
 if(Number(target.created_by)===Number(req.user.id))return;
 // Explicit users:edit / users:delete tick manages lower users in
 // the editor's assigned branches; Can Create entry alone manages
 // only users that creator created.
 const tickScoped=action==='delete'?can(req.user,'users','delete')
  :can(req.user,'users','edit');
 if(tickScoped&&await targetBranchOverlap(req,target))return;
 throw forbidden('You can only manage users you created');}
async function storedPerms(userId,role){
 const out={};
 for(const r of await q(`SELECT page,actions FROM user_permissions WHERE user_id=?`,[userId]))
  out[r.page]=parsePerms(r.actions);
 return sanitizePerms(out,role);}
// What the target can actually do right now: a custom role grants its
// full set live; otherwise the stored user_permissions (sanitized).
async function effectivePerms(target){
 if(target.role==='superadmin')return preset('all');
 // Role is a name only; the user's manually ticked permissions rule
 // (Admin included — migration backfilled legacy Admin once).
 return storedPerms(target.id,target.role);}
async function targetBranchIds(target){
 const rows=await q(`SELECT branch_id FROM user_branches WHERE user_id=?`,[target.id]);
 const ids=new Set(rows.map(r=>Number(r.branch_id)));
 if(target.branch_id)ids.add(Number(target.branch_id));
 return[...ids];}
// Delegated creator may only act on a target whose CURRENT permissions,
// branches and can_create_users flag are within their own subset. If
// Admin later promoted the target beyond the creator, password reset
// (and password change via edit) is Admin-only in practice.
async function assertWithinCreatorScope(req,target){
 if(isAdmin(req))return;
 const[perms,branchIds]=await Promise.all(
  [effectivePerms(target),targetBranchIds(target)]);
 // Existing Can Create Yes is not a new grant during a password
 // reset, so it is not re-checked against the grantor here.
 try{enforceGrant(req,target.role,branchIds,perms,false);}
 catch{throw forbidden(
  'You can only manage users within your own permission and branch access');}}
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/admin/permissions/catalog',{preHandler:adminOnly},async()=>({modules:PAGES,
  presets:{manager:preset('manager'),staff:preset('staff'),view:preset('view'),all:preset('all')}}));
 const shapeRole=r=>({...r,is_system:!!r.is_system,
  // Role is a title only; it carries no permissions.
  permissions:{},
  user_count:Number(r.user_count||0)});
 const roleSlug=name=>'role-'+name.toLowerCase().replace(/[^a-z0-9]+/g,'-')
  .replace(/^-|-$/g,'').slice(0,40)+'-'+Date.now().toString(36);
 // Typed in Add/Edit User: "+ Create Custom Role" + own role name.
 // Any authorized user manager/creator may add a title (it grants no
 // permissions); rename/delete stays Admin/Super Admin. The role row and
 // the user are inserted in ONE transaction by the caller, so a failed
 // user save never leaves an orphan role behind.
 function customRoleRequest(b,req){
  if(b.custom_role_name===undefined||b.custom_role_name===null
   ||String(b.custom_role_name).trim()==='')return null;
  if(!canEditUsers(req))throw forbidden('Permission required: User & Permission Access — ask Admin');
  if(id(b.role_id))throw bad('Select an existing role or type a new custom role name, not both');
  const base=b.custom_role_base_role==='manager'?'manager'
   :b.custom_role_base_role==='staff'||!b.custom_role_base_role?'staff':null;
  if(!base)throw bad('Custom role base must be Staff or Manager');
  if(b.role&&b.role!==base)throw bad('Custom role base does not match the selected role');
  return{name:reqStr(b.custom_role_name,'Custom role name',80),base};}
 async function assertCustomRoleNameFree(custom){
  if(!custom)return;
  const existing=await one(`SELECT id FROM roles WHERE name=?`,[custom.name])
   .catch(()=>null);
  if(existing)throw conflict(
   'This role already exists — select it from the Role dropdown');}
 async function insertCustomRole(conn,req,custom,permissions){
  try{const r=await q(`INSERT INTO roles(slug,name,base_role,is_system,permissions,created_by)
    VALUES(?,?,?,?,?,?)`,[roleSlug(custom.name),custom.name,custom.base,0,
    JSON.stringify({}),req.user.id],conn);
   return r.insertId;}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict(
   'This role already exists — select it from the Role dropdown');throw e;}}
 function assertRolePermsView(perms){
  if(!Object.values(perms||{}).some(a=>Array.isArray(a)&&a.includes('view')))
   throw bad('Allow View permission for at least one page for the custom role');}
 async function resolveRole(b,req){
  const rid=id(b.role_id);if(!rid)return{role:b.role||'staff',roleId:null,roleRow:null};
  const row=await one(`SELECT * FROM roles WHERE id=?`,[rid]);
  if(!row)throw bad('Selected role was not found');
  if(row.is_system&&row.slug==='custom')return{role:'staff',roleId:row.id,roleRow:row};
  return{role:row.base_role,roleId:row.id,roleRow:row};}
 app.get('/roles',async req=>{
  if(!canViewUsers(req))throw forbidden('Permission required — ask Admin');
  const rows=await q(`SELECT r.*,(SELECT COUNT(*) FROM users u WHERE u.role_id=r.id) user_count
   FROM roles r ORDER BY r.is_system DESC,r.id`);
  return{roles:rows.map(shapeRole)};});
 const roleBody={type:'object',additionalProperties:true,properties:{
  name:{type:'string',minLength:1,maxLength:80},
  base_role:{type:'string',enum:['manager','staff']},
  preset:{type:'string'},permissions:{type:'object'}}};
 app.post('/roles',{schema:{body:roleBody}},async(req,reply)=>{
  if(!canEditUsers(req))throw forbidden('Permission required — ask Admin');
  const b=req.body,name=reqStr(b.name,'Role name',80);
  const base=b.base_role==='manager'?'manager':'staff';
  const perms={}; // title only, permissions ticked per user
  const slug=roleSlug(name);
  try{const r=await q(`INSERT INTO roles(slug,name,base_role,is_system,permissions,created_by)
   VALUES(?,?,?,?,?,?)`,[slug,name,base,0,JSON.stringify(perms),req.user.id]);
   await audit(req,'Role Create',name);reply.code(201);
   return{role:shapeRole(await one(`SELECT *,0 user_count FROM roles WHERE id=?`,[r.insertId]))};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('A role with this name already exists');throw e;}});
 app.put('/roles/:id',{preHandler:adminOnly,schema:{body:roleBody}},async req=>{
  const rid=reqId(req.params.id,'Role'),b=req.body;
  const row=await one(`SELECT * FROM roles WHERE id=?`,[rid]);
  if(!row)throw notFound('Role not found');
  const name=b.name!==undefined?reqStr(b.name,'Role name',80):row.name;
  try{
   // Rename title only for every role (system or custom): base role
   // and every user's manually ticked permissions stay untouched.
   await q(`UPDATE roles SET name=? WHERE id=?`,[name,rid]);}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('A role with this name already exists');throw e;}
  await audit(req,'Role Update',name);
  return{role:shapeRole(await one(
   `SELECT r.*,(SELECT COUNT(*) FROM users u WHERE u.role_id=r.id) user_count FROM roles r WHERE r.id=?`,[rid]))};});
 app.delete('/roles/:id',{preHandler:adminOnly},async req=>{
  const rid=reqId(req.params.id,'Role');
  const row=await one(`SELECT * FROM roles WHERE id=?`,[rid]);
  if(!row)throw notFound('Role not found');
  if(row.is_system)throw bad('System roles cannot be deleted — you can rename them');
  const c=await one(`SELECT COUNT(*) c FROM users WHERE role_id=?`,[rid]);
  if(c.c>0)throw bad('This role is assigned to '+c.c+' user(s). Reassign them first, then delete the role.');
  await q(`DELETE FROM roles WHERE id=?`,[rid]);
  await audit(req,'Role Delete',row.name);return{ok:true};});
 app.get('/users',async req=>{
  if(!canViewUsers(req))throw forbidden('Permission required — ask Admin');
  const p=paging(req.query);const where=[];const args=[];
  if(!isAdmin(req)){
   const tickView=can(req.user,'users','view')||can(req.user,'users','edit');
   const mine=req.user.branch_ids||[];
   if(tickView&&mine.length){
    where.push(`(u.created_by=? OR u.id=? OR (u.role NOT IN ('admin','superadmin')
     AND (u.branch_id IN (${mine.map(()=>'?').join(',')})
      OR EXISTS(SELECT 1 FROM user_branches ub2 WHERE ub2.user_id=u.id
       AND ub2.branch_id IN (${mine.map(()=>'?').join(',')})))))`);
    args.push(req.user.id,req.user.id,...mine,...mine);
   }else{where.push('(u.created_by=? OR u.id=?)');args.push(req.user.id,req.user.id);}}
  if(req.query.search){where.push('(u.username LIKE ? OR u.full_name LIKE ? OR u.mobile LIKE ?)');
   const l=like(req.query.search);args.push(l,l,l);}
  if(req.query.role){where.push('u.role=?');args.push(req.query.role);}
  if(req.query.status){where.push('u.status=?');args.push(req.query.status);}
  if(id(req.query.branch_id)){where.push('(u.branch_id=? OR EXISTS(SELECT 1 FROM user_branches ub WHERE ub.user_id=u.id AND ub.branch_id=?))');
   args.push(id(req.query.branch_id),id(req.query.branch_id));}
  const w=where.length?'WHERE '+where.join(' AND '):'';
  const total=(await one(`SELECT COUNT(*) c FROM users u ${w}`,args)).c;
  const rows=await q(`${userSelect} ${w} ORDER BY u.id LIMIT ? OFFSET ?`,[...args,p.limit,p.offset]);
  return{users:rows.map(shape),...pageOut(rows,total,p),data:undefined};});
 app.get('/users/:id',async req=>{
  const u=await one(`${userSelect} WHERE u.id=?`,[reqId(req.params.id,'User')]);
  if(!u)throw notFound('User not found');
  // Self + Admin always; a creator sees users they created (even after
  // Can Create is set No, so they can still revoke); an explicit
  // users view/edit tick sees lower users in assigned branches.
  if(!isAdmin(req)&&u.id!==req.user.id){
   const created=canViewUsers(req)&&Number(u.created_by)===Number(req.user.id);
   const tickView=(can(req.user,'users','view')||can(req.user,'users','edit'))
    &&!['admin','superadmin'].includes(u.role)
    &&await targetBranchOverlap(req,u);
   if(!created&&!tickView)
    throw forbidden('You can only view users you created');}
  const permissions={};
  for(const r of await q(`SELECT page,actions FROM user_permissions WHERE user_id=?`,[u.id]))
   permissions[r.page]=typeof r.actions==='string'?JSON.parse(r.actions):r.actions;
  let eff=sanitizePerms(permissions,u.role);
  return{user:{...shape(u),permissions:u.role==='superadmin'?preset('all'):eff}};});
 const body={type:'object',additionalProperties:true,properties:{
  username:{type:'string',minLength:3,maxLength:60},password:{type:'string',minLength:1,maxLength:128},can_create_users:{type:'boolean'},
  full_name:{type:'string',minLength:1,maxLength:120},
  email:{type:['string','null'],maxLength:160},mobile:{type:['string','null'],maxLength:30},
  role:{type:'string',enum:['superadmin','admin','manager','staff']},role_id:{type:['integer','null']},
  custom_role_name:{type:['string','null'],maxLength:80},
  custom_role_base_role:{type:'string',enum:['manager','staff']},
  branch_id:{type:['integer','null']},branch_ids:{type:'array',items:{type:'integer'}},
  status:{type:'string',enum:['active','inactive']},preset:{type:'string'},
  permissions:{type:'object'}}};
 app.post('/users',{schema:{body}},async(req,reply)=>{
  if(!canCreate(req))throw forbidden('User creation is not allowed for your account — ask Admin');
  const b=req.body;const custom=customRoleRequest(b,req);
  const resolved=custom?{role:custom.base,roleId:null,roleRow:null}
   :await resolveRole(b,req);
  const role=resolved.role;
  // Exactly one Super Admin exists: the seeded admin ID. Nobody —
  // not even Super Admin — can create another one.
  if(role==='superadmin')throw forbidden(
   'Super Admin already exists — another Super Admin cannot be created');
  await assertCustomRoleNameFree(custom);
  if(!b.password)throw bad('Password is required');
  const pwErr=passwordError(b.password,b.username);if(pwErr)throw bad(pwErr);
  const branchIds=await parseAccess(b,role);
  const rolePerms=resolved.roleRow&&!resolved.roleRow.is_system
   ?sanitizePerms(parsePerms(resolved.roleRow.permissions),role):null;
  // Manual ticks win: selecting a role never auto-grants its stored
  // permissions. Role perms are only an API fallback when the caller
  // sends no permissions at all.
  const grantPerms=b.permissions
   ?sanitizePerms(b.permissions,role)
   :(rolePerms||sanitizePerms(preset(b.preset||(role==='manager'?'manager':'staff')),role));
  enforceGrant(req,role,branchIds,grantPerms,!!b.can_create_users);
  if(custom)assertRolePermsView(grantPerms);
  const hash=await hashPassword(b.password);
  try{const created=await tx(async conn=>{
   const roleId=custom?await insertCustomRole(conn,req,custom,grantPerms)
    :resolved.roleId;
   const r=await q(`INSERT INTO users(username,password_hash,full_name,email,mobile,role,role_id,branch_id,status,can_create_users,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[reqStr(b.username,'Username',60).toLowerCase(),hash,
     reqStr(b.full_name,'Full name',120),clean(b.email,160),clean(b.mobile,30),role,roleId,
     ['admin','superadmin'].includes(role)?null:branchIds[0],b.status||'active',
     b.can_create_users?1:0,req.user.id],conn);
   await saveAccess(conn,r.insertId,role,branchIds,grantPerms);
   return{id:r.insertId,roleId};});
   if(custom)await audit(req,'Role Create',custom.name);
   await audit(req,'User Create',b.username);reply.code(201);
   return{id:created.id,role_id:created.roleId};}
  catch(e){if(e.code==='ER_DUP_ENTRY')throw conflict('Username already exists');throw e;}});
 app.put('/users/:id',{schema:{body}},async req=>{
  const uid=reqId(req.params.id,'User');const b=req.body;
  const target=await one(`SELECT * FROM users WHERE id=?`,[uid]);
  if(!target)throw notFound('User not found');
  await manageGuard(req,target,'edit');
  // Partial role update: role_id supplied -> that role wins; explicit
  // role_id null clears the custom role (base role = supplied role, or
  // the target's current one — never a forced 'staff'); role supplied
  // alone keeps the custom role when it matches the target's current
  // base role and clears it when the base role actually changes;
  // neither supplied preserves both.
  const custom=customRoleRequest(b,req);
  const resolved=custom?{role:custom.base,roleId:null,roleRow:null}
   :id(b.role_id)?await resolveRole(b,req)
   :b.role_id!==undefined?{role:b.role||target.role,roleId:null,roleRow:null}
   :b.role?{role:b.role,roleId:b.role===target.role?target.role_id:null,roleRow:null}
   :{role:target.role,roleId:target.role_id,roleRow:null};
  const role=resolved.role;
  // The existing admin ID keeps Super Admin; nobody else can be
  // promoted into it.
  if(role==='superadmin'&&target.role!=='superadmin')throw forbidden(
   'Super Admin already exists — another Super Admin cannot be created');
  await assertCustomRoleNameFree(custom);
  if(uid===req.user.id&&((['admin','superadmin'].includes(target.role)&&role!==target.role)||b.status==='inactive'))
   throw bad('You cannot demote or deactivate your own Admin account');
  if(['admin','superadmin'].includes(target.role)&&!['admin','superadmin'].includes(role)){
   const c=await one(`SELECT COUNT(*) c FROM users WHERE role IN ('admin','superadmin') AND status='active'`);
   if(c.c<=1)throw bad('Cannot demote the last active Admin');}
  const existingBranchIds=await targetBranchIds(target);
  const branchSupplied=!!b.branch_ids||b.branch_id!==undefined;
  const branchIds=branchSupplied
   ?await parseAccess(b,role,existingBranchIds):existingBranchIds;
  if(!['admin','superadmin'].includes(role)&&!branchIds.length)throw bad('Select at least one branch for this user');
  if(b.password){const pwErr=passwordError(b.password,target.username);if(pwErr)throw bad(pwErr);
   // Password change via edit is a reset: same creator-scope limit.
   await assertWithinCreatorScope(req,target);}
  // Permission set that will actually be in effect after this edit:
  //  - explicit permissions/preset: exactly that (sanitized);
  //  - neither (role-only / branch-only edit): the EXISTING stored set,
  //    unchanged — never an implicit manager/staff preset reset.
  // Whatever set results is what enforceGrant checks, so a delegated
  // creator cannot land a manager preset (explicit or implicit) or keep
  // re-assigning a promoted user beyond their own subset.
  let roleRow=resolved.roleRow;
  // Only an actual role/role_id change counts: re-sending the same base
  // role (custom role preserved above) must not rewrite access or hide
  // the custom role's full permission set from the grant check.
  const roleChanging=!!custom||role!==target.role||resolved.roleId!==target.role_id;
  if(!roleRow&&!roleChanging&&target.role_id)
   roleRow=await one(`SELECT * FROM roles WHERE id=?`,[target.role_id]).catch(()=>null);
  const rolePerms=roleRow&&!roleRow.is_system
   ?sanitizePerms(parsePerms(roleRow.permissions),role):null;
  const explicitPerms=(b.permissions||b.preset)
   ?sanitizePerms(b.permissions||preset(b.preset),role):null;
  // Explicit ticks win; otherwise the user's existing ticks are
  // preserved exactly — changing/assigning a role never replaces
  // them with the role template.
  const resultingPerms=explicitPerms
   ||await storedPerms(uid,role);
  const accessChanging=roleChanging||!!b.permissions||!!b.preset
   ||branchSupplied;
  // Hierarchy: Super Admin is top and cannot change his own role,
  // ticks or Can Create flag. Only Super Admin changes an Admin
  // user's role/ticks/Can Create flag. Admin/Lokman manages non-Admin
  // users below him; a non-Admin creator manages only users they
  // created (manageGuard). Re-sending the same ticks/flag (name or
  // password edit) is not a permission change, and preserving an
  // existing grant is not a new grant — only additions are subset-
  // checked, so revoking Can Create or removing ticks always works.
  const existingEffective=await effectivePerms(target);
  const branchChanging=branchSupplied
   &&!['admin','superadmin'].includes(role)
   &&JSON.stringify([...branchIds].sort((a,b2)=>a-b2))
    !==JSON.stringify([...existingBranchIds].sort((a,b2)=>a-b2));
  const existingCanCreate=target.role==='superadmin'?true
   :!!target.can_create_users;
  const resultingCanCreate=target.role==='superadmin'?true
   :b.can_create_users!==undefined?!!b.can_create_users
   :existingCanCreate;
  const canCreateChanging=b.can_create_users!==undefined
   &&!!b.can_create_users!==existingCanCreate;
  const permChanging=roleChanging||branchChanging||canCreateChanging
   ||(explicitPerms&&permsKey(explicitPerms)!==permsKey(existingEffective));
  if(permChanging&&uid===Number(req.user.id))
   throw forbidden(isSuper(req)
    ?'Super Admin cannot change their own permission'
    :'You cannot change your own role, permission or Can Create User ID access');
  if(permChanging&&target.role==='admin'&&!isSuper(req))
   throw forbidden('Only Super Admin can change an Admin user permission');
  const addedPerms={};
  if(explicitPerms)for(const [page,acts]of Object.entries(explicitPerms)){
   const added=acts.filter(a=>!(existingEffective[page]||[]).includes(a));
   if(added.length)addedPerms[page]=added;}
  const addedBranchIds=branchChanging
   ?branchIds.filter(bid=>!existingBranchIds.includes(bid)):[];
  const grantingYes=canCreateChanging&&resultingCanCreate;
  if(!isSuper(req)&&(roleChanging||grantingYes
   ||Object.keys(addedPerms).length||addedBranchIds.length))
   enforceGrant(req,role,addedBranchIds,addedPerms,grantingYes);
  if(custom)assertRolePermsView(resultingPerms);
  let createdRoleId=null;
  await tx(async conn=>{
   if(custom)createdRoleId=await insertCustomRole(conn,req,custom,resultingPerms);
   // Partial update: omitted email/mobile/full_name preserve the
   // current value; explicit null/empty clears email/mobile.
   await q(`UPDATE users SET full_name=?,email=?,mobile=?,role=?,role_id=?,branch_id=?,status=?,
     can_create_users=?,token_version=token_version+1 WHERE id=?`,
    [clean(b.full_name,120)||target.full_name,
     b.email!==undefined?clean(b.email,160):target.email,
     b.mobile!==undefined?clean(b.mobile,30):target.mobile,role,
     custom?createdRoleId:resolved.roleId,
     ['admin','superadmin'].includes(role)?null:branchIds[0],b.status||target.status,
     resultingCanCreate?1:0,uid],conn);
   if(b.password){await q(`UPDATE users SET password_hash=? WHERE id=?`,
    [await hashPassword(b.password),uid],conn);
    await revokeAllSessions(uid,'password',conn);}
   if(accessChanging)
    await saveAccess(conn,uid,role,branchIds,resultingPerms);});
  if(custom)await audit(req,'Role Create',custom.name);
  await audit(req,'User Update',target.username);
  return{ok:true,role_id:custom?createdRoleId:resolved.roleId};});
 app.post('/users/:id/reset-password',{config:{rateLimit:{max:20,timeWindow:'15 minutes'}},
  schema:{body:{type:'object',required:['password'],additionalProperties:false,
   properties:{password:{type:'string',minLength:1,maxLength:128}}}}},async req=>{
  const uid=reqId(req.params.id,'User');
  const target=await one(`SELECT * FROM users WHERE id=?`,[uid]);
  if(!target)throw notFound('User not found');
  await manageGuard(req,target,'edit');
  await assertWithinCreatorScope(req,target);
  const pwErr=passwordError(req.body.password,target.username);if(pwErr)throw bad(pwErr);
  const r=await q(`UPDATE users SET password_hash=?,token_version=token_version+1,
   failed_attempts=0,locked_until=NULL WHERE id=?`,
   [await hashPassword(req.body.password),uid]);
  if(!r.affectedRows)throw notFound('User not found');
  await revokeAllSessions(uid);
  await audit(req,'User Password Reset',target.username);return{ok:true};});
 app.delete('/users/:id',async req=>{
  const uid=reqId(req.params.id,'User');
  if(uid===req.user.id)throw bad('You cannot delete your own account');
  const target=await one(`SELECT id,role,created_by,branch_id FROM users WHERE id=?`,[uid]);
  if(!target)throw notFound('User not found');
  await manageGuard(req,target,'delete');
  if(['admin','superadmin'].includes(target.role)){
   const c=await one(`SELECT COUNT(*) c FROM users WHERE role IN ('admin','superadmin') AND status='active'`);
   if(c.c<=1)throw bad('Cannot delete the last active Admin');}
  const shifts=await one(`SELECT COUNT(*) c FROM cashier_shifts WHERE user_id=?`,[uid])
   .catch(()=>({c:0}));
  if(shifts.c>0)throw bad('This user has cashier shift history — set the user Inactive instead of deleting');
  await q(`DELETE FROM users WHERE id=?`,[uid]);
  await audit(req,'User Delete',String(uid));return{ok:true};});
};
