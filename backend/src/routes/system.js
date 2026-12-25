'use strict';
/* Server Information metrics (admin only) + Settings > Backup
   (permission-gated database backup download / restore upload).
   Per-metric source priority on cPanel/CloudLinux shared hosting:
   1) cPanel UAPI as account user (ResourceUsage + Quota, no password/token)
   2) CloudLinux LVE (/proc/lve/list, own UID row)
   3) Own cgroup (v2/v1) when a finite account limit is present
   4) App process / home-folder measurement, labelled honestly.
   Whole-server totals are never presented as account usage. */
const os=require('os');const fs=require('fs');const path=require('path');
const {execFile,spawn}=require('child_process');
const {PassThrough}=require('stream');
const cfg=require('../config');
const {one}=require('../db');
const {audit,bad,HttpError,forbidden}=require('../helpers');
const {checkPassword}=require('../auth');
const {requireAuth,adminOnly,fail}=require('../middleware');
const MB=1024*1024,KB=1024;
let cache={at:0,data:null},metricsInFlight=null,diskCache={at:0,data:null},uapiCache={at:0,data:null,debug:null};
let lastCpu=null,lastLveCpu=null,lastCgCpu=null;
const pct=(u,t)=>t>0&&u!=null?Math.round(u/t*10000)/100:null;
const num=v=>{if(v==null||v===''||v==='max'||v==='unlimited')return null;
 const n=Number(String(v).replace(/[% ,]/g,''));return Number.isFinite(n)?n:null;};
/* cPanel StatsBar human sizes: "6.73 GB", "350 GB", "512 MB", "unlimited" */
function parseHumanBytes(v){if(v==null)return null;const t=String(v).trim().toLowerCase();
 if(!t||t==='unlimited'||t==='infinity'||t==='max'||t==='∞')return null;
 const m=t.match(/^([\d.,]+)\s*(b|bytes?|kb|mb|gb|tb|kib|mib|gib|tib)?(?:\/s|ps)?$/);if(!m)return null;
 const n=Number(m[1].replace(/,/g,''));if(!Number.isFinite(n))return null;
 const mult={b:1,byte:1,bytes:1,kb:KB,kib:KB,mb:MB,mib:MB,gb:MB*1024,gib:MB*1024,
  tb:MB*1024*1024,tib:MB*1024*1024}[m[2]||'b'];return n*mult;}
/* cPanel rows are inconsistent across versions/hosts: pmem/io/disk/bandwidth
   may be raw bytes, MB/KB numbers, or human strings ("38.28 MB", "1 MB/s").
   A numeric value above the threshold can only be bytes (a >1TB RAM limit in
   MB, a >256MB/s I/O limit in KB/s, etc. do not exist on shared cPanel), so
   it is NOT scaled again — that double-scale turned 1 GB into 1024 TB. */
function toBytes(v,scale,byteThreshold){if(v==null||v===''||v==='unlimited'||v==='max')return null;
 if(typeof v==='string'&&/[a-z]/i.test(v)){const h=parseHumanBytes(v);if(h!=null)return h;}
 const n=num(v);if(n==null)return null;
 return n>byteThreshold?n:n*scale;}
/* Bandwidth::query grouping=year_month -> {<epoch>:{...}|bytes} nested shapes */
function parseBandwidthQuery(data,now=new Date()){
 if(!data||typeof data!=='object')return null;
 const monthStart=Math.floor(new Date(now.getFullYear(),now.getMonth(),1).getTime()/1000);
 let best=null;
 const walk=(o,keyEpoch)=>{if(o==null)return;
  if(typeof o==='number'||typeof o==='string'){const n=num(o);
   if(n!=null&&keyEpoch!=null&&keyEpoch>=monthStart)best=(best||0)+n;return;}
  if(Array.isArray(o)){o.forEach(x=>walk(x,keyEpoch));return;}
  for(const[k,v]of Object.entries(o)){const e=/^\d{9,}$/.test(k)?Number(k):keyEpoch;
   walk(v,e);}};
 walk(data,null);return best;}
/* Stats::get_bandwidth -> [{bytes,domain,protocol,month_start}] */
function parseStatsBandwidth(data,now=new Date()){
 const rows=Array.isArray(data)?data:(data&&data.data)||[];if(!rows.length)return null;
 const ym=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 let total=0,seen=false;
 for(const r of rows){const b=num(r.bytes);if(b==null)continue;
  const ms=String(r.month_start||r.month||'');
  if(ms&&!ms.startsWith(ym)&&num(ms)<Math.floor(new Date(now.getFullYear(),now.getMonth(),1).getTime()/1000))continue;
  total+=b;seen=true;}
 return seen?total:null;}
function cpuSample(){const cpus=os.cpus();let idle=0,total=0;
 for(const c of cpus){for(const k in c.times)total+=c.times[k];idle+=c.times.idle;}
 const now={idle,total,at:Date.now(),proc:process.cpuUsage()};let percent=null,appPercent=null;
 if(lastCpu&&now.total>lastCpu.total){const dt=now.total-lastCpu.total,di=now.idle-lastCpu.idle;
  percent=Math.max(0,Math.min(100,Math.round((1-di/dt)*1000)/10));
  const wall=(now.at-lastCpu.at)*1000;
  const used=(now.proc.user-lastCpu.proc.user)+(now.proc.system-lastCpu.proc.system);
  if(wall>0)appPercent=Math.round(used/wall*1000)/10;}
 lastCpu=now;return{percent,appPercent,cores:cpus.length,load1:Math.round(os.loadavg()[0]*100)/100};}
