'use strict';
// All money math in integer paisa — no float drift in bills/due/profit.
const cents=v=>Math.round((Number(v)||0)*100);
const taka=c=>Math.round(c)/100;
const round2=v=>taka(cents(v));
const clampMoney=(v,min=0,max=1e12)=>taka(Math.min(cents(max),Math.max(cents(min),cents(v))));
module.exports={cents,taka,round2,clampMoney};
