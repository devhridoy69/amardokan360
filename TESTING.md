# AmarDokan360 Phase 1 — Live Database Test Report

Date: 2026-12-17
Environment: MariaDB 10.11.14 (local only, 127.0.0.1:3307, data in
`~/workspace/amardokan360-testdb`), Node.js Fastify backend on port 4000.
Schema + seed loaded fresh, `npm run seed:users` run, then API tests over HTTP.

## Result: 26/26 core tests PASS, plus 2 bug reproductions fixed and re-verified

| Test | Result | Numbers from the run |
|---|---|---|
| `GET /health` | PASS | `{"ok":true,"db":true,"service":"AmarDokan360 API"}` |
| Login `admin` / `admin123` | PASS | role=admin, branch=null (all branches) |
| Login `manager1` / `manager123` | PASS | role=manager, branch=1 |
| Login `staff1` / `staff123` | PASS | role=staff, branch=2 |
| Wrong password | PASS | 401 `INVALID_CREDENTIALS` |
| No token | PASS | 401 |
| Barcode `1006` (Branch 1) | PASS | Pran Chips, MRP ৳10, branch discount ৳2, POS price ৳8, stock 100 |
| POS sale, admin, Branch 1: 5 × Pran Chips | PASS | INV-1001, subtotal ৳40, total ৳40, due ৳0, receive ৳100, change ৳60; item rate 10 / discount 2 / price 8 from DB |
| Stock deduction | PASS | Branch 1: 100 → 95; Branch 2 untouched at 80 |
| Oversell attempt (96 vs 95 available) | PASS | 400 `INSUFFICIENT_STOCK`, stock unchanged at 95 |
| Branch-lock: manager1 barcode/sale on Branch 2 | PASS | 403 both |
| Branch-lock: staff1 sale on Branch 1, dashboard Branch 3, view Branch 1 invoice | PASS | 403 all |
| Branch visibility | PASS | manager1 sees [Branch 1] only; admin sees all 3 |
| Manager own-branch sale: 2 × Pran Chips | PASS | INV-1002, total ৳16, Branch 1 stock 95 → 93 |
| Invoice list + view | PASS | INV-1001 listed (৳40, Branch 1); view shows 1 item, qty 5, line total ৳40 |
| Dashboard summary | PASS | today sales ৳56, received ৳56, due ৳0, invoices 2, expenses ৳0, balance ৳56; Branch 1 ৳56/2 invoices, Branches 2–3 ৳0 |
| 10 concurrent sales, same product/branch | PASS | 10/10 created, unique INV-1003…INV-1012, Branch 3 stock 60 → 50 |
| 15 concurrent sales, mixed branches/products (15 POS) | PASS after fix | 15/15 created (was 4/15 before fix — see Bugs) |
| Manager self-promotion to Admin via `PUT /api/users/:id` | PASS after fix | 403 `Manager cannot create Admin` (was 200 + full admin before fix) |
| Frontend production build | PASS | `npm run build` ✓ (170.53 kB JS, gzip 52.72 kB) |
| Changed backend files syntax | PASS | `node --check` on `sales.js`, `users.js` |

## Bugs found and fixed

1. **Concurrent POS sales failed (critical for 15 POS).**
   `backend/src/routes/sales.js` inserted every invoice with the same
   placeholder `invoice_no='PENDING'` before renaming it to `INV-xxxx`.
   `invoice_no` is UNIQUE, so simultaneous sales from different
   branches/products collided: only **4 of 15** parallel sales succeeded,
   the rest returned 503. Fixed with a unique random placeholder
   (`TMP-<hex>`) inside the same transaction. Re-test: **15/15**.
   Also clamped `total_bill` at ৳0 so a bill discount larger than the
   subtotal cannot create a negative bill.
2. **Manager could promote themselves to Admin.**
   `PUT /api/users/:id` in `backend/src/routes/users.js` let a manager edit
   any user (including Admin, including passwords) and set `role='admin'`,
   gaining all-branch access. Fixed: a manager can only edit users in their
   own branch, cannot edit an Admin, and cannot set role to Admin; role/status
   values are validated and missing fields keep their current values.
   Re-test: self-promotion returns 403, role stays manager/Branch 1.

No frontend files were changed. The live demo repo (`../amardokan360`) was
not touched and nothing was pushed to GitHub.

## How to reproduce

```bash
# 1. MariaDB running locally (any 10.6+), then:
mysql -u root -p < database/schema.sql
mysql -u root -p amardokan360 < database/seed.sql
mysql -u root -p -e "CREATE USER 'amardokan'@'127.0.0.1' IDENTIFIED BY '<choose-a-password>';
  GRANT ALL ON amardokan360.* TO 'amardokan'@'127.0.0.1'; FLUSH PRIVILEGES;"

# 2. Backend
cd backend
cp .env.example .env   # set DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/JWT_SECRET
npm install
npm run seed:users
npm start              # http://localhost:4000/health  -> db:true

# 3. Smoke test
curl -s localhost:4000/health
curl -s -X POST localhost:4000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}'
# then GET /api/products/barcode/1006?branch_id=1 with the Bearer token,
# and POST /api/sales {"branch_id":1,"payment":40,"receive":100,
#                      "items":[{"product_id":1,"qty":5}]}  -> INV-1001, total 40
```

Note: the throwaway local test `.env` used for this run was deleted after
testing (it is also covered by `.gitignore`). The test database files remain
in `~/workspace/amardokan360-testdb` with the test sales above; reset by
dropping the `amardokan360` database and reloading schema + seed.

## Still untested

- Browser/UI click-through against the live API (login → POS → receipt print
  dialog, 80mm thermal printing on real hardware).
- Real client data volume / load beyond 15 parallel sales; offline POS queue
  (Phase 3).
- Deployment (VPS/cPanel Node + MariaDB, HTTPS) — Phase 3.
- Phase 2 features (purchases, expenses UI, customers/suppliers, returns,
  reports, camera barcode scan) are stubbed by design.