function readText(p){try{return fs.readFileSync(p,'utf8');}catch{return null;}}
function readNum(p){const v=readText(p);return v==null?null:num(v.trim().split(/\s+/)[0]);}
/* ---- CloudLinux LVE: header-driven parser for /proc/lve/list ---- */
function parseLveList(text,uid){
 if(!text)return null;const lines=text.trim().split(/\r?\n/).filter(Boolean);if(!lines.length)return null;
 let head=lines[0].replace(/^\d+:/,'').trim().split(/\s+/);let start=1;
 if(!head.includes('LVE')){head=['LVE','EP','lCPU','lIO','CPU','MEM','IO','lMEM','lEP','nCPU'];start=0;}
 for(let i=start;i<lines.length;i++){const cols=lines[i].trim().split(/\s+/);const row={};
  head.forEach((h,j)=>row[h]=num(cols[j]));
  if(row.LVE!==uid)continue;
  const limit=row.lCPU>0?row.lCPU:null;let percent=null,rawCpu=row.CPU;
  if(rawCpu!=null&&rawCpu<=1000&&limit)percent=pct(rawCpu,limit);
  else if(rawCpu!=null){const now=Date.now();
   if(lastLveCpu&&rawCpu>=lastLveCpu.raw){const dt=(now-lastLveCpu.at)/1000;
    if(dt>0){const corePct=(rawCpu-lastLveCpu.raw)/(100*dt)*100; /* ticks @100Hz */
     percent=limit?pct(corePct,limit):Math.round(corePct*10)/10;}}
   lastLveCpu={raw:rawCpu,at:now};}
  const memUsed=row.MEM!=null?row.MEM*KB:null,memLimit=row.lMEM>0?row.lMEM*KB:null;
  return{cpu:percent!=null||limit?{percent,limit,usedPercentOfCore:rawCpu<=1000?rawCpu:null,
     scope:'account',source:'CloudLinux LVE'}:null,
   ram:memUsed!=null?{used:memUsed,total:memLimit,percent:pct(memUsed,memLimit),
     scope:'account',source:'CloudLinux LVE'}:null,
   entryProcesses:row.EP!=null?{used:row.EP,limit:row.lEP||null,
     percent:pct(row.EP,row.lEP||null),scope:'account',source:'CloudLinux LVE'}:null,
   io:row.IO!=null?{used:row.IO*KB,limit:row.lIO>0?row.lIO*KB:null,
     percent:row.lIO>0?pct(row.IO,row.lIO):null,scope:'account',
     source:'CloudLinux LVE'}:null};}
 return null;}
function lveMetrics(debug){const uid=typeof process.getuid==='function'?process.getuid():null;
 const text=readText('/proc/lve/list');
 debug.lve={file:text?'readable':'unavailable',uid,rowFound:false};
 if(!text||uid==null)return null;const m=parseLveList(text,uid);
 debug.lve.rowFound=!!m;return m;}
/* ---- Own cgroup (account limit only when finite + non-root path) ---- */
function parseCpuMax(text){if(!text)return null;const[a,b]=text.trim().split(/\s+/);
 if(a==='max')return null;const q=num(a),p=num(b)||100000;return q&&p?q/p*100:null;} /* % of one core */
function cgroupMetrics(debug){
 const self=readText('/proc/self/cgroup')||'';let cgPath=null,v1={};
 for(const line of self.split(/\r?\n/)){const parts=line.split(':');if(parts.length<3)continue;
  if(parts[1]==='')cgPath=parts[2];else v1[parts[1]]=parts[2];}
 debug.cgroup={path:cgPath||null};
 if(cgPath&&cgPath!=='/'){const base=path.join('/sys/fs/cgroup',cgPath);
  const memUsed=readNum(path.join(base,'memory.current'));
  const memMax=readNum(path.join(base,'memory.max'));
  const limit=parseCpuMax(readText(path.join(base,'cpu.max')));
  const stat=readText(path.join(base,'cpu.stat'))||'';
  const usage=num((stat.match(/^usage_usec\s+(\d+)/m)||[])[1]);
  let percent=null;const now=Date.now();
  if(usage!=null){if(lastCgCpu&&usage>=lastCgCpu.usage){const dt=(now-lastCgCpu.at)/1000;
    if(dt>0){const corePct=(usage-lastCgCpu.usage)/1e6/dt*100;
     percent=limit?pct(corePct,limit):Math.round(corePct*10)/10;}}
   lastCgCpu={usage,at:now};}
  if(memMax&&memMax<1e15||limit)return{
   cpu:limit||percent!=null?{percent,limit,scope:'account',source:'cgroup'}:null,
   ram:memUsed!=null&&memMax&&memMax<1e15?{used:memUsed,total:memMax,
    percent:pct(memUsed,memMax),scope:'account',source:'cgroup'}:null};}
 const memPath=v1.memory&&v1.memory!=='/'?path.join('/sys/fs/cgroup/memory',v1.memory):null;
 if(memPath){const used=readNum(path.join(memPath,'memory.usage_in_bytes'));
  const max=readNum(path.join(memPath,'memory.limit_in_bytes'));
  if(used!=null&&max&&max<1e15)return{cpu:null,ram:{used,total:max,
   percent:pct(used,max),scope:'account',source:'cgroup v1'}};}
 return null;}

