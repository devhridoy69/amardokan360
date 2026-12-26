"use strict";
process.env.NODE_ENV = process.env.NODE_ENV || "test";
const test = require("node:test"), assert = require("node:assert");
const fs = require("node:fs"), path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const app = fs.readFileSync(path.join(ROOT, "frontend/public/app.html"), "utf8");
const api = fs.readFileSync(path.join(ROOT, "frontend/public/api-client.js"), "utf8");
const { auditModule, auditMeta } = require("../src/helpers");
test.after(async () => { await require("../src/db").pool.end().catch(() => {}); });

test("menu layout: tick/untick checkbox, no Active pill, full names", () => {
  assert.equal(html, app);
  assert.ok(html.includes('type="checkbox" class="menu-check"'), "checkbox toggle");
  assert.ok(html.includes("Tick = show module, untick = hide module"));
  assert.ok(!html.includes("menu-toggle"), "Active/Inactive pill removed");
  assert.ok(!html.includes('off?"Inactive":"Active"'), "pill label removed");
  // name input gets the freed width; move select is compact
  assert.ok(html.includes(".menu-chip-name{flex:1 1 auto;min-width:0;width:100%"));
  assert.ok(html.includes(".menu-move{flex:0 0 auto;width:34px"));
  assert.ok(html.includes("minmax(310px,1fr)"), "wider category columns");
  assert.ok(!html.includes(".menu-chip-label{flex:1;min-width:0;overflow:hidden"),
    "view label not truncated");
  // rename / drag / move / save still wired
  for (const s of ["menuRenameModule", "menuDragStart", "menuDrop",
    "menuMoveTo", "menuSave", "Save Layout"]) assert.ok(html.includes(s), s);
});

test("audit module derives from action, never hardcoded Settings", () => {
  assert.equal(auditModule("Sale"), "invoice");
  assert.equal(auditModule("Collection"), "invoice");
  assert.equal(auditModule("Purchase"), "purchase");
  assert.equal(auditModule("Supplier Payment"), "purchase");
  assert.equal(auditModule("Customer Create"), "crm");
  assert.equal(auditModule("Product Update"), "product");
  assert.equal(auditModule("Stock Update"), "product");
  assert.equal(auditModule("Stock Transfer Create"), "warehouse");
  assert.equal(auditModule("Salary Payment"), "hrm");
  assert.equal(auditModule("Expense"), "accounts");
  assert.equal(auditModule("Quotation Create"), "morefeatures");
  assert.equal(auditModule("Login"), "settings");
  assert.equal(auditModule("Menu Layout Save"), "settings");
  // frontend mapping mirrors it and does not hardcode the module
  assert.ok(api.includes("logModuleFromAction"));
  assert.ok(!api.includes('module: "settings"'), "no hardcoded log module");
});

test("audit meta: role/device/record/amount, secrets stripped", () => {
  const req = { user: { role: "manager" },
    headers: { "user-agent": "Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537" } };
  const meta = JSON.parse(auditMeta(req, "Sale", {
    record: "INV-1057", amount: 60, password: "nope",
    before: { qty: 5 }, after: { qty: 3 },
    nested: { token: "nope", ok: 1 } }));
  assert.equal(meta.module, "invoice");
  assert.equal(meta.role, "manager");
  assert.equal(meta.device, "Chrome / Android");
  assert.equal(meta.record, "INV-1057");
  assert.equal(meta.amount, 60);
  assert.deepEqual(meta.before, { qty: 5 });
  assert.deepEqual(meta.after, { qty: 3 });
  assert.equal(meta.password, undefined);
  assert.deepEqual(meta.nested, { ok: 1 });
});

test("logs page: full details, no demo seed logs", () => {
  assert.ok(!html.includes("seedLogs"), "demo seed logs removed");
  assert.ok(!html.includes("Pran Chips stock updated"), "demo log text gone");
  for (const s of ["logDetails", "Log Details", "Record / Invoice",
    "IP Address", "Before", "After", "All Branches"])
    assert.ok(html.includes(s), s);
  // print/export columns carry role/record/amount/ip/device
  assert.ok(html.includes('"Role","Branch","Module","Action","Record","Amount","IP","Device","Details"'));
  const boot = fs.readFileSync(
    path.join(ROOT, "backend/src/routes/bootstrap.js"), "utf8");
  assert.ok(boot.includes("u.role user_role"), "bootstrap log role");
  assert.ok(boot.includes("role_name"), "bootstrap log role name");
});

test("date filters: every Quick Range/Start/End defaults Today", () => {
  assert.ok(html.includes(
    'function dateFilters(){return[{k:"__start",label:"Start Date",type:"date",def:today()},{k:"__end",label:"End Date",type:"date",def:today()}]}'));
  assert.ok(!html.includes('def:"This Month"'), "no This Month quick default");
  assert.ok(!html.includes('defaultQuick:"This Month"'));
  assert.ok(html.includes('u.f.__quick||"Today"'), "quick range shows Today");
  assert.ok(html.includes("var _defStart=today();"), "invoice/purchase lists today");
  // fallbacks agree with the inputs (rows = shown range)
  for (const s of ["function inRange(r,f){var s=f.__start||today()",
    "function aggRange(f){var a=(f&&f.__start)||today()",
    "function dateRangeLabel(f){var a=(f&&f.__start)||today()"])
    assert.ok(html.includes(s), s);
  // custom ranges: logs/deleted/requisition/customer/supplier default today,
  // history still reachable (change range / All Dates)
  assert.ok(html.includes("fs=u.f.start==null?today():u.f.start"));
  assert.ok(html.includes("CUST_RPT={name:name,start:today(),end:today()}"));
  assert.ok(html.includes("SUP_RPT={name:name,start:today(),end:today()}"));
  assert.ok(html.includes("All Dates"), "history access kept");
});
