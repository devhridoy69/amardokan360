'use strict';
const num=(v,d)=>{const n=Number(v);return Number.isFinite(n)&&n>0?n:d};
const isProd=process.env.NODE_ENV==='production';
const jwtSecret=process.env.JWT_SECRET||'';
if(isProd&&(!jwtSecret||jwtSecret.length<32||/change|dev-only|example/i.test(jwtSecret)))
  throw new Error('JWT_SECRET must be a random value of at least 32 characters in production');
if(isProd&&!process.env.DB_PASSWORD) throw new Error('DB_PASSWORD is required in production');
module.exports={
 isProd, port:num(process.env.PORT,4000), host:process.env.HOST||'0.0.0.0',
 db:{host:process.env.DB_HOST||'127.0.0.1',port:num(process.env.DB_PORT,3306),
  user:process.env.DB_USER||'amardokan',password:process.env.DB_PASSWORD||'',
  database:process.env.DB_NAME||'amardokan360',
  connectionLimit:num(process.env.DB_POOL_SIZE,20),queueLimit:num(process.env.DB_QUEUE_LIMIT,200),
  connectTimeout:num(process.env.DB_CONNECT_TIMEOUT_MS,5000),
  ssl:process.env.DB_SSL==='1'?{rejectUnauthorized:process.env.DB_SSL_REJECT_UNAUTHORIZED!=='0'}:undefined},
 jwtSecret:jwtSecret||'dev-only-local-secret-do-not-use-in-production',
 jwtExpires:process.env.JWT_EXPIRES_IN||'30m',
 refreshDays:num(process.env.REFRESH_DAYS,14),
 corsOrigins:(process.env.CORS_ORIGIN||'http://localhost:5173').split(',').map(s=>s.trim()).filter(Boolean),
 trustProxy:process.env.TRUST_PROXY==='1',
 queryTimeoutMs:num(process.env.DB_QUERY_TIMEOUT_MS,8000),
 loginMaxFails:num(process.env.LOGIN_MAX_FAILS,5),loginLockMinutes:num(process.env.LOGIN_LOCK_MINUTES,5),
 bcryptRounds:Math.min(14,Math.max(10,num(process.env.BCRYPT_ROUNDS,12))),
};