/* ---- cgroup io.stat: IOPS + I/O throughput delta (own cgroup) ---- */
let lastIo=null;
function cgroupIo(debug){
 const self=readText('/proc/self/cgroup')||'';let cgPath=null;
 for(const line of self.split(/\r?\n/)){const parts=line.split(':');
  if(parts.length>=3&&parts[1]==='')cgPath=parts[2];}
 if(!cgPath||cgPath==='/')return null;
 const base=path.join('/sys/fs/cgroup',cgPath);
 const stat=readText(path.join(base,'io.stat'));if(!stat)return null;
 let rios=0,wios=0,rbytes=0,wbytes=0,seen=false;
 for(const line of stat.split(/\r?\n/)){const m={};
  for(const kv of line.split(/\s+/)){const[a,b]=kv.split('=');if(b!=null)m[a]=num(b);}
  if(m.rios!=null){rios+=m.rios;wios+=m.wios||0;rbytes+=m.rbytes||0;wbytes+=m.wbytes||0;seen=true;}}
 if(!seen)return null;
 const maxTxt=readText(path.join(base,'io.max'))||'';
 const lim={};for(const kv of maxTxt.split(/\s+/)){const[a,b]=kv.split('=');if(b&&b!=='max')lim[a]=num(b);}
 const now=Date.now();let iops=null,io=null;
 if(lastIo){const dt=(now-lastIo.at)/1000;
  if(dt>0){const ops=((rios+wios)-lastIo.ops)/dt,bytes=((rbytes+wbytes)-lastIo.bytes)/dt;
   const iopsLim=(lim.riops||0)+(lim.wiops||0)||null;
   const ioLim=(lim.rbps||0)+(lim.wbps||0)||null;
   if(ops>=0)iops={used:Math.round(ops*10)/10,limit:iopsLim,percent:pct(ops,iopsLim),
    scope:'account',source:'cgroup io.stat'};
   if(bytes>=0)io={used:Math.round(bytes),limit:ioLim,percent:pct(bytes,ioLim),
    scope:'account',source:'cgroup io.stat'};}}
 lastIo={ops:rios+wios,bytes:rbytes+wbytes,at:now};
 debug.cgroupIo={path:cgPath,primed:!iops&&!io};
 return{iops,io};}
/* ---- own-uid process count from /proc ---- */
function processCount(){
 const uid=typeof process.getuid==='function'?process.getuid():null;if(uid==null)return null;
 let n=0;try{for(const e of fs.readdirSync('/proc')){if(!/^\d+$/.test(e))continue;
  const st=readText('/proc/'+e+'/status');if(!st)continue;
  const m=st.match(/^Uid:\s+(\d+)/m);if(m&&Number(m[1])===uid)n++;}}catch{return null;}
 return n||null;}
/* ---- Disk: account home usage (cached), quota limit only from cPanel ---- */
function dirSize(root,cap){let total=0,files=0;const stack=[root],deadline=Date.now()+2500;
 while(stack.length&&files<cap&&Date.now()<deadline){const d=stack.pop();let ents;
  try{ents=fs.readdirSync(d,{withFileTypes:true});}catch{continue;}
  for(const e of ents){if(files>=cap)break;const p=path.join(d,e.name);
   try{if(e.isDirectory())stack.push(p);
    else if(e.isFile()){total+=fs.statSync(p).size;files++;}}catch{}}}
 return{bytes:total,files,capped:files>=cap||stack.length>0};}
function homeDisk(){if(Date.now()-diskCache.at<300000&&diskCache.data)return diskCache.data;
 const scan=dirSize(os.homedir(),20000);
 const data={used:scan.bytes,total:null,percent:null,capped:scan.capped,
  scope:'account',source:'home folder scan'+(scan.capped?' (capped)':'')};
 diskCache={at:Date.now(),data};return data;}
/* ---- cPanel UAPI ---- */
function uapiOnce(bin,args,debug,label){return new Promise(resolve=>{
 const env={...process.env,HOME:os.homedir(),USER:os.userInfo().username,
  LOGNAME:os.userInfo().username,PATH:'/usr/local/cpanel/bin:/usr/local/bin:/usr/bin:/bin'};
 execFile(bin,args,{timeout:6000,maxBuffer:1024*1024,env},(err,stdout,stderr)=>{
  if(!stdout){debug[label]=err&&err.code==='ENOENT'?'binary missing':
    err&&err.killed?'timeout':'no output'+(stderr?': '+String(stderr).slice(0,120):'');
   return resolve(null);}
  try{const j=JSON.parse(stdout);const r=j&&j.result;
   if(!r){debug[label]='unexpected JSON shape';return resolve(null);}
   if(!(r.status===1||r.status==='1')){debug[label]='status '+r.status+
     ((r.errors&&r.errors[0])?': '+String(r.errors[0]).slice(0,120):'');return resolve(null);}
   debug[label]='ok';resolve(r.data);}
  catch{debug[label]='JSON parse failed';resolve(null);}});});}
async function uapi(module,func,debug,label){return uapiArgs(module,func,[],debug,label);}
async function uapiArgs(module,func,extra,debug,label){label=label||module;
 const bins=['/usr/local/cpanel/bin/uapi','/usr/bin/uapi',
  path.join(os.homedir(),'bin','uapi')];
 const user=os.userInfo().username;
 for(const bin of bins){let exists=false;try{exists=fs.existsSync(bin);}catch{}
  if(!exists)continue;debug.uapiBinary=bin;
  let data=await uapiOnce(bin,['--output=json',module,func,...extra],debug,label);
  if(data==null)data=await uapiOnce(bin,['--output=json','--user='+user,module,func,...extra],
   debug,label+'WithUser');
  if(data!=null)return data;}
 if(!debug.uapiBinary)debug.uapiBinary='not found (CageFS/Passenger may hide it)';
 return null;}
