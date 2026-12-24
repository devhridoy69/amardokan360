'use strict';
/* Asia/Dhaka business date everywhere. Server/DB may run UTC: at
   12:00-5:59 AM Dhaka time the UTC date is still yesterday, which
   put midnight sales/expenses/reports on the wrong day. */
const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka',
 year:'numeric',month:'2-digit',day:'2-digit'});
function dhakaToday(now){return fmt.format(now||new Date());}
function dhakaMonth(now){return dhakaToday(now).slice(0,7);}
// Pure YYYY-MM-DD arithmetic (UTC math on the date string itself).
function addDays(dateStr,days){
 const d=new Date(String(dateStr).slice(0,10)+'T00:00:00Z');
 d.setUTCDate(d.getUTCDate()+days);
 return d.toISOString().slice(0,10);}
module.exports={dhakaToday,dhakaMonth,addDays};
