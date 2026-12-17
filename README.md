# AmarDokan360 — Production App (Phase 1)

Multi-branch supershop software: **3 branches, 15 POS terminals**.
Stack: React (Vite) frontend + Node.js (Fastify) backend + MariaDB.

> The live single-file demo stays separate in `../amardokan360` — this folder
> is the production build and does not touch the demo repo.

## Structure

```
amardokan360-app/
├── frontend/          Vite + React app (light/white theme, responsive)
│   └── src/pages/     Login, Dashboard, PosSale, Products, Invoices, Branches, Users
├── backend/           Fastify API
│   ├── src/routes/    auth, branches, users, products, sales, dashboard
│   └── scripts/       seed-users.js (demo users with bcrypt hashes)
└── database/
    ├── schema.sql     MariaDB schema (InnoDB, utf8mb4, FKs, indexes)
    └── seed.sql       3 branches + sample products/stock
```

## How to run

### 1. Database (MariaDB)

```bash
mysql -u root -p < database/schema.sql
mysql -u root -p amardokan360 < database/seed.sql
# create an app user (example):
mysql -u root -p -e "CREATE USER 'amardokan'@'localhost' IDENTIFIED BY 'your-password';
  GRANT ALL ON amardokan360.* TO 'amardokan'@'localhost'; FLUSH PRIVILEGES;"
```

### 2. Backend

```bash
cd backend
cp .env.example .env      # fill DB_USER / DB_PASSWORD / JWT_SECRET
npm install
npm run seed:users        # creates demo users below
npm run dev               # API on http://localhost:4000  (GET /health)
```

### 3. Frontend

```bash
cd frontend
npm install
npm run dev               # http://localhost:5173 (proxies /api to :4000)
npm run build             # production build in dist/
```

## Demo logins (change before production!)

| Username   | Password    | Role    | Branch        |
|------------|-------------|---------|---------------|
| `admin`    | `admin123`  | Admin   | All Branches  |
| `manager1` | `manager123`| Manager | Branch 1      |
| `staff1`   | `staff123`  | Staff   | Branch 2      |

Demo barcode: **1006** (Pran Chips, MRP ৳10, branch discount ৳2 → POS price ৳8).

## What works in Phase 1

> Verified against a live MariaDB on 2026-12-17 — see [TESTING.md](TESTING.md)
> (26/26 API tests pass, including 15 concurrent POS sales and branch-lock).

- JWT login with bcrypt password hashing; role + branch enforcement on the server
  (admin = all branches, manager/staff locked to their own branch).
- Branches CRUD (admin), Users CRUD with branch select.
- Products CRUD with multi-branch stock + per-branch discount; barcode lookup.
- POS sale: scan/type barcode → cart → save. One DB transaction locks stock,
  rejects oversell, deducts branch stock, writes invoice + items.
  Prices/discounts come from the database, never trusted from the client.
- POS New Invoice page (2026-12-17): whole sale on one screen, no page scroll
  (only the cart table scrolls inside itself); **Save / Save and Print /
  Save as Draft / Total fixed at the bottom**. Saved-customer search/select
  (mobile, previous due, points shown) or walking customer; invoice ID
  read-only (next number from backend, final number fixed at save); sales
  date editable + live time clock. Barcode Machine + Product Name search +
  camera Scan (where the browser supports it); cart with stock, description,
  qty; account, payment method, receive/change, customer note, due
  collection date; full hisab panel (line total, discount ৳/%, transport ৳/%,
  point use 1pt=৳1, previous due, VAT %, total bill, payment, total due).
  Draft saves without stock deduction or points change and is excluded
  from dashboard totals. Existing databases: run
  `database/migrations/2026-12-17-pos-new-invoice.sql`.
- Thermal receipt (80mm, লোকমান সুপার শপ style) opens after sale + print dialog.
  Paper size select (58mm / 80mm / A5 / A4) in the bottom bar and on the
  receipt; saved per POS PC, receipt auto-fits width/font/margins/`@page`
  to the selected size, preview reflects the size.
- Invoice list + view/print, dashboard summary (today sales/receive/expense/balance,
  stock, branch summary).
- Responsive: icon sidebar under 1500px, compact header — no overlap on
  smaller / display-scaled client PCs. Clean placeholders, standard English UI.

## Stubbed / next phases

- Phase 2: purchases, expenses, suppliers, due collection, returns,
  reports, activity log viewer, granular permissions.
  (Customers API + POS picker and camera scan landed with the New Invoice page.)
- Phase 3: SMS, subscription, backup/restore, barcode label printing,
  offline POS queue, deployment (VPS/cPanel Node + MariaDB, HTTPS, kiosk printing).
- Tables for purchases/expenses/customers/activity_logs already exist in the schema.