function parseUapi(usage,quota,stats){
 const rows=Array.isArray(usage)?usage:(usage&&usage.usages)||[];
 const find=(...ids)=>rows.find(r=>ids.includes(String(r.id||'').toLowerCase()))||
  rows.find(r=>ids.some(id=>String(r.description||r.name||'').toLowerCase().includes(id)));
 const val=(r,keys)=>{if(!r)return null;for(const k of keys){const v=num(r[k]);if(v!=null)return v;}return null;};
 const out={rowIds:rows.map(r=>r.id).filter(Boolean).slice(0,30)};
 const plain=(row,scale)=>{if(!row)return null;
  const used=val(row,['usage','current','used']),limit=val(row,['maximum','limit','max']);
  if(used==null)return null;
  return{used:used*scale,limit:limit&&limit>0?limit*scale:null,
   percent:limit&&limit>0?pct(used,limit):null,scope:'account',source:'cPanel UAPI'};};
 const raw=(row,keys)=>{if(!row)return null;for(const k of keys)if(row[k]!=null&&row[k]!=='')return row[k];return null;};
 const byteMetric=(row,scale,byteThreshold)=>{if(!row)return null;
  const used=toBytes(raw(row,['usage','current','used']),scale,byteThreshold);
  const limit=toBytes(raw(row,['maximum','limit','max']),scale,byteThreshold);
  if(used==null)return null;
  return{used,limit:limit&&limit>0?limit:null,
   percent:limit&&limit>0?pct(used,limit):null,scope:'account',source:'cPanel UAPI'};};
 out.processes=plain(find('nproc','number of processes'),1);
 out.entryProcesses=plain(find('ep','entry processes'),1);
 /* pmem: bytes on current cPanel, MB numbers on older shapes */
 out.physicalMemory=byteMetric(find('pmem','physical memory'),MB,1000000);
 out.iops=plain(find('iops'),1);
 const cpuRow=find('cpu','cpu usage','speed');
 if(cpuRow){const m=plain(cpuRow,1);if(m){m.unit='percent';out.cpu=m;}}
 const ioRow=find('io','i/o usage','io usage');
 if(ioRow){const m=byteMetric(ioRow,KB,262144); /* bytes/s or KB/s */
  if(m){m.unit='bytesPerSec';out.io=m;}}
 const q=Array.isArray(quota)?quota[0]:quota;
 if(q){const used=toBytes(raw(q,['megabytes_used','used','disk_used','megabyte_used']),MB,10000000);
  const max=toBytes(raw(q,['megabyte_limit','megabytes_limit','limit','quota','disk_limit']),MB,10000000);
  if(used!=null)out.disk={used,limit:max&&max>0?max:null,
   percent:max&&max>0?pct(used,max):null,scope:'account',source:'cPanel disk quota'};}
 /* Bandwidth: StatsBar get_stats rows {id:'bandwidthusage',count,max} (MB) */
 const srows=Array.isArray(stats)?stats:(stats&&stats.stats)||[];
 const sfind=id=>srows.find(r=>String(r.id||'').toLowerCase()===id);
 const unitScale=row=>{const u=String(row&&row.units||'').toLowerCase();
  if(u.includes('byte'))return 1;if(u==='kb'||u.includes('kilobyte'))return KB;
  if(u==='gb'||u.includes('gigabyte'))return MB*1024;return MB;};
 const statsMetric=(row,source)=>{if(!row)return null;
  /* _count/_max raw in row.units (MB disk/bandwidth, bytes DB disk);
     count/max human ("6.73 GB"/"350 GB"). toBytes guards double-scaling. */
  const scale=unitScale(row);
  let used=row._count!=null?toBytes(row._count,scale,10000000):parseHumanBytes(row.count??row.usage??row.used??row.value);
  let limit=row._max!=null?toBytes(row._max,scale,10000000):parseHumanBytes(row.max??row.maximum??row.limit);
  if(used==null)return null;
  return{used,limit:limit&&limit>0?limit:null,
   percent:limit&&limit>0?pct(used,limit):null,scope:'account',source};};
 const statsCount=(row,source)=>{if(!row)return null;
  const used=num(row._count??row.count??row.usage??row.used);
  let limit=num(row._max??row.max??row.maximum??row.limit);
  if(used==null)return null;if(!limit||limit<=0)limit=null; /* 0 = unlimited */
  return{used,limit,percent:limit?pct(used,limit):null,scope:'account',source};};
 out.bandwidth=statsMetric(sfind('bandwidthusage'),'cPanel bandwidth (this month)');
 out.statsRowIds=srows.map(r=>r.id).filter(Boolean);
 if(!out.disk)out.disk=statsMetric(sfind('diskusage'),'cPanel disk usage');
 /* Every other cPanel Statistics item, when the host exposes it */
 const countMap={addonDomains:'addondomains',subdomains:'subdomains',
  aliases:'parkeddomains',mysqlDatabases:'mysqldatabases',
  postgresDatabases:'postgresqldatabases',sqlDatabases:'sqldatabases',
  emailAccounts:'emailaccounts',mailingLists:'mailinglists',
  autoresponders:'autoresponders',forwarders:'emailforwarders',
  emailFilters:'emailfilters',ftpAccounts:'ftpaccounts',fileUsage:'fileusage'};
 for(const[k,id]of Object.entries(countMap))
  out[k]=statsCount(sfind(id),'cPanel Statistics');
 out.mysqlDisk=statsMetric(sfind('mysqldiskusage')||sfind('cachedmysqldiskusage'),'cPanel Statistics');
 out.postgresDisk=statsMetric(sfind('postgresdiskusage')||sfind('cachedpostgresdiskusage'),'cPanel Statistics');
 out.mailingListDisk=statsMetric(sfind('cachedlistdiskusage'),'cPanel Statistics');
 const dbParts=[out.mysqlDisk,out.postgresDisk].filter(Boolean);
 out.databaseDisk=dbParts.length?{used:dbParts.reduce((a,m)=>a+m.used,0),
  limit:null,percent:null,scope:'account',source:'cPanel Statistics'}:null;
 return out;}
