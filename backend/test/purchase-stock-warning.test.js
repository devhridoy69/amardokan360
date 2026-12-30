"use strict";
/* Purchase stock entry vs Stock Warning source:
   branch purchase must add branch_stock for the selected branch;
   warehouse purchase adds warehouse_stock only (separate by design);
   Stock Warning/POS/stock report read the same branch_stock rows
   (p.shops entries from bootstrap), warning shows real rows only. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const accounts = fs.readFileSync(
  path.join(ROOT, "backend/src/routes/accounts.js"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const api = fs.readFileSync(
  path.join(ROOT, "frontend/public/api-client.js"), "utf8");

test("purchase save adds branch_stock for selected branch", () => {
  assert.match(accounts,
    /if\(warehouse\)await addWarehouseStock\(conn,warehouse\.id,branchId,l\.product_id,l\.qty\);\s*else await addBranchStock\(conn,branchId,l\.product_id,l\.qty,\s*l\.apply_discount\?l\.discount:undefined\);/);
  assert.match(api, /branch_id: Number\(d\.shopId\)/);
  assert.match(html, /else adjustBranchStock\(p,_rem,d\.shopId\)/);
});

test("warning/POS/stock report read same branch_stock entries", () => {
  assert.match(api, /shops\[sid\(s\.branch_id\)\] = \{ qty: num\(s\.qty\)/);
  assert.match(html, /function branchStockQty\(p,shopId\)\{var e=shopEntry\(p,shopId\)/);
  // No fake zero rows for branches the product was never stocked in.
  assert.match(html, /var e=shopEntry\(p,sh\.id\);if\(!e\)return;/);
  assert.match(html, /status:qty<=0\?"Out of Stock":"Low Stock"/);
});
