'use strict';
// Granular page permissions — same pages/actions as the Admin Panel.
// v=view c=create e=edit d=delete p=print
const PAGES={
 dashboard:{home:'v',selfdashboard:'v',branchdashboard:'v',dashcard_sales:'v',dashcard_profit:'v',dashcard_purchase:'v',dashcard_receive:'v',dashcard_expense:'v',dashcard_cashflow:'v',dashcard_invoice:'v',dashcard_soldqty:'v',dashcard_duecollection:'v',dashcard_supplierpayment:'v',dashcard_advance:'v',dashcard_return:'v',dashcard_deleted:'v',dashcard_opening:'v',dashcard_closing:'v',dashcard_stockqty:'v',dashcard_stockvalue:'v',dashcard_totalproduct:'v',dashcard_stockwarning:'v'},
 accounts:{cashiershift:'vce',expense:'vcedp',newaccount:'vced',transfer:'vcedp',statement:'vp',newstatement:'vp',incomereport:'vp',expensereport:'vp',expensecatreport:'vp',openingbalance:'vcedp',manualtotalsales:'vcedp',dayopencash:'v',closingbalance:'vcedp',deletedreports:'vp'},
 invoice:{advancebooking:'vcep',preorderpayment:'vp',bookingcash:'vp',paychannelreport:'vp',newinvoice:'vc',customdiscount:'v',invoicelist:'vedp',exchangereturn:'vgtp',recyclebin:'vdp',returnlist:'vp',invoiceeditlist:'vp',salesreport:'vp',monthlysales:'vp',productreport:'vp',productwisesale:'vp',salesreportnew:'vp',salesstatement:'vp',salesprofit:'vp',dailyclosing:'vp',groupwisesales:'vp',salesreturnreport:'vp',draftlist:'ved'},
 crm:{newcustomer:'vcedp',customerdue:'vcp',openingdue:'e',todaysdue:'vp',supplier:'vcedp',supplierpayment:'vcedp',supplierrefund:'vp',newgroup:'vcedp',customerlist:'vp',supplierwisesales:'vp'},
 product:{newproduct:'vced',productlist:'vedp',barcode:'vcp',manualbarcode:'vcp',multishopdiscount:'vcep',productgroup:'vced',productunit:'vced',productdamage:'vcedp',barcodecustom:'vcedp',chalanbarcode:'vp',costprice:'v'},
 stock:{stock:'vp',stocktransfer:'vcedpx',stocktransferreport:'vp',stockupdate:'vce',multishopstock:'vcep',stockwarning:'vp'},
 purchase:{purchase:'vce',purchaseinvoicelist:'vedp',supplierstatement:'vp',purchaserequisition:'vcedp',purchasereturnlist:'vp'},
 settings:{openingdaysheet:'vcedp',adminpanel:'v',businessinfo:'ve',invoiceedit:'vep',serverinfo:'v',backup:'ve',branches:'vced',branchsales:'vp',users:'ved',incomehead:'vced',expensehead:'vced',expensesubhead:'vced',syncfailed:'ved',menulayout:'ve'},
 warehouse:{warehouses:'vcedp',warehousestock:'vp',rackmanagement:'vcedp'},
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
 if(name==='view'){const o={};for(const p of Object.keys(ALL))if(p!=='customdiscount'&&p!=='dayopencash'&&p!=='serverinfo'&&ALL[p].includes('view'))o[p]=['view'];return o;}
 if(name==='manager'){const m=clone(ALL);
  for(const p of Object.keys(m))m[p]=m[p].filter(a=>a!=='delete');
  for(const p of['adminpanel','serverinfo','backup','menulayout','invoiceedit','users','incomehead','expensehead','expensesubhead','customdiscount','dayopencash'])delete m[p];
  m.businessinfo=['view'];m.branches=['view'];return m;}
 return{home:['view'],selfdashboard:['view'],dashcard_sales:['view'],dashcard_receive:['view'],dashcard_invoice:['view'],dashcard_soldqty:['view'],dashcard_duecollection:['view'],dashcard_advance:['view'],dashcard_stockqty:['view'],dashcard_stockwarning:['view'],purchaserequisition:['view','create'],newinvoice:['view','create'],
  invoicelist:['view','print'],newcustomer:['view','create'],customerdue:['view','create','print'],customerlist:['view','print'],
  newproduct:['view'],productlist:['view'],stock:['view'],barcode:['view','create','print'],barcodecustom:['view','create','edit','print'],
  stockcheck:['view'],quotationbill:['view','create','print'],
  cashiershift:['view','create'],openingdaysheet:['view','create','edit','delete','print'],openingbalance:['view','create','edit','print'],manualtotalsales:['view','create','edit','print'],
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
  out[page]=ok;}
 return out;}
