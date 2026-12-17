'use strict';
require('dotenv').config();
const Fastify = require('fastify');
const cors = require('@fastify/cors');
const { pingDb } = require('./db');

const app = Fastify({ logger: true });

app.register(cors, { origin: process.env.CORS_ORIGIN || true });

// Consistent JSON errors everywhere.
app.setErrorHandler((err, request, reply) => {
  if (err.validation) {
    return reply.code(400).send({ error: { code: 'VALIDATION', message: err.message } });
  }
  if (err.code && String(err.code).startsWith('ER_')) {
    request.log.error(err);
    return reply.code(503).send({ error: { code: 'DATABASE', message: 'Database unavailable' } });
  }
  request.log.error(err);
  return reply.code(err.statusCode || 500)
    .send({ error: { code: 'SERVER_ERROR', message: 'Something went wrong' } });
});
app.setNotFoundHandler((request, reply) =>
  reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));

app.get('/health', async () => ({ ok: true, db: await pingDb(), service: 'AmarDokan360 API' }));

app.register(require('./routes/auth'), { prefix: '/api' });
app.register(require('./routes/branches'), { prefix: '/api' });
app.register(require('./routes/users'), { prefix: '/api' });
app.register(require('./routes/products'), { prefix: '/api' });
app.register(require('./routes/sales'), { prefix: '/api' });
app.register(require('./routes/customers'), { prefix: '/api' });
app.register(require('./routes/dashboard'), { prefix: '/api' });

const port = Number(process.env.PORT || 4000);
app.listen({ port, host: '0.0.0.0' })
  .then(async () => {
    app.log.info(`AmarDokan360 API on http://localhost:${port}`);
    if (!(await pingDb())) {
      app.log.warn('MariaDB not reachable yet — check .env and that MariaDB is running. API stays up; /health reports db:false.');
    }
  })
  .catch((err) => { app.log.error(err); process.exit(1); });
