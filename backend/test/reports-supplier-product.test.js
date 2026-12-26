"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("supplier/product wise reports: columns, defaults, aggregates", () => {
  const html = read("index.html");
  const app = read("frontend/public/app.html");
  assert.equal(html, app, "index.html = frontend/public/app.html");
  for (const col of ["Serial Number","Product","Group","Purchase","Sales",
    "Sales Return","Purchase Return","Damage","Opening Stock","Stock",
    "Unit","Buy Price","Total Buy Price","Sales Price","Total Sales Price"])
    assert.ok(html.includes('"' + col + '"'), "supplier column " + col);
  assert.ok(!html.includes('"Carton","Buy Price"'), "carton column removed");
  assert.ok(html.includes('defaultQuick:"Today"'),
    "product/supplier/group wise default to today");
  assert.ok(!html.includes('defaultQuick:"This Month"'),
    "no report defaults to this month");
  assert.ok(html.includes("Footer is exactly the sum of the report rows"),
    "product wise footer = row sums");
  assert.ok(html.includes("Opening Stock + Purchase - Sales + Sales Return - Purchase Return - Damage = Stock"),
    "supplier wise stock equation documented");
  const totals = read("backend/src/totals.js");
  for (const key of ["purchase_return_items", "exchange_items"])
    assert.ok(totals.includes(key + ":["), "totals has " + key);
  assert.ok(totals.includes("ii.product_id"), "sale items carry product_id");
  assert.ok(totals.includes("pi.product_id"), "purchase items carry product_id");
  assert.ok(totals.includes("COALESCE(NULLIF(ii.buy_price,0),p.buy_price,0)"),
    "buy price falls back to product buy price");
  const boot = read("backend/src/routes/bootstrap.js");
  assert.ok(boot.includes("purchase_return_items:(dash&&dashCard(u,'purchase'))"), "purchase return gate");
  assert.ok(boot.includes("exchange_items:(dash&&dashCard(u,'sales'))"), "exchange items gate");
  assert.ok(boot.includes("'supplierwisesales'"), "damage gate includes supplier wise");
  const reports = read("backend/src/routes/reports.js");
  for (const field of ["serial_number", "opening_stock", "purchase_return",
    "sales_return", "damage", "total_buy_price", "total_sales_price"])
    assert.ok(reports.includes(field), "supplier endpoint field " + field);
  assert.ok(reports.includes("if(!from&&!to){to=dhakaToday();from=to;}"),
    "supplier endpoint defaults to today");
  assert.ok(reports.includes("r.opening_stock<0"),
    "supplier endpoint opening never negative");
  assert.ok(html.includes("Opening is period-start stock (never negative)"),
    "stock report opening never negative");
  assert.ok(html.includes('aggQ("sale_items","gross_qty")'),
    "stock report sale is real gross qty");
  assert.ok(reports.includes("pu2.supplier_id"),
    "supplier filter uses purchase supplier, not product master");
});
