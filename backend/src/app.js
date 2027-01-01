'use strict';
require('dotenv').config();
const Fastify=require('fastify');
const fs=require('fs');const path=require('path');
const cfg=require('./config');const {pingDb}=require('./db');const migState=require('./migrate').state;
const {HttpError}=require('./helpers');
function buildApp(opts={}){
 const app=Fastify({logger:opts.logger??{level:process.env.LOG_LEVEL||'info',
   redact:['req.headers.authorization','req.headers.cookie','req.headers["x-restore-password"]','req.body.password','req.body.current_password','req.body.new_password','req.body.sql']},
  trustProxy:cfg.trustProxy,bodyLimit:3*1024*1024, // logo data-url headroom
  connectionTimeout:30000,keepAliveTimeout:65000,requestTimeout:30000,
  ajv:{customOptions:{removeAdditional:false,coerceTypes:'array'}}});
 // HTTP -> HTTPS: only when the proxy/Apache explicitly says the
 // original request was http (x-forwarded-proto). Behind Passenger the
 // socket is always local http, so req.protocol alone would loop.
 // The docroot .htaccess block installed by deploy/cpanel-deploy.sh is
 // the primary redirect; this covers proxies that pass the header.
 // AutoSSL challenges (/.well-known/) and localhost stay untouched.
 app.addHook('onRequest',async(req,reply)=>{
  if(process.env.FORCE_HTTPS==='0')return;
  const proto=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase();
  if(proto!=='http')return;
  const host=String(req.headers.host||'').trim();
  if(!/^[a-z0-9.-]+(:\d+)?$/i.test(host))return;
  if(/^(localhost|127\.|::1|\[::1\])/i.test(host))return;
  if(req.url.startsWith('/.well-known/'))return;
  const target='https://'+host.replace(/:80$/i,'')+req.url;
  return reply.code(req.method==='GET'||req.method==='HEAD'?301:308)
   .header('Location',target).send();});
 // Browsers send Content-Type: application/json even on body-less DELETEs;
 // Fastify's default parser rejects the empty body (FST_ERR_CTP_EMPTY_JSON_BODY)
 // and the client saw a generic "Something went wrong". Treat empty as {}.
 app.addContentTypeParser('application/json',{parseAs:'string'},(req,body,done)=>{
  if(!body||!String(body).trim())return done(null,{});
  try{done(null,JSON.parse(body));}
  catch{const e=new Error('Invalid JSON in request body');e.statusCode=400;
   e.code='INVALID_JSON';done(e);}});
 // Database restore upload (Settings > Backup): raw .sql body, larger
 // cap than normal JSON, still bounded by BACKUP_MAX_RESTORE_BYTES.
 // Only the restore route reads a string body; every other route keeps
 // expecting JSON objects, so this cannot widen normal writes.
 for(const ct of['application/sql','text/plain','application/octet-stream'])
  app.addContentTypeParser(ct,{parseAs:'string',
   bodyLimit:cfg.backup.maxRestoreBytes},(req,body,done)=>done(null,body||''));
 // CSP header mirrors the meta CSP in index.html (meta cannot set
 // frame-ancestors). Inline script/style stay allowed: the single-file
 // frontend uses inline handlers; object/base/form/frame are locked.
 app.register(require('@fastify/helmet'),{
  contentSecurityPolicy:{useDefaults:false,directives:{
   defaultSrc:["'self'"],baseUri:["'self'"],objectSrc:["'none'"],
   frameSrc:["'none'"],frameAncestors:["'self'"],formAction:["'self'"],
   scriptSrc:["'self'","'unsafe-inline'",'https://cdn.jsdelivr.net'],
   styleSrc:["'self'","'unsafe-inline'",'https://fonts.googleapis.com'],
   fontSrc:["'self'",'https://fonts.gstatic.com','data:'],
   imgSrc:["'self'",'data:','blob:'],mediaSrc:["'self'",'blob:'],
   connectSrc:["'self'"],workerSrc:["'self'",'blob:'],
   manifestSrc:["'self'"]}},
  crossOriginResourcePolicy:{policy:'same-site'}});
 app.register(require('@fastify/cors'),{
  origin:(origin,cb)=>{
   if(!origin||cfg.corsOrigins.includes(origin))return cb(null,true);
   return cb(null,false);}, // deny cleanly, no 500/error leak
  methods:['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
  allowedHeaders:['Content-Type','Authorization','X-CSRF-Token'],credentials:true,maxAge:86400});
 app.register(require('@fastify/compress'),{global:true,threshold:1024,encodings:['gzip','deflate']});
 app.register(require('@fastify/rate-limit'),{global:true,max:600,timeWindow:'1 minute',
  // Per authenticated user, never shared shop IP: the global limiter
  // runs before route auth, so verify the Bearer JWT here for the
  // bucket key only (route auth still enforces access). Static assets
  // and health are excluded; unauthenticated calls fall back to IP.
  allowList:req=>!String(req.url||'').startsWith('/api/'),
  keyGenerator:req=>{
   const h=String(req.headers.authorization||'');
   if(h.startsWith('Bearer ')){
    try{const {verifyToken}=require('./auth');
     const payload=verifyToken(h.slice(7));
     if(payload&&payload.sub)return `u${payload.sub}`;}catch{}}
   return req.ip;},
  // statusCode is required: the builder result is thrown, and without
  // it the error handler turned every rate-limit hit into a 500.
  errorResponseBuilder:()=>({statusCode:429,error:{code:'RATE_LIMIT',message:'Too many requests, slow down'}})});
 // Routes inside after(): plugin hooks (compress/rate-limit) must load
 // first, otherwise onSend compression never attaches to the routes.
 app.after(()=>{
 app.addHook('onSend',async(req,reply)=>{
  // API/health never cached; static assets keep serveStatic cache headers
  // so browsers stop re-downloading the ~700KB app on every page load.
  if(req.url.startsWith('/api/')||req.url.startsWith('/health'))
   reply.header('Cache-Control','no-store');
  reply.header('X-Content-Type-Options','nosniff');});
 app.setErrorHandler((err,req,reply)=>{
  if(err.validation)return reply.code(400)
   .send({error:{code:'VALIDATION',message:err.message}});
  if(err instanceof HttpError)return reply.code(err.status)
   .send({error:{code:err.code,message:err.message,...(err.details?{details:err.details}:{})}});
  if(err.code==='ER_DUP_ENTRY')return reply.code(409)
   .send({error:{code:'DUPLICATE',message:'Already exists'}});
  // FK guard (delete of a record still used elsewhere) is a user-facing
  // reason, never a generic database/server error.
  if(err.code==='ER_ROW_IS_REFERENCED_2'||err.code==='ER_ROW_IS_REFERENCED'||
     err.code==='ER_NO_REFERENCED_ROW_2'||err.code==='ER_NO_REFERENCED_ROW')
   return reply.code(409).send({error:{code:'IN_USE',
    message:'This record is used in other data — it cannot be deleted. Set it Inactive instead.'}});
  if(err.code&&String(err.code).startsWith('ER_')){
   req.log.error(err);
   // Module/schema errors (missing table/column after partial deploy)
   // isolate to that module — never whole-app API DOWN. Only real
   // connection loss is API DOWN.
   const conn=['ER_ACCESS_DENIED_ERROR','ER_CON_COUNT_ERROR','ER_HOST_IS_BLOCKED',
    'ER_SERVER_SHUTDOWN','ER_NET_READ_ERROR','ER_NET_WRITE_ERROR'];
   if(!conn.includes(err.code)){
    const msg=String(err.sqlMessage||err.message||'');
    const tbl=msg.match(/Table '[^']*\.([A-Za-z0-9_]+)' doesn't exist/);
    const col=msg.match(/Unknown column '([A-Za-z0-9_.]+)'/);
    return reply.code(500).send({error:{code:'MODULE_ERROR',
     message:'This module data could not be loaded from the database'+
      (tbl?` (missing table: ${tbl[1]})`:col?` (missing column: ${col[1]})`:'')+
      '. Other modules keep working; press Retry.'}});}
   return reply.code(503).send({error:{code:'DATABASE',message:'API DOWN — no server connection.'}});}
  if(err.code==='INVALID_JSON'||String(err.code||'').startsWith('FST_ERR_CTP'))
   return reply.code(400)
    .send({error:{code:'VALIDATION',message:'Invalid request body — please try again'}});
  if(err.statusCode===429)return reply.code(429)
   .send({error:{code:'RATE_LIMIT',message:'Too many requests, slow down'}});
  req.log.error(err);
  return reply.code(err.statusCode||500)
   .send({error:{code:'SERVER_ERROR',message:'Something went wrong'}});});
 app.setNotFoundHandler((req,reply)=>reply.code(404)
  .send({error:{code:'NOT_FOUND',message:'Route not found'}}));
 let healthCache={at:0,db:false},healthInFlight=null;
 const cachedPing=()=>{const now=Date.now();
  if(now-healthCache.at<5000)return Promise.resolve(healthCache.db);
  if(!healthInFlight)healthInFlight=pingDb().then(db=>{
   healthCache={at:Date.now(),db};healthInFlight=null;return db;});
  return healthInFlight;};
 const health=async()=>({ok:!migState.failed,db:!migState.failed&&await cachedPing(),
  migration:migState.failed?'failed':(migState.done?'ok':'pending'),
  service:'AmarDokan360 API',database:'MariaDB'});
 app.get('/health',health);app.get('/api/health',health);
 app.addHook('onRequest',async(req,reply)=>{ // fail safe: no writes on broken schema
  if(migState.failed&&req.url.startsWith('/api/')&&!req.url.startsWith('/api/health'))
   return reply.code(503).send({error:{code:'API_DOWN',message:'API DOWN — no server connection.'}});});
 for(const r of['auth','branches','users','products','customers','sales','accounts','dashboard','reports','report-rows','bootstrap','system','modules'])
  app.register(require(`./routes/${r}`),{prefix:'/api'});

 // Static frontend (same origin): public/ beside app root or backend/
 const pubDirs=[process.env.PUBLIC_DIR,path.join(__dirname,'../../public'),path.join(__dirname,'../public')].filter(Boolean);
 const pubDir=pubDirs.find(d=>fs.existsSync(path.join(d,'index.html')));
 const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.svg':'image/svg+xml','.ico':'image/x-icon','.webp':'image/webp','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8'};
 function serveStatic(req,reply){
  if(!pubDir)return reply.code(404).send({error:{code:'NOT_FOUND',message:'Route not found'}});
  let urlPath;try{urlPath=decodeURIComponent((req.raw.url||'/').split('?')[0]);}
  catch{return reply.code(400).send('Bad request');}
  if(urlPath.startsWith('/api/')||urlPath==='/health')return reply.code(404).send({error:{code:'NOT_FOUND',message:'Route not found'}});
  if(urlPath==='/')urlPath='/index.html';
  const root=path.normalize(pubDir);
  const file=path.normalize(path.join(root,urlPath));
  // Boundary check with separator: a sibling folder sharing the prefix
  // (public-evil/) must not pass as inside public/.
  if(file!==root&&!file.startsWith(root+path.sep))
   return reply.code(403).send('Forbidden');
  let st=null;try{st=fs.statSync(file);}catch{}
  const target=st&&st.isFile()?file:path.join(pubDir,'index.html');
  if(target!==file)try{st=fs.statSync(target);}catch{st=null;}
  const ext=path.extname(target).toLowerCase();
  reply.header('Content-Type',MIME[ext]||'application/octet-stream');
  const versioned=(req.raw.url||'').includes('?v=');
  reply.header('Cache-Control',versioned?'public, max-age=31536000, immutable':(ext==='.html'||ext==='.js')?'no-cache':'public, max-age=86400');
  if(st){ // cheap 304 revalidation instead of re-sending the whole file
   const etag='"'+st.size.toString(16)+'-'+Math.floor(st.mtimeMs).toString(16)+'"';
   reply.header('ETag',etag);
   reply.header('Last-Modified',st.mtime.toUTCString());
   const inm=req.headers['if-none-match'];
   if(inm&&(inm===etag||inm==='*'))return reply.code(304).send();
   const ims=req.headers['if-modified-since'];
   if(!inm&&ims&&Math.floor(st.mtimeMs/1000)<=Math.floor(Date.parse(ims)/1000))
    return reply.code(304).send();
   /* no Content-Length: @fastify/compress skips payloads that carry one */}
  return reply.send(fs.createReadStream(target));}
 app.get('/*',serveStatic);
 });
 return app;}
module.exports={buildApp};
