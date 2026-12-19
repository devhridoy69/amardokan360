'use strict';
/* Server resource metrics for Settings (admin only).
   Source preference on cPanel/CloudLinux shared hosting:
   1) cPanel UAPI run locally as the account user (no password/token):
      ResourceUsage + Quota — real account usage/limits when allowed.
   2) CloudLinux LVE / cgroup files if readable.
   3) OS/process fallback, labelled honestly (shared host totals).
   Results cached briefly; disk scan cached 60s and size-capped. */
const os=require('os');const fs=require('fs');const path=require('path');
const {execFile}=require('child_process');
const {requireAuth,adminOnly}=require('../middleware');

let cache={at:0,data:null};let diskCache={at:0,data:null};
let lastCpu=null;
function cpuSample(){
 const cpus=os.cpus();let idle=0,total=0;
 for(const c of cpus){for(const k in c.times)total+=c.times[k];idle+=c.times.idle;}
 const now={idle,total,at:Date.now()};let pct=null;
 if(lastCpu&&now.total>lastCpu.total){
  const dt=now.total-lastCpu.total,di=now.idle-lastCpu.idle;
  pct=Math.max(0,Math.min(100,Math.round((1-di/dt)*1000)/10));}
 lastCpu=now;
 return{percent:pct,cores:cpus.length,load1:Math.round(os.loadavg()[0]*100)/100};}
function readNum(p){try{const v=fs.readFileSync(p,'utf8').trim();
 if(v==='max')return null;const n=Number(v);return Number.isFinite(n)?n:null;}catch{return null;}}
function cgroup(){
 const bases=['/sys/fs/cgroup','/sys/fs/cgroup/memory','/sys/fs/cgroup/unified'];
 for(const b of bases){
  const cur=readNum(path.join(b,'memory.current'))??readNum(path.join(b,'memory.usage_in_bytes'));
  const max=readNum(path.join(b,'memory.max'))??readNum(path.join(b,'memory.limit_in_bytes'));
  if(cur!=null&&max&&max<1e15)return{used:cur,total:max};}
 return null;}
function lvePresent(){try{return fs.existsSync('/proc/lve');}catch{return false;}}
function dirSize(root,cap){
 let total=0,files=0;const stack=[root];
 while(stack.length&&files<cap){
  const d=stack.pop();let ents;try{ents=fs.readdirSync(d,{withFileTypes:true});}catch{continue;}
  for(const e of ents){if(files>=cap)break;
   const p=path.join(d,e.name);
   try{if(e.isDirectory()){if(e.name!=='node_modules')stack.push(p);}
    else if(e.isFile()){total+=fs.statSync(p).size;files++;}}catch{}}}
 return{bytes:total,files,capped:files>=cap};}
function disk(){
 if(Date.now()-diskCache.at<60000&&diskCache.data)return diskCache.data;
 const home=os.homedir();let total=null,free=null;
 try{if(fs.statfsSync){const s=fs.statfsSync(home);
  total=s.blocks*s.bsize;free=s.bavail*s.bsize;}}catch{}
 let scan={bytes:0,capped:false};for(const r of[process.cwd(),path.join(home,'public_html'),path.join(home,'amardokan360'),path.join(home,'amardokan360-repo')]){try{if(fs.existsSync(r)){const x=dirSize(r,4000);scan.bytes+=x.bytes;scan.capped=scan.capped||x.capped;}}catch{}}
 const data={used:scan.bytes,total,free,percent:total?Math.round(scan.bytes/total*1000)/10:null,
  capped:scan.capped,scope:'app folders (excl. node_modules)'};
 diskCache={at:Date.now(),data};return data;}
