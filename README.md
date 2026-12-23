# AmarDokan360 — Production App

Multi-branch supershop software. Branch/POS count flexible (nothing hardcoded).
Stack: React (Vite) frontend + **Node.js (Fastify) backend + MariaDB only**.

> The live single-file demo stays separate in `../amardokan360` — this folder
> is the production build and does not touch the demo.

## Structure

```
amardokan360-app/
├── frontend/          Vite + React app
├── backend/           Fastify API (src/app.js, src/routes/*, test/)
└── database/
    ├── schema.sql     MariaDB 10.6+ schema (InnoDB, utf8mb4, FKs, composite indexes)
    ├── seed.sql       demo branches/products/accounts/settings
    └── migrations/    existing-DB upgrades
```

## Run

### 1. MariaDB

```bash
mariadb -u root -p < database/schema.sql
mariadb -u root -p amardokan360 < database/seed.sql
mariadb -u root -p -e "CREATE USER 'amardokan'@'localhost' IDENTIFIED BY 'strong-password';
  GRANT SELECT,INSERT,UPDATE,DELETE ON amardokan360.* TO 'amardokan'@'localhost';
  FLUSH PRIVILEGES;"
```

Existing Phase-1 DB: run `database/migrations/2026-12-19-backend-v2.sql`,
then `database/schema.sql` again (creates only missing tables).

Recommended MariaDB tuning (my.cnf): `innodb_buffer_pool_size` = 50–70% RAM,
`max_connections` ≥ pool size × app instances + 20, `innodb_flush_log_at_trx_commit=1`
(keep for money safety), slow query log on in staging.

### 2. Backend

```bash
cd backend
cp .env.example .env   # DB_* + JWT_SECRET (32+ random chars) + CORS_ORIGIN
npm install
npm run seed:users     # demo users (local only) — or SEED_DEMO=0 +
                       # ADMIN_USERNAME/ADMIN_PASSWORD for production
npm start              # API :4000, GET /health
npm test               # unit tests
npm run test:integration   # needs MariaDB with schema+seed+seed:users
```

### 3. Frontend

```bash
cd frontend && npm install && npm run dev   # :5173, proxies /api to :4000
```

Demo logins exist only with explicit `SEED_DEMO=1` / `seed:users`
(local/demo): `admin/admin123` (all branches), `manager1/manager123`
(Branch 1), `staff1/staff123` (Branch 2). Production fresh install:
`SEED_DEMO=0` + `ADMIN_PASSWORD` creates only the first Admin
(+ Main Branch + Cash account); no demo users are created.
Demo barcode **1006** Pran Chips ৳10 − ৳2 discount = ৳8.

## Backend API (all under `/api`, Bearer JWT)

- **Auth**: `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`,
  `POST /auth/change-password`
- **Admin Panel (admin-only)**: `GET/POST/PUT/DELETE /branches`,
  `GET/POST/PUT/DELETE /users`, `POST /users/:id/reset-password`,
  `GET /admin/permissions/catalog` — granular page permissions
  (view/create/edit/delete/print, same pages as demo), multi-branch access,
  manager/staff presets
- **Products**: CRUD, `GET /products/barcode/:code`, `PUT /products/:id/stock`
  (set/add restock + history), damage, groups/units, stock warning,
  barcode history, stock/discount update reports (datewise + userwise)
- **POS/Sales**: `POST /sales` (completed/draft, one transaction),
  `GET /invoices` (search/filter/pagination), view, return, partial
  return/exchange, delete/recycle/restore, drafts, `POST /collections`
- **Customers/Suppliers**: CRUD, groups, individual report, customer due report
- **Purchase/Accounts**: purchases, supplier payments, accounts, expenses,
  transfers, statement (opening → running → closing from single cash ledger)
- **Reports**: dashboard (date range), sales, profit, product/group-wise,
  sales return, stock (opening/purchase/sale/damage/closing), branch sales,
  monthly sales, daily closing, global search
- **Settings**: business settings, logo (validated image), loyalty points,
  activity logs

## Security

- bcrypt (cost 12) passwords, timing-safe unknown-user handling, login
  lockout (5 fails → 5 min) + IP rate limit (100 logins/5 min per IP, so
  many POS terminals on one shop IP can sign in), generic error messages
