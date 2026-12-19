'use strict';
const {buildApp}=require('./app');const cfg=require('./config');
const {pingDb,pool}=require('./db');const {migrate}=require('./migrate');
const app=buildApp();
async function start(){
 await migrate(app.log); // auto-migration before listen; failure = API DOWN 503
 await app.listen({port:cfg.port,host:cfg.host});
 if(!(await pingDb()))
  app.log.warn('MariaDB not reachable yet — check .env. API stays up; /health reports db:false.');
 const shutdown=async sig=>{app.log.info(`${sig} received, shutting down`);
  try{await app.close();await pool.end();}finally{process.exit(0);}};
 process.on('SIGTERM',()=>shutdown('SIGTERM'));
 process.on('SIGINT',()=>shutdown('SIGINT'));}
start().catch(err=>{app.log.error(err);process.exit(1);});
