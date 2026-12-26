'use strict';
const {cents,taka}=require('./money');
// Opening stock from New Product is a real Product Purchase, one
// invoice per branch with qty>0, labelled Opening Purchase. Money:
// supplier selected -> unpaid part is real supplier due; no supplier
// -> due 0 and payment field = total (stock owned before system),
// cash ledger moves ONLY by the payment the user actually entered,
// so no fake cash-out and no fake due. Opening 0 -> no invoice.
function openingAllocation(stocks,buy,hasSupplier,payment){
 const rows=(stocks||[]).filter(x=>Number(x.qty||0)>0).map(x=>{
  const qty=Number(x.qty),totalC=Math.round(cents(buy)*qty);
  return{branch_id:Number(x.branch_id),qty,discount:Number(x.discount||0),
   totalC,total:taka(totalC)};});
 const totalC=rows.reduce((a,r)=>a+r.totalC,0);
 let payC=cents(payment||0);
 if(payC<0){const e=new Error('Opening Payment cannot be negative');
  e.status=400;e.code='VALIDATION';throw e;}
 if(payC>totalC){const e=new Error(
  `Opening Payment cannot exceed opening stock value ${taka(totalC)}`);
  e.status=400;e.code='VALIDATION';throw e;}
 let left=payC;
 for(const r of rows){
  r.cashC=Math.min(left,r.totalC);left-=r.cashC;
  r.cash=taka(r.cashC);
  r.paymentC=hasSupplier?r.cashC:r.totalC;
  r.payment=taka(r.paymentC);
  r.dueC=r.totalC-r.paymentC;r.due=taka(r.dueC);}
 return{rows,totalC,total:taka(totalC),cashC:payC,cash:taka(payC)};}
module.exports={openingAllocation};