const hasTick=(user,page,action)=>Object.hasOwn(ALL,page)
 &&Array.isArray(user.permissions?.[page])
 &&user.permissions[page].includes(action);

// Dashboard cards: one view tick per card (dashcard_<key>). Super
// Admin sees every card; everyone else (Admin included) sees exactly
// the ticked cards. Migration backfills legacy derived cards once.
const DASH_CARDS=['sales','profit','purchase','receive','expense','cashflow','invoice','soldqty','duecollection','supplierpayment','advance','return','deleted','opening','closing','stockqty','stockvalue','totalproduct','stockwarning'];
const DASH_LEGACY={
 sales:['salesreport','invoicelist','newinvoice','monthlysales','salesstatement'],
 profit:['salesprofit','costprice'],
 purchase:['purchase','purchaseinvoicelist'],
 receive:['statement','invoicelist','customerdue','salesreport'],
 expense:['expense','expensereport','expensecatreport'],
 cashflow:['statement','newstatement','dailyclosing'],
 invoice:['invoicelist','newinvoice'],
 soldqty:['productwisesale','salesreport','invoicelist'],
 duecollection:['customerdue','todaysdue'],
 supplierpayment:['supplierpayment'],
 advance:['advancebooking','preorderpayment'],
 return:['salesreturnreport','returnlist'],
 deleted:['deletedreports'],
 opening:['openingbalance','openingclosing','statement'],
 closing:['closingbalance','openingclosing','statement'],
 stockqty:['stock','productlist','stockwarning'],
 stockvalue:['costprice','purchase','purchaseinvoicelist'],
 totalproduct:['productlist','newproduct','stock'],
 stockwarning:['stockwarning','stock']};
function dashCard(user,key){
 if(!user)return false;
 if(user.role==='superadmin')return true;
 return hasTick(user,'dashcard_'+key,'view');}
const can=(user,page,action)=>!!user&&(user.role==='superadmin'
 ||(page!=='serverinfo'&&hasTick(user,page,action))
 ||(page==='home'&&action==='view'
  &&(hasTick(user,'selfdashboard','view')
   ||hasTick(user,'branchdashboard','view'))));
// Delegated creation limit: a non-admin creator may only grant a subset of
// their own permissions. Returns list of excess "page:action" (empty = ok).
function excessPerms(grant,own){
 const out=[];
 for(const [page,acts] of Object.entries(grant||{}))
  for(const a of Array.isArray(acts)?acts:[])
   if(!(own&&Object.hasOwn(own,page)&&Array.isArray(own[page])
     &&own[page].includes(a)))out.push(page+':'+a);
 return out;}
// Exchange & Return merged module: exchange/return toggles only.
// Migration converts legacy grants once; unticking then disables.
function canExchangeReturn(user,kind){
 if(!user)return false;if(user.role==='superadmin')return true;
 return hasTick(user,'exchangereturn',kind);}
// Which dashboard(s) this user may open. Both ticks = switch option in
// the UI; neither (and no legacy home tick) = no dashboard data at all.
// Dashboard/report routes must scope staff/self to created_by=user.id
// and branch to the selected assigned branch only.
function dashboardScope(user){
 if(!user)return{self:false,branch:false,mode:'none'};
 if(user.role==='superadmin')return{self:true,branch:true,mode:'both'};
 const self=can(user,'selfdashboard','view');
 const branch=can(user,'branchdashboard','view');
 return{self,branch,mode:self&&branch?'both':branch?'branch':self?'self':'none'};}
// POS Custom Discount: only a ticked user (or Super Admin) may give
// extra discount beyond the product's fixed branch discount.
const canCustomDiscount=user=>!!user&&(user.role==='superadmin'
 ||hasTick(user,'customdiscount','view'));
// Day Open Cash Entry: explicit tick only. Super Admin is never
// forced (his preset-all would otherwise pop up on the owner), and
// no preset grants it — Admin ticks the salesman who must enter
// opening cash (0 allowed) before working that day/branch/shift.
const canDayOpenCash=user=>!!user&&user.role!=='superadmin'
 &&hasTick(user,'dayopencash','view');
module.exports={PAGES,ALL,ACTIONS,preset,sanitizePerms,can,excessPerms,canExchangeReturn,dashboardScope,DASH_CARDS,dashCard,canCustomDiscount,hasTick,canDayOpenCash};