function uapi(module,func){
 return new Promise(resolve=>{
  const bin='/usr/local/cpanel/bin/uapi';
  try{if(!fs.existsSync(bin))return resolve(null);}catch{return resolve(null);}
  execFile(bin,['--output=json',module,func],{timeout:4000,maxBuffer:512*1024},
   (err,stdout)=>{if(err||!stdout)return resolve(null);
    try{const j=JSON.parse(stdout);
     const r=j&&j.result;resolve(r&&r.status===1?r.data:null);}catch{resolve(null);}});});}
const MB=1024*1024;
function pickNum(obj,keys){if(!obj)return null;
 for(const k of keys){const v=Number(obj[k]);if(Number.isFinite(v)&&v>0)return v;}return null;}
async function cpanelMetrics(){
 const [usage,quota]=await Promise.all([
  uapi('ResourceUsage','get_usages'),uapi('Quota','get_quota_info')]);
 if(!usage&&!quota)return null;
 const rows=Array.isArray(usage)?usage:(usage&&usage.usages)||[];
 const find=id=>rows.find(r=>String(r.id||r.name||'').toLowerCase().includes(id));
 const cpuRow=find('cpu'),memRow=find('pmem')||find('mem'),epRow=find('ep')||find('entry');
 const out={source:'cPanel account'};
 if(cpuRow)out.cpu={percent:pickNum(cpuRow,['usage','current','used']),
  limit:pickNum(cpuRow,['maximum','limit','max'])};
 if(memRow){const used=pickNum(memRow,['usage','current','used']);
  const max=pickNum(memRow,['maximum','limit','max']);
  if(used!=null)out.ram={used:used*MB,total:max?max*MB:null,
   percent:max?Math.round(used/max*1000)/10:null};}
 if(epRow)out.entryProcesses={used:pickNum(epRow,['usage','current','used']),
  limit:pickNum(epRow,['maximum','limit','max'])};
 const q=Array.isArray(quota)?quota[0]:quota;
 if(q){const used=pickNum(q,['megabytes_used','used','disk_used']);
  const max=pickNum(q,['megabyte_limit','limit','quota','disk_limit']);
  if(used!=null)out.storage={used:used*MB,total:max?max*MB:null,
   percent:max?Math.round(used/max*1000)/10:null,scope:'cPanel disk quota'};}
 return (out.cpu||out.ram||out.storage)?out:null;}
async function metrics(){
 if(Date.now()-cache.at<3000&&cache.data)return cache.data;
 const cpu=cpuSample();const mem=process.memoryUsage();
 const cg=cgroup();
 let data=await cpanelMetrics().catch(()=>null);
 if(!data){
  data={source:lvePresent()?'CloudLinux shared server':'Shared server',
   cpu:{percent:cpu.percent,cores:cpu.cores,load1:cpu.load1},
   ram:cg?{used:cg.used,total:cg.total,percent:Math.round(cg.used/cg.total*1000)/10}
     :{used:os.totalmem()-os.freemem(),total:os.totalmem(),
       percent:Math.round((1-os.freemem()/os.totalmem())*1000)/10},
   storage:disk()};}
 if(!data.cpu)data.cpu={percent:cpu.percent,cores:cpu.cores,load1:cpu.load1};
 if(!data.ram)data.ram={used:mem.rss,total:os.totalmem(),
  percent:Math.round(mem.rss/os.totalmem()*1000)/10};
 if(!data.storage)data.storage=disk();
 data.ram.processRss=mem.rss;
 data.uptimeSec=Math.round(process.uptime());
 data.node=process.version;
 data.sampledAt=new Date().toISOString();
 data.note=data.source==='cPanel account'
  ?'Live from cPanel account resource usage'
  :'Shared hosting: server-level totals, account limits may differ in cPanel';
 cache={at:Date.now(),data};return data;}
module.exports=async app=>{
 app.addHook('preHandler',requireAuth);
 app.get('/system/metrics',{preHandler:adminOnly,
  config:{rateLimit:{max:60,timeWindow:'1 minute'}}},
  async()=>metrics());};
module.exports._test={cpuSample,disk,cgroup,metrics};
