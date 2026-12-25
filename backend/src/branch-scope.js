'use strict';
// Pure branch-scope helpers (no DB/config imports, unit-testable).
// middleware.js re-exports these; routes import them from there.
function err(status,code,message){const e=new Error(message);
 e.status=status;e.code=code;return e;}
// Explicit branch must be one of the user's assigned branches
// (Admin: any). Mirrors middleware.resolveBranch required mode.
function resolveAssigned(request,requested){
 const req=Number(requested);
 if(!Number.isInteger(req)||req<=0)
  throw err(400,'VALIDATION','Invalid branch_id');
 if(!['admin','superadmin'].includes(request.user.role)
  &&!request.user.branch_ids.includes(req))
  throw err(403,'FORBIDDEN','You can only access your assigned branch');
 request.branchId=req;return req;}
// Master-entity scope (customer/supplier/account): a record belongs to
// one branch (branch_id set) or is a global master (branch_id NULL,
// shared by design). A branch user sees own-branch + global records,
// NEVER another branch's record. Admin with a branch filter sees that
// branch + global; admin without a filter sees all.
function entityScope(request,column='branch_id'){
 const u=request.user;
 if(request.branchId)
  return{sql:`(${column}=? OR ${column} IS NULL)`,params:[request.branchId]};
 if(['admin','superadmin'].includes(u.role))return{sql:'1=1',params:[]};
 if(!u.branch_ids.length)return{sql:`${column} IS NULL`,params:[]};
 const ph=u.branch_ids.map(()=>'?').join(',');
 return{sql:`(${column} IN (${ph}) OR ${column} IS NULL)`,
  params:[...u.branch_ids]};}
// Single-record gate matching entityScope: another branch's record is
// forbidden to view/edit/delete; global records stay accessible.
function assertEntityBranch(request,branchId,label='Record'){
 if(branchId==null||['admin','superadmin'].includes(request.user.role))return;
 if(!request.user.branch_ids.includes(Number(branchId)))
  throw err(403,'FORBIDDEN',`${label} belongs to another branch — you can only access your assigned branch`);}
// Branch for a NEW master record: explicit branch must be assigned;
// omitted = the user's only branch (a branch user's new customer/
// supplier/account is never silently global, so it cannot leak to or
// be edited from other branches). Admin omitted = global master.
// A multi-branch user must say which branch (frontend sends the
// operating branch).
function newEntityBranch(request,requested,label='Record'){
 if(requested!=null&&requested!=='')
  return resolveAssigned(request,requested);
 if(['admin','superadmin'].includes(request.user.role))return null;
 if(request.user.branch_ids.length===1)return request.user.branch_ids[0];
 throw err(400,'VALIDATION',
  `branch_id is required — select a branch for this ${label.toLowerCase()}`);}
// Changing a record's branch assignment (including making it global
// or claiming a global record for one branch) is Admin only.
function entityBranchUpdate(request,currentBranchId,requested,label='Record'){
 if(requested===undefined)return currentBranchId??null;
 const next=requested===null?null:resolveAssigned(request,requested);
 if(Number(next||0)===Number(currentBranchId||0))return next;
 if(!['admin','superadmin'].includes(request.user.role))
  throw err(403,'FORBIDDEN',`Only Admin can change the branch of this ${label.toLowerCase()}`);
 return next;}
// Edit/delete gate: another branch's record is forbidden, and a
// GLOBAL record (branch_id NULL) is view/use-only for branch users —
// only Admin may edit or delete it, so one branch can never rewrite
// or remove a master every other branch relies on.
function assertEntityEditable(request,branchId,label='Record'){
 if(['admin','superadmin'].includes(request.user.role))return;
 if(branchId==null)
  throw err(403,'FORBIDDEN',
   `This ${label.toLowerCase()} is a global record — only Admin can edit or delete it`);
 if(!request.user.branch_ids.includes(Number(branchId)))
  throw err(403,'FORBIDDEN',`${label} belongs to another branch — you can only access your assigned branch`);}
module.exports={entityScope,assertEntityBranch,assertEntityEditable,
 newEntityBranch,entityBranchUpdate,resolveAssigned};