async function cpanelMetrics(debug){
 const ttl=4000; /* Server Info polls every 5s — values must be fresh */
 if(Date.now()-uapiCache.at<ttl&&(uapiCache.data||uapiCache.at)){
  Object.assign(debug,uapiCache.debug||{});return uapiCache.data;}
 debug.bandwidthAttempts=[];
 const[usage,quota,stats]=await Promise.all([
  uapi('ResourceUsage','get_usages',debug),uapi('Quota','get_quota_info',debug),
  uapiArgs('StatsBar','get_stats',['display='+['bandwidthusage','diskusage','addondomains','subdomains','parkeddomains','mysqldiskusage','postgresdiskusage','cachedlistdiskusage','mysqldatabases','postgresqldatabases','sqldatabases','emailaccounts','mailinglists','autoresponders','emailforwarders','emailfilters','ftpaccounts','fileusage'].join('%7C')],debug,'StatsBar')]);
 let parsed=(usage||quota||stats)?parseUapi(usage,quota,stats):null;
 debug.bandwidthAttempts.push('StatsBar encoded: '+(parsed&&parsed.bandwidth?'ok':
  'no bandwidth row '+(debug.StatsBar||debug.StatsBarWithUser||'')));
 if(parsed)debug.statsRows=parsed.statsRowIds;
 if(!parsed||!parsed.bandwidth){
  const single=await uapiArgs('StatsBar','get_stats',['display=bandwidthusage'],debug,'StatsBarBw');
  const p2=single?parseUapi(null,null,single):null;
  debug.bandwidthAttempts.push('StatsBar bandwidthusage only: '+
   (p2&&p2.bandwidth?'ok':'no bandwidth row '+(debug.StatsBarBw||'')));
  if(p2&&p2.bandwidth){parsed=parsed||p2;parsed.bandwidth=p2.bandwidth;}}
 if(!parsed||!parsed.bandwidth){
  const q=await uapiArgs('Bandwidth','query',
   ['grouping=year_month','protocols=http%7Cimap%7Csmtp%7Cpop3%7Cftp'],debug,'BandwidthQuery');
  const bytes=q!=null?parseBandwidthQuery(q):null;
  debug.bandwidthAttempts.push('Bandwidth::query: '+(bytes!=null?'ok':'no current-month bytes'));
  if(bytes!=null){parsed=parsed||{rowIds:[]};
   parsed.bandwidth={used:bytes,limit:null,percent:null,scope:'account',
    source:'cPanel bandwidth (this month)'};}}
 if(!parsed||!parsed.bandwidth){
  const sb=await uapi('Stats','get_bandwidth',debug,'StatsBandwidth');
  const bytes=sb!=null?parseStatsBandwidth(sb):null;
  debug.bandwidthAttempts.push('Stats::get_bandwidth: '+(bytes!=null?'ok':'no rows'));
  if(bytes!=null){parsed=parsed||{rowIds:[]};
   parsed.bandwidth={used:bytes,limit:null,percent:null,scope:'account',
    source:'cPanel bandwidth (this month)'};}}
 if(parsed&&parsed.bandwidth&&!parsed.bandwidth.limit){
  const envGb=num(process.env.BANDWIDTH_LIMIT_GB);
  if(envGb>0){parsed.bandwidth.limit=envGb*1024*MB;
   parsed.bandwidth.percent=pct(parsed.bandwidth.used,parsed.bandwidth.limit);
   parsed.bandwidth.source+=' · plan limit';}}
 if(parsed)debug.uapiRows=parsed.rowIds;
 const data=parsed&&Object.keys(parsed).some(k=>k!=='rowIds'&&parsed[k])?parsed:null;
 uapiCache={at:Date.now(),data,debug:{...debug}};return data;}

/* Hoster identity: env override wins, known cPanel hostnames map to brand,
   otherwise report raw hostname only — never invent a brand. */
function hosterInfo(hostname=os.hostname(),envName=process.env.HOSTER_NAME){
 const host=String(hostname||'').trim();
 const env=String(envName||'').trim().slice(0,60);
 if(env)return{name:env,hostname:host||null,source:'env'};
 const h=host.toLowerCase();
 const known=[['hostseba','Hostseba'],['mirhost','MirHost'],['hostinger','Hostinger'],
  ['namecheap','Namecheap'],['godaddy','GoDaddy'],['bluehost','Bluehost'],
  ['hostgator','HostGator'],['a2hosting','A2 Hosting'],['siteground','SiteGround']];
 for(const[k,v]of known)if(h.includes(k))return{name:v,hostname:host,source:'hostname'};
 return{name:null,hostname:host||null,source:'hostname'};}