- JWT HS256 with issuer/audience/expiry + `token_version` revocation;
  live user/branch/permission load per request — deactivation, permission
  or password change applies immediately
- Server-side RBAC + granular permissions + branch-lock on every route;
  Admin Panel admin-only; last-admin/self-demote guards
- Helmet headers, CORS exact-origin allowlist, global + login rate limits,
  JSON-schema validation, body size limit, no-store cache headers,
  log redaction of passwords/tokens
- SQL injection: prepared statements everywhere (`execute()`), LIKE escaping;
  stored-text sanitization; logo upload type/size validation
- Env secrets only; app refuses to start with weak/missing `JWT_SECRET`
  in every environment (explicit `NODE_ENV=test` gets an ephemeral random
  secret); production also requires `DB_PASSWORD`;
  DB app user needs only DML grants; audit log for admin/money actions

## Optimization (fast scan / billing / search)

- MariaDB InnoDB, composite indexes matched to queries (branch+status+date,
  barcode unique, mobile, customer/supplier due), FULLTEXT product name
- Tuned connection pool (default 20, bounded queue, keep-alive, query timeout),
  server-side prepared statements, pagination caps, compression
- POS sale = one short transaction, stock rows locked in product-id order
  (deadlock-safe), prices/discounts read from DB, integer-paisa money math
- Single cash ledger + transactional due/stock sync: dashboard, statement,
  closing, due and reports always agree; discount can never take final
  price below purchase price (enforced server-side everywhere)

## Verified 2026-12-19 (local MariaDB 10.11)

- Unit tests 5/5; integration tests **33/33** (auth, lockout, branch-lock,
  permission block, barcode, POS sale/stock/discount/oversell, due+collection,
  return, admin branch/user/permission, purchase/supplier due, expense,
  statement, dashboard, reports, logs)
- **15 concurrent POS sales: all succeed in 105 ms**, stock exact
- Latency (inject, local): barcode/dashboard/products/invoices median 1–2 ms

## Deploy needs

- Node.js 20+ host (VPS or cPanel Setup Node.js App) + MariaDB 10.6+
  (same server or low-latency BDIX/Singapore), HTTPS in front
  (set `TRUST_PROXY=1` behind a trusted reverse proxy)
- Real `.env` secrets, change demo passwords, set exact `CORS_ORIGIN`,
  daily MariaDB backup (`mariadb-dump` cron) + restore test
- Frontend wiring to the new endpoints beyond Phase-1 pages is the next step;
  demo `index.html` is untouched by backend work

## Frontend ↔ Backend connection (2026-12-19)

The approved single-file demo UI is the frontend (`frontend/public/app.html`,
regenerated from the demo by `frontend/scripts/sync-demo.mjs` on every
dev/build; production `dist/index.html` is that UI). `frontend/public/api-client.js`
is the API layer, `frontend/public/config.js` sets the API base URL
(empty = same origin `/api`; a separate API host can only be set in the
deployed `config.js` `apiBase` — there is no `?api=`/localStorage override,
so a crafted link cannot redirect logins to another server).

- LIVE badge (bottom-right) = Node/MariaDB connected; amber DEMO MODE =
  API offline, localStorage demo data, nothing is lost silently.
- Login verifies against the API (bcrypt/JWT); one `GET /api/bootstrap`
  loads branches/users/products/customers/suppliers/accounts/invoices/
  purchases/collections/expenses/drafts/settings/dashboard.
- POS/purchase save is optimistic (receipt prints instantly) and syncs to
  `POST /api/sales|purchases` behind it; stock/discount, collection,
  expense, supplier payment, transfer, CRUD, Admin Panel branch/user/
  permission, return/delete/restore, due payment, settings/loyalty all
  sync via diff-sync, then a debounced bootstrap refresh.
- Products/barcodes are cached locally after bootstrap, so scan/search
  stays instant; reports render from synced state (API report endpoints
  also exist under `/api/reports/*`).
- Known limit: editing an existing invoice is local-only (no API update
  endpoint yet); the UI says so.

Deploy: serve `frontend/dist` + backend behind one HTTPS origin (reverse
proxy `/api` to Node :4000), or set `config.js` apiBase and add the
frontend origin to backend `CORS_ORIGIN`. Change demo passwords, set real
`JWT_SECRET`/DB credentials in backend `.env`.
