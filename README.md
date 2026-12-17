# AmarDokan360

AmarDokan360 — multi-branch shop / ERP automation software demo.

Single-file frontend (`index.html`): Dashboard, POS Invoice, Accounts, CRM, Product, Purchase, Staff, SMS, Settings, branch-wise stock & discount, granular user permissions, activity logs and dark mode.

## Demo flow

Real-life flow to show a client: **New Product** → scan the product QR/barcode with the camera button (or type the code manually) → name, price, select shop(s), stock quantity → **Save** → product list **POS Sale** button (or Invoice → New Invoice) → scan / type / pick from the dropdown → payment → **Save + POS Print**. Stock deducts from that branch and the invoice appears in the invoice list and dashboard.

- **Owner Admin:** `admin` — one ID for **All Branches**, or select any single branch from the header. Dashboard, POS, invoice, stock, accounts, users, reports and logs follow the selected branch.
- **Manager:** `manager001` — locked to **Shop A**.
- **Staff:** `user001` — locked to **Shop B** with limited permissions.
- Password is not checked in this frontend demo.
- **Branches:** Settings → Shop / Branch — add/edit branches, view branch sales, stock, due and users, open a branch or start a POS sale for that branch.
- **Users:** Settings → User — when creating a Manager/Staff user, select which shop/branch they belong to. They can only see and work in that branch. Admin always has All Branches access.
- **New Product:** select one shop, several shops, or **All Shops** in the shop picker, with a separate stock quantity per selected shop.
- **Multi Shop Discount:** search a product (dropdown list appears), select the shops, enter one discount — the same discount is applied to all selected shops in one save. Multi Shop Stock Update uses the same shop picker.
- **POS scanner:** Invoice → New Invoice. A USB barcode scanner adds the product as soon as it scans; scanning again increases quantity. **Camera Scan** opens the device camera for continuous barcode scanning. Branch stock and branch discount price are applied automatically, and overselling beyond branch stock is blocked.
- Demo barcodes: `1006` Pran Chips (৳10, branch discount ৳2 → ৳8), `1001` Demo T-Shirt, `1005` Demo Cap.
- Unknown barcode: Admin/Manager can quick-add the product with branch stock, and it is added straight to the POS cart.
- Save Sale / Save + POS Print, bill discount, VAT, transport, payment, due and change are included.

## Run the demo

Open `index.html` in a browser, or deploy as a static site (GitHub Pages / Vercel).

Camera scanning requires a secure context (HTTPS or localhost) and camera permission. USB POS scanners work as keyboard input on the POS page.

Demo changes are saved in the browser's local storage on that device, so they survive reload. Use **Reset Demo Data** from the user menu to restore the original demo data.

Frontend demo only — backend and database are required for permanent, multi-device production data.

## Frontend status

All 76 routes across Dashboard, Accounts, Invoice, CRM, Product, Purchase, Staff, SMS, Settings and Logs were audited as Admin, Manager and Staff: page rendering, button actions, form submissions, row edit/delete actions, POS sale/purchase stock movement, returns, branch/user locking, reports, barcode labels, calculator, login/logout and print flow. UI messages are in standard English, the UI defaults to light (white) mode, and a POS sale opens the thermal receipt with the print dialog automatically.

Known frontend-demo limits (to be completed with the backend): passwords are not verified, SMS sending, software download/upload, tutorial videos and subscription payment are demo placeholders, and data is stored per-browser in local storage instead of a shared database.