async function metrics(){
 if(Date.now()-cache.at<800&&cache.data)return cache.data;
 if(metricsInFlight)return metricsInFlight;
 metricsInFlight=computeMetrics().finally(()=>{metricsInFlight=null;});
 return metricsInFlight;}
async function computeMetrics(){
 const mem=process.memoryUsage(),debug={};
 const cp=await cpanelMetrics(debug).catch(e=>{
  debug.uapiError=String(e&&e.message||e).slice(0,120);return null;});
 const lve=lveMetrics(debug),cg=cgroupMetrics(debug),cgIo=cgroupIo(debug);
 const unavail=why=>({used:null,limit:null,percent:null,scope:'unavailable',source:why});
 const data={};
 /* Live overlay: local readings each 10s poll; cPanel UAPI (8s cache)
    supplies limits + disk/bandwidth. Digit truly moves each poll. */
 /* cPanel account values win exactly as cPanel reports them. Local live
    readings (Node RSS, /proc count) are a different scope and must not be
    mixed with the cPanel limit — that showed 104 MB against a 1 GB limit
    while cPanel itself reported 38.28 MB for the whole account. */
 data.processes=(cp&&cp.processes)||(()=>{const n=processCount();
  return n!=null?{used:n,limit:null,percent:null,scope:'account',
   source:'own processes (/proc)'}:unavail('cPanel data unavailable');})();
 data.entryProcesses=(cp&&cp.entryProcesses)||(lve&&lve.entryProcesses)||
  unavail('cPanel/LVE data unavailable');
 data.physicalMemory=(cp&&cp.physicalMemory)||(lve&&lve.ram)||(cg&&cg.ram)||
  {used:mem.rss,limit:null,percent:null,scope:'app process',source:'Node process RSS'};
 data.disk=(cp&&cp.disk)||(()=>{const d=homeDisk();
  return{used:d.used,limit:d.total,percent:d.percent,scope:d.scope,source:d.source};})();
 data.bandwidth=(cp&&cp.bandwidth)||unavail('cPanel bandwidth data unavailable');
 data.iops=(cp&&cp.iops)||(cgIo&&cgIo.iops)||unavail('cPanel/cgroup data unavailable');
 data.io=(cp&&cp.io)||(lve&&lve.io)||(cgIo&&cgIo.io)||
  unavail('cPanel/LVE/cgroup data unavailable');
 data.cpu=(cp&&cp.cpu)||(lve&&lve.cpu?{used:lve.cpu.percent,limit:lve.cpu.limit,
  percent:lve.cpu.limit?pct(lve.cpu.percent,lve.cpu.limit):lve.cpu.percent,
  unit:'percent',scope:'account',source:'CloudLinux LVE'}:null)||
  unavail('cPanel CPU data unavailable');
 for(const k of['addonDomains','subdomains','aliases','databaseDisk','mysqlDisk',
  'postgresDisk','mailingListDisk','mysqlDatabases','postgresDatabases',
  'sqlDatabases','emailAccounts','mailingLists','autoresponders','forwarders',
  'emailFilters','ftpAccounts','fileUsage'])
  data[k]=(cp&&cp[k])||unavail('Not available from this cPanel');
 data.uptimeSec=Math.round(process.uptime());data.node=process.version;
 data.hoster=hosterInfo();
 data.sampledAt=new Date().toISOString();
 const keys=['processes','entryProcesses','physicalMemory','disk','bandwidth','iops','io'];
 const account=keys.filter(k=>data[k].scope==='account').length;
 data.source=account===7?'cPanel account':'Mixed sources';
 data.note=account===7?'Live from your cPanel account statistics':
  'Account-level where available; each card shows its source';
 data.debug=debug;
 cache={at:Date.now(),data};return data;}

/* ---- Settings > Backup: database backup download / restore ----
   Permission: Admin/Super Admin always; any other user needs the
   Settings "backup" permission — view/create to download, edit/delete
   to restore (restore overwrites the whole database, so it needs the
   stronger grant). The stored grant is also read directly so the
   endpoint works as soon as the permission option exists in the UI,
   even before it is added to the central permission catalogue.
   Secrets: DB host/user/name come from server env config only; the DB
   password reaches mysqldump/mysql via the MYSQL_PWD child env, never
   on the command line, never in a response, filename or audit row. */
const BACKUP_DOWNLOAD_ACTIONS=['view','create'];
const BACKUP_RESTORE_ACTIONS=['edit','delete'];
let backupBusy=false;
function backupActionsAllowed(actions,kind){
 const list=Array.isArray(actions)?actions:[];
 const need=kind==='restore'?BACKUP_RESTORE_ACTIONS:BACKUP_DOWNLOAD_ACTIONS;
 return need.some(a=>list.includes(a));}
async function backupPerms(req){
 const u=req.user||{};
 if(['admin','superadmin'].includes(u.role))
  return{canBackup:true,canRestore:true};
 let actions=[];
 const fromToken=u.permissions&&u.permissions.backup;
 if(Array.isArray(fromToken))actions=actions.concat(fromToken);
 try{const row=await one(
   `SELECT actions FROM user_permissions WHERE user_id=? AND page='backup'`,
   [u.id]);
  if(row){const parsed=typeof row.actions==='string'
    ?JSON.parse(row.actions):row.actions;
   if(Array.isArray(parsed))actions=actions.concat(parsed);}}catch{}
 actions=[...new Set(actions.filter(a=>typeof a==='string'))];
 return{canBackup:backupActionsAllowed(actions,'download'),
  canRestore:backupActionsAllowed(actions,'restore')};}
