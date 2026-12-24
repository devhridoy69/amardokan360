'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('fs');const path=require('path');
process.env.JWT_SECRET=process.env.JWT_SECRET||'test-secret-at-least-32-characters-long';
const {_test}=require('../src/routes/system');
const {pool}=require('../src/db');
test.after(async()=>{await pool.end();});
const MB=1024*1024,KB=1024;

test('pmem bytes shape: 38.28 MB / 1 GB = 3.74% (not 1024 TB)',()=>{
 const out=_test.parseUapi([
  {id:'pmem',usage:Math.round(38.28*MB),maximum:1024*MB},
  {id:'nproc',usage:12,maximum:100},
  {id:'ep',usage:3,maximum:20},
  {id:'iops',usage:40,maximum:1024},
  {id:'io',usage:512*KB,maximum:1024*KB},
  {id:'cpu',usage:25,maximum:100}],null,null);
 assert.ok(Math.abs(out.physicalMemory.used/MB-38.28)<0.01);
 assert.strictEqual(out.physicalMemory.limit,1024*MB);
 assert.strictEqual(out.physicalMemory.percent,3.74);
 assert.deepStrictEqual([out.processes.used,out.processes.limit,out.processes.percent],[12,100,12]);
 assert.deepStrictEqual([out.entryProcesses.used,out.entryProcesses.limit],[3,20]);
 assert.deepStrictEqual([out.iops.used,out.iops.limit],[40,1024]);
 assert.strictEqual(out.io.used,512*KB);assert.strictEqual(out.io.limit,1024*KB);
 assert.strictEqual(out.io.percent,50);
 assert.deepStrictEqual([out.cpu.used,out.cpu.limit,out.cpu.percent],[25,100,25]);
});

test('pmem/io MB+KB number shapes and human strings still parse',()=>{
 const out=_test.parseUapi([
  {id:'pmem',usage:38.28,maximum:1024},
  {id:'io',usage:512,maximum:1024}],null,null);
 assert.ok(Math.abs(out.physicalMemory.used/MB-38.28)<0.01);
 assert.strictEqual(out.physicalMemory.limit,1024*MB);
 assert.strictEqual(out.io.limit,1024*KB);
 const human=_test.parseUapi([{id:'pmem',usage:'38.28 MB',maximum:'1 GB'},
  {id:'io',usage:'512 KB/s',maximum:'1 MB/s'}],null,null);
 assert.ok(Math.abs(human.physicalMemory.used/MB-38.28)<0.01);
 assert.strictEqual(human.io.limit,1024*KB);
});

test('disk quota MB and bytes shapes',()=>{
 let out=_test.parseUapi(null,[{megabytes_used:2048,megabyte_limit:5120}],null);
 assert.strictEqual(out.disk.used,2048*MB);assert.strictEqual(out.disk.limit,5120*MB);
 assert.strictEqual(out.disk.percent,40);
 out=_test.parseUapi(null,[{used:2048*MB,limit:5120*MB}],null);
 assert.strictEqual(out.disk.used,2048*MB);assert.strictEqual(out.disk.percent,40);
});

test('StatsBar: bandwidth/disk MB, DB disk bytes, counts, unlimited',()=>{
 const stats=[
  {id:'bandwidthusage',_count:'1024',_max:'10240',count:'1 GB',max:'10 GB',units:'MB'},
  {id:'diskusage',_count:'2048',_max:'5120',units:'MB'},
  {id:'mysqldiskusage',_count:String(50*MB),_max:'0',units:'bytes'},
  {id:'postgresdiskusage',_count:String(10*MB),_max:'0',units:'bytes'},
  {id:'cachedlistdiskusage',_count:String(2*MB),_max:'0',units:'bytes'},
  {id:'addondomains',_count:'1',_max:'50'},{id:'subdomains',_count:'2',_max:'0'},
  {id:'parkeddomains',_count:'0',_max:'10'},{id:'mysqldatabases',_count:'1',_max:'25'},
  {id:'postgresqldatabases',_count:'0',_max:'0'},{id:'sqldatabases',_count:'1',_max:'25'},
  {id:'emailaccounts',_count:'3',_max:'100'},{id:'mailinglists',_count:'0',_max:'10'},
  {id:'autoresponders',_count:'1',_max:'0'},{id:'emailforwarders',_count:'2',_max:'0'},
  {id:'emailfilters',_count:'4',_max:'0'},{id:'ftpaccounts',_count:'1',_max:'10'},
  {id:'fileusage',_count:'12345',_max:'250000'}];
 const out=_test.parseUapi(null,null,stats);
 assert.strictEqual(out.bandwidth.used,1024*MB);assert.strictEqual(out.bandwidth.percent,10);
 assert.strictEqual(out.disk.used,2048*MB);
 assert.strictEqual(out.mysqlDisk.used,50*MB);
 assert.strictEqual(out.databaseDisk.used,60*MB);
 assert.strictEqual(out.mailingListDisk.used,2*MB);
 assert.deepStrictEqual([out.addonDomains.used,out.addonDomains.limit],[1,50]);
 assert.strictEqual(out.subdomains.limit,null); /* 0 = unlimited */
 assert.strictEqual(out.mysqlDatabases.used,1);
 assert.strictEqual(out.emailAccounts.used,3);
 assert.strictEqual(out.emailFilters.used,4);
 assert.strictEqual(out.fileUsage.used,12345);
 assert.strictEqual(out.fileUsage.percent,4.94);
});

test('frontend: all cards + 5s single timer, hidden/unmount pause',()=>{
 const js=fs.readFileSync(path.join(__dirname,'../../frontend/public/api-client.js'),'utf8');
 for(const label of['Number of Processes','Entry Processes','Physical Memory Usage',
  'CPU Usage','Disk Usage','Database Disk Usage','Bandwidth','Addon Domains',
  'Subdomains','Aliases / Domains','MySQL Databases','PostgreSQL Databases',
  'Email Accounts','Mailing Lists','Autoresponders','Forwarders','Email Filters',
  'IOPS','I/O Usage'])assert.ok(js.includes(label),label);
 assert.ok(js.includes('metricsTimer=setInterval(metricsTick,5000)'));
 assert.ok(js.includes('if(metricsTimer)clearInterval(metricsTimer)'));
 assert.ok(js.includes('!document.hidden&&location.hash.indexOf("serverinfo")'));
});
