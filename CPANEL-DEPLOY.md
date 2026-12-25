# AmarDokan360 — cPanel Git deploy (trial)

Vercel-style flow on cPanel: push to GitHub → in cPanel Git Version
Control, Pull / Deploy HEAD Commit → `.cpanel.yml` runs
`deploy/cpanel-deploy.sh`, which copies the app into the Node.js
application root `/home/lokman/amardokan360` and signals a Passenger
restart. `.env` and `node_modules` in the app root are never touched.

## One-time setup

1. **Database** (done 2026-12-19): MySQL database
   `lokman_amardokan360`, user `lokman_ad360`, ALL PRIVILEGES.
   Nothing to import: on first start the app auto-migrates —
   fresh DB gets `database/schema.sql`; with `SEED_DEMO=0` (production)
   only Main Branch + Cash account are seeded and the first Admin is
   created from `ADMIN_USERNAME`/`ADMIN_PASSWORD` env (any non-empty
   password allowed — no demo users). Demo data/users seed only with explicit
   `SEED_DEMO=1` (local/demo only). Existing DBs are never re-seeded.
2. **Clone**: cPanel → Git Version Control → Create → clone
   `https://github.com/devhridoy69/amardokan360.git`
   (repo is public; path e.g. `/home/lokman/repositories/amardokan360`).
3. **Node app**: cPanel → Setup Node.js App → Create Application:
   - Node.js version: **22** (20/24 also fine)
   - Application mode: **Production**
   - Application root: **amardokan360**
   - Application URL: **hridoyislam.me**
   - Application startup file: **app.js**
4. **Environment variables** (Node app page, or `.env` in app root —
   see `deploy/env.example`): `NODE_ENV=production`,
   `DB_HOST=127.0.0.1`, `DB_USER=lokman_ad360`, `DB_PASSWORD=<real>`,
   `DB_NAME=lokman_amardokan360`, `JWT_SECRET=<random 32+>`,
   `CORS_ORIGIN=https://hridoyislam.me,https://www.hridoyislam.me`,
   `TRUST_PROXY=1`. Never commit real secrets.
5. **First deploy**: Git Version Control → Manage → Pull or Deploy →
   **Deploy HEAD Commit**. Then in Setup Node.js App click
   **Run NPM Install** once (later deploys reuse the virtualenv and
   install automatically), then **Restart**.
6. **SSL/DNS**: issue a Let's Encrypt certificate and make sure
   hridoyislam.me DNS points at this server, otherwise the live URL
   will not reach the app.
7. **HTTPS redirect**: deploy appends one managed mod_rewrite block to
   the domain document-root `.htaccess` whose `PassengerAppRoot`
   points at this app (Passenger lines preserved, one-time
   `.bak-amardokan360` backup, `/.well-known/` exempt for AutoSSL).
   HTTP then 301-redirects to HTTPS. If no matching docroot is found,
   enable cPanel → Domains → **Force HTTPS Redirect** manually.
   The app also redirects when `x-forwarded-proto: http` is present
   (`FORCE_HTTPS=0` disables only that app-level layer).

## Every update after that

Push to GitHub `main`, then cPanel → Git Version Control → Manage →
Pull or Deploy → **Update from Remote** + **Deploy HEAD Commit**.
**Auto migration:** new module/option = add one file
`database/migrations/YYYY-MM-DD-name.sql` (idempotent:
`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`) and push.
On restart the app runs pending migrations in order, tracks them in
`schema_migrations`, never reruns. If a migration fails the API goes
DOWN (503, frontend shows API DOWN) until fixed — no half-broken writes.
Never edit an applied migration; add a new file. `AUTO_MIGRATE=0` disables.

## What deploy copies

| Repo | App root `/home/lokman/amardokan360` |
|---|---|
| `backend/src` | `src/` |
| `backend/scripts` | `scripts/` |
| `database` | `database/` |
| `frontend/public` | `public/` (`index.html` rebuilt from repo-root `index.html` + API layer) |
| `deploy/app.js` | `app.js` (startup file) |
| `deploy/package.json` (+ lock) | `package.json` (root dependencies) |
| `deploy/env.example` | `.env.example` (`.env` itself preserved) |

Startup/package templates live in `deploy/` on purpose: a
`package.json` at the repo root could disturb the Vercel demo
deployment of the same repo.

## Honest limits

Shared hosting deploy is not as smooth as Vercel: deploys are manual
(Deploy button, no auto webhook on most cPanel plans), npm install can
be slow, and the app shares CPU/RAM with the account. Good enough for
a trial/client delivery; a VPS is the long-term home.