function requireBackup(kind){return async(req,reply)=>{
 const perms=await backupPerms(req);
 req.backupPerms=perms;
 const ok=kind==='restore'?perms.canRestore:perms.canBackup;
 if(!ok)return fail(reply,403,'FORBIDDEN',
  kind==='restore'
   ?'Backup restore permission required — ask Admin'
   :'Backup permission required — ask Admin');};}
function safeDbName(){
 const name=String(cfg.db.database||'');
 if(!/^[A-Za-z0-9_$-]+$/.test(name))
  throw new HttpError(500,'BACKUP_CONFIG',
   'Database backup is not configured correctly on the server');
 return name;}
function backupFilename(now=new Date()){
 const pad=n=>String(n).padStart(2,'0');
 return `amardokan360-backup-${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.sql`;}
const childEnv=()=>({...process.env,MYSQL_PWD:cfg.db.password||''});
const connArgs=()=>['--host='+cfg.db.host,'--port='+cfg.db.port,
 '--user='+cfg.db.user,'--default-character-set=utf8mb4'];
/* Single-database dump (no CREATE DATABASE/USE in the file, so restore
   can only write into this app's own database). --single-transaction
   keeps POS sales running during backup; --no-tablespaces avoids
   needing PROCESS privilege on shared cPanel hosting. */
const dumpArgs=()=>[ ...connArgs(),'--single-transaction','--quick',
 '--no-tablespaces','--hex-blob','--skip-comments',safeDbName()];
const mysqlArgs=()=>[ ...connArgs(),safeDbName()];
function binaryAvailable(bin){
 return new Promise(resolve=>{
  execFile(bin,['--version'],{timeout:3000,env:childEnv()},
   err=>resolve(!err));});}
/* Restore file gate. A backup made by the download above passes; a
   file that tries to create/drop databases or users, grant rights,
   read/write server files, or switch database is rejected whole —
   nothing is executed. DEFINER clauses (host-specific account names
   from another server) are stripped so views/triggers restore here. */
function validateRestoreSql(sql){
 if(typeof sql!=='string'||!sql.trim())
  throw bad('Backup file is empty — choose a valid .sql backup file');
 if(Buffer.byteLength(sql,'utf8')>cfg.backup.maxRestoreBytes)
  throw new HttpError(413,'BACKUP_TOO_LARGE',
   'Backup file is too large for restore on this server');
 if(!/CREATE TABLE|INSERT INTO/i.test(sql))
  throw bad('This does not look like an AmarDokan360 database backup (.sql) file');
 const banned=[
  [/\bDROP\s+DATABASE\b/i,'drop a database'],
  [/\bCREATE\s+DATABASE\b/i,'create a database'],
  [/^\s*USE\s+`?[A-Za-z0-9_$-]+`?\s*;/im,'switch to another database'],
  [/\bGRANT\b[^;]*\bON\b/i,'grant database rights'],
  [/\b(CREATE|ALTER|DROP)\s+USER\b/i,'change database users'],
  [/\bLOAD_FILE\s*\(/i,'read server files'],
  [/\bINTO\s+(OUTFILE|DUMPFILE)\b/i,'write server files'],
  [/\b(sys_exec|sys_eval)\s*\(/i,'run server commands']];
 for(const[re,what]of banned)
  if(re.test(sql))throw bad(
   `Restore blocked: this file tries to ${what}. Only a backup downloaded from AmarDokan360 can be restored.`);
 return sql.replace(/DEFINER=`[^`]*`@`[^`]*`/gi,'')
           .replace(/DEFINER=[A-Za-z0-9_$-]+@[A-Za-z0-9_%.-]+/gi,'');}
function runRestore(sql){
 return new Promise((resolve,reject)=>{
  const child=spawn(cfg.backup.mysqlBin,mysqlArgs(),
   {env:childEnv(),stdio:['pipe','ignore','pipe']});
  let stderr='',settled=false;
  const timer=setTimeout(()=>{child.kill('SIGKILL');
   if(!settled){settled=true;reject(new HttpError(504,'RESTORE_TIMEOUT',
    'Restore took too long and was stopped. Check the database before trying again.'));}},
   cfg.backup.timeoutMs);
  child.stderr.on('data',d=>{if(stderr.length<4096)stderr+=d;});
  child.on('error',e=>{clearTimeout(timer);
   if(!settled){settled=true;reject(new HttpError(500,'RESTORE_UNAVAILABLE',
    e&&e.code==='ENOENT'
     ?'Restore is not available on this server (mysql client not found). Ask the hosting provider or Admin.'
     :'Restore could not start on this server. Nothing was changed.'));}});
  child.on('close',code=>{clearTimeout(timer);if(settled)return;settled=true;
   if(code===0)return resolve(true);
   reject(new HttpError(400,'RESTORE_FAILED',
    'Restore failed — the backup file could not be applied. '+
    'The database may be partly restored; download a fresh backup check and ask Admin before retrying.'));});
  child.stdin.on('error',()=>{});
  child.stdin.end(sql);});}
async function backupStatus(req){
 const perms=req.backupPerms||await backupPerms(req);
 const[downloadOk,restoreOk]=perms.canBackup||perms.canRestore
  ?await Promise.all([binaryAvailable(cfg.backup.mysqldumpBin),
     binaryAvailable(cfg.backup.mysqlBin)])
  :[false,false];
 return{can_backup:perms.canBackup,can_restore:perms.canRestore,
  download_available:!!(perms.canBackup&&downloadOk),
  restore_available:!!(perms.canRestore&&restoreOk),
  max_restore_bytes:cfg.backup.maxRestoreBytes,
  restore_confirm_word:'RESTORE'};}
async function backupDownload(req,reply){
 if(backupBusy)throw new HttpError(409,'BACKUP_BUSY',
  'Another backup or restore is running — wait for it to finish');
 backupBusy=true;
 const filename=backupFilename();
 let child;
 try{child=spawn(cfg.backup.mysqldumpBin,dumpArgs(),
   {env:childEnv(),stdio:['ignore','pipe','pipe']});}
 catch{backupBusy=false;
  throw new HttpError(500,'BACKUP_UNAVAILABLE',
   'Backup is not available on this server. Nothing was changed.');}
 let stderr='';
 child.stderr.on('data',d=>{if(stderr.length<4096)stderr+=d;});
 /* Wait for the first bytes (or an early failure) before sending
    download headers, so a missing mysqldump / bad DB login returns a
    clear English JSON error instead of a broken empty .sql file. */
 const first=await new Promise(resolve=>{
  let done=false;const finish=v=>{if(!done){done=true;resolve(v);}};
  const timer=setTimeout(()=>finish({error:'timeout'}),30000);
  child.once('error',e=>{clearTimeout(timer);finish({error:e});});
  child.stdout.once('data',chunk=>{clearTimeout(timer);finish({chunk});});
  child.once('close',code=>{clearTimeout(timer);
   finish({error:new Error('mysqldump exited '+code)});});});
 if(first.error){backupBusy=false;
  try{child.kill('SIGKILL');}catch{}
  req.log.error({backupError:String(first.error&&first.error.message||first.error),
   stderr:stderr.slice(0,500)},'database backup failed to start');
  throw new HttpError(500,'BACKUP_FAILED',
   first.error&&first.error.code==='ENOENT'
    ?'Backup is not available on this server (mysqldump not found). Ask the hosting provider or Admin.'
    :'Backup could not be created. Check the database connection and try again.');}
 const out=new PassThrough();
 out.write(first.chunk);child.stdout.pipe(out);
 const killer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},
  cfg.backup.timeoutMs);
 child.once('close',code=>{clearTimeout(killer);backupBusy=false;
  if(code!==0)req.log.error({code,stderr:stderr.slice(0,500)},
   'database backup stream ended with error');});
 child.once('error',()=>{clearTimeout(killer);backupBusy=false;});
 await audit(req,'Database Backup',filename);
 reply.header('Content-Type','application/sql; charset=utf-8');
 reply.header('Content-Disposition',`attachment; filename="${filename}"`);
 reply.header('Cache-Control','no-store');
 return reply.send(out);}
