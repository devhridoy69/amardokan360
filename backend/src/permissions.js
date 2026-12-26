'use strict';
// Granular page permissions — same pages/actions as the demo Admin Panel.
// v=view c=create e=edit d=delete p=print
const PAGES={
 dashboard:{home:'vp',selfdashboard:'v',branchdashboard:'v'},
 accounts:{cashiershift:'vcep',expense:'vcedp',newaccount:'vced',transfer:'vcedp',statement:'vp',newstatement:'vp',incomereport:'vp',expensereport:'vp',expensecatreport:'vp',openingclosing:'vp',openingbalance:'vcedp',closingbalance:'vcedp',deletedreports:'vp'},
 invoice:{advancebooking:'vcep',preorderpayment:'vp',bookingcash:'vp',newinvoice:'vce',invoicelist:'vcedp',exchangereturn:'vcegtp',recyclebin:'vdp',returnlist:'vedp',invoiceeditlist:'vp',salesreport:'vp',monthlysales:'vp',productreport:'vp',productwisesale:'vp',salesreportnew:'vp',salesstatement:'vp',salesprofit:'vp',dailyclosing:'vp',groupwisesales:'vp',salesreturnreport:'vp',draftlist:'ved'},
 crm:{newcustomer:'vcedp',customerdue:'vcedp',openingdue:'ve',todaysdue:'vcep',supplier:'vcedp',supplierpayment:'vcedp',supplierrefund:'vcedp',newgroup:'vced',customerlist:'vcep',supplierwisesales:'vp'},
 product:{newproduct:'vcedp',productlist:'vedp',barcode:'vcp',manualbarcode:'vcp',stock:'vp',multishopstock:'vcep',stockupdate:'vce',multishopdiscount:'vcep',productgroup:'vced',productunit:'vced',productdamage:'vced',barcodecustom:'vcedp',chalanbarcode:'vcp',stockwarning:'vp',costprice:'v'},
 purchase:{purchase:'vce',purchaseinvoicelist:'vcedp',supplierstatement:'vp',purchaserequisition:'vcedp',purchasereturnlist:'vcedp'},
 settings:{adminpanel:'vced',businessinfo:'ve',serverinfo:'v',backup:'vce',branches:'vced',branchsales:'vp',users:'vced',incomehead:'vced',expensehead:'vced',expensesubhead:'vced',syncfailed:'vced',menulayout:'ve'},
 warehouse:{warehouses:'vcedp',warehousestock:'vp',stocktransfer:'vcepx',rackmanagement:'vcedp'},
 hrm:{employees:'vced',attendance:'vced',salary:'vcedp'},
 morefeatures:{stockcheck:'v',quotationbill:'vcedp'},
 logs:{activitylogs:'vp'}};
const CODE={v:'view',c:'create',e:'edit',d:'delete',p:'print',x:'crossbranch',g:'exchange',t:'return'};
const ACTIONS=['view','create','edit','delete','print','crossbranch','exchange','return'];
const ALL={};for(const m of Object.values(PAGES))for(const [page,codes]of Object.entries(m))
 ALL[page]=codes.split('').map(c=>CODE[c]);
const clone=o=>JSON.parse(JSON.stringify(o));
function preset(name){
 if(name==='all')return clone(ALL);
 if(name==='clear')return{};
 if(name==='view'){const o={};for(const p of Object.keys(ALL))o[p]=['view'];return o;}
 if(name==='manager'){const m=clone(ALL);
  for(const p of Object.keys(m))m[p]=m[p].filter(a=>a!=='delete');
  for(const p of['adminpanel','serverinfo','backup','menulayout','users','incomehead','expensehead','expensesubhead'])delete m[p];
  m.businessinfo=['view'];m.branches=['view'];return m;}
 return{home:['view'],selfdashboard:['view'],purchaserequisition:['view','create'],newinvoice:['view','create'],
  invoicelist:['view','print'],newcustomer:['view','create'],customerdue:['view','create','print'],customerlist:['view','create','print'],
  newproduct:['view'],productlist:['view'],stock:['view'],barcode:['view','create','print'],barcodecustom:['view','create','edit','print'],
  stockcheck:['view'],quotationbill:['view','create','print'],
  cashiershift:['view','create'],openingbalance:['view','create','edit','print'],
  closingbalance:['view','create','edit','print'],advancebooking:['view','create'],preorderpayment:['view','print'],draftlist:['view','edit','delete'],syncfailed:['view','edit']};}
// Validate/sanitize a permission map from Admin input. Unknown pages/actions
// dropped; adminpanel can never be granted to a non-admin.
function sanitizePerms(input,role){
 const out={};if(!input||typeof input!=='object')return out;
 for(const [page,acts]of Object.entries(input)){
  // hasOwn: 'constructor'/'__proto__'/'toString' pages must be dropped,
  // not resolved through the prototype chain (ALL[page].includes crash).
  if(!Object.hasOwn(ALL,page)||!Array.isArray(acts))continue;
  if((page==='adminpanel'||page==='serverinfo')&&!['admin','superadmin'].includes(role))continue;
  const ok=[...new Set(acts.filter(a=>ALL[page].includes(a)))];
  if(ok.length||page==='productlist')out[page]=ok;}
 return out;}
const hasTick=(user,page,action)=>Object.hasOwn(ALL,page)
 &&Array.isArray(user.permissions?.[page])
 &&user.permissions[page].includes(action);
const can=(user,page,action)=>['admin','superadmin'].includes(user.role)
 ||hasTick(user,page,action)
 // Legacy users ticked New Product before Product List split out:
 // inherit its view/edit/delete/print until Product List is ticked
 // explicitly (an explicit productlist entry, even empty-ish, wins).
 ||(page==='productlist'&&!(user.permissions&&Object.hasOwn(user.permissions,'productlist'))
  &&hasTick(user,'newproduct',action))
 // Legacy users ticked only Dashboard(home) before Self/Branch ticks
 // existed: staff keep their own-sales dashboard, managers the branch
 // one. Once either new tick is set explicitly, it alone decides.
 ||(action==='view'&&(page==='selfdashboard'||page==='branchdashboard')
  &&!hasTick(user,'selfdashboard','view')
  &&!hasTick(user,'branchdashboard','view')
  &&hasTick(user,'home','view')
  &&(page==='selfdashboard'?user.role!=='manager':user.role==='manager'))
 // Legacy merged Opening & Closing permission keeps view/print on both
 // split modules; create/edit/delete need the new granular grants.
 ||((page==='openingbalance'||page==='closingbalance')
  &&(action==='view'||action==='print')
  &&Array.isArray(user.permissions?.openingclosing)
  &&user.permissions.openingclosing.includes(action));
// Delegated creation limit: a non-admin creator may only grant a subset of
// their own permissions. Returns list of excess "page:action" (empty = ok).
function excessPerms(grant,own){
 const out=[];
 for(const [page,acts] of Object.entries(grant||{}))
  for(const a of Array.isArray(acts)?acts:[])
   if(!(own&&Object.hasOwn(own,page)&&Array.isArray(own[page])
     &&own[page].includes(a)))out.push(page+':'+a);
 return out;}
// Exchange & Return merged module: exchangereturn perms (view/create/edit +
// exchange/return toggles) win when present; legacy exchangeproduct /
// returninvoice / returnlist / invoicelist-edit keep old users working.
function canExchangeReturn(user,kind){
 if(!user)return false;if(['admin','superadmin'].includes(user.role))return true;
 const perms=user.permissions||{},p=perms.exchangereturn||[];
 if(p.length){if(p.includes(kind))return true;
  const hasToggle=p.includes('exchange')||p.includes('return');
  return !hasToggle&&(p.includes('create')||p.includes('edit'));}
 const legacy=perms[kind==='exchange'?'exchangeproduct':'returninvoice']||[];
 if(legacy.includes('create')||legacy.includes('edit'))return true;
 const rp=perms.returnlist||[],ip=perms.invoicelist||[];
 return rp.includes('create')||rp.includes('edit')||ip.includes('edit');}
// Which dashboard(s) this user may open. Both ticks = switch option in
// the UI; neither (and no legacy home tick) = no dashboard data at all.
// Dashboard/report routes must scope staff/self to created_by=user.id
// and branch to the selected assigned branch only.
function dashboardScope(user){
 if(!user)return{self:false,branch:false,mode:'none'};
 if(['admin','superadmin'].includes(user.role))
  return{self:true,branch:true,mode:'both'};
 const self=can(user,'selfdashboard','view');
 const branch=can(user,'branchdashboard','view');
 return{self,branch,mode:self&&branch?'both':branch?'branch':self?'self':'none'};}
module.exports={PAGES,ALL,ACTIONS,preset,sanitizePerms,can,excessPerms,canExchangeReturn,dashboardScope};