async function backupRestore(req){
 if(backupBusy)throw new HttpError(409,'BACKUP_BUSY',
  'Another backup or restore is running — wait for it to finish');
 const body=req.body;
 const sql=typeof body==='string'?body:(body&&body.sql);
 const confirm=typeof body==='object'&&body?body.confirm
  :req.headers['x-restore-confirm'];
 const password=typeof body==='object'&&body?body.password
  :req.headers['x-restore-password'];
 if(String(confirm||'')!=='RESTORE')
  throw bad('Restore confirmation required — type RESTORE to confirm. Nothing was changed.');
 if(!password)
  throw bad('Enter your password to restore the database. Nothing was changed.');
 const me=await one('SELECT password_hash FROM users WHERE id=?',[req.user.id]);
 if(!me||!await checkPassword(String(password),me.password_hash))
  throw forbidden('Wrong password — restore cancelled. Nothing was changed.');
 const cleanSql=validateRestoreSql(sql);
 backupBusy=true;
 try{
  await audit(req,'Database Restore Started',
   `${Buffer.byteLength(cleanSql,'utf8')} bytes`);
  await runRestore(cleanSql);
  /* Audit again after restore: the pre-restore row was overwritten by
     the restored data, this row lands in the restored database. */
  await audit(req,'Database Restore','Completed');
  return{ok:true,message:'Database restored successfully. Please login again.'};
 }finally{backupBusy=false;}}

module.exports=async app=>{app.addHook('preHandler',requireAuth);
 app.get('/system/metrics',{preHandler:adminOnly,
  config:{rateLimit:{max:180,timeWindow:'1 minute'}}},async()=>metrics());
 app.get('/system/backup/status',async req=>backupStatus(req));
 app.get('/system/backup/download',
  {preHandler:requireBackup('download'),
   config:{rateLimit:{max:10,timeWindow:'1 hour'}}},backupDownload);
 app.get('/system/backup',
  {preHandler:requireBackup('download'),
   config:{rateLimit:{max:10,timeWindow:'1 hour'}}},backupDownload);
 app.post('/system/backup/restore',
  {preHandler:requireBackup('restore'),
   config:{rateLimit:{max:5,timeWindow:'1 hour'}}},backupRestore);
 app.post('/system/restore',
  {preHandler:requireBackup('restore'),
   config:{rateLimit:{max:5,timeWindow:'1 hour'}}},backupRestore);};
module.exports._test={cpuSample,homeDisk,parseLveList,parseCpuMax,parseUapi,parseHumanBytes,toBytes,parseBandwidthQuery,parseStatsBandwidth,processCount,metrics,hosterInfo,backupFilename,validateRestoreSql,dumpArgs,mysqlArgs,backupActionsAllowed};
