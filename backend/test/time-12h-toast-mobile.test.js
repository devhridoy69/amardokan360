"use strict";
/* Displayed times: 12-hour AM/PM Asia/Dhaka everywhere (report header,
   receipt, logs, drafts, edit list, barcode history, sync queue).
   Mobile toast: base #toasts centers with left:50% + translateX(-50%);
   the <=860px rule moved it to left/right 12px but kept the transform,
   shifting it half its width off the left edge (cut on phones, fine on
   PC). Mobile must reset transform/width; desktop stays untouched. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const app = fs.readFileSync(path.join(ROOT, "frontend/public/app.html"), "utf8");
const api = fs.readFileSync(path.join(ROOT, "frontend/public/api-client.js"), "utf8");

test("index.html identical to frontend/public/app.html", () => {
  assert.strictEqual(html, app);
});

test("fmtTime12/fmtDateTime: Dhaka 12-hour AM/PM", () => {
  const start = html.indexOf("function dhakaParts");
  const end = html.indexOf("function uid(p)");
  assert.ok(start > 0 && end > start, "helper block found");
  const dtStart = html.indexOf("function fmtDateTime");
  const dtEnd = html.indexOf("function nextDocNo");
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, end) + "\n" + html.slice(dtStart, dtEnd), ctx);
  // Naive DB stamps are Dhaka wall time: hour converts directly.
  assert.strictEqual(ctx.fmtTime12("2026-12-28 23:05"), "11:05 PM");
  assert.strictEqual(ctx.fmtTime12("2026-12-28 00:05:09", true), "12:05:09 AM");
  assert.strictEqual(ctx.fmtTime12("2026-12-28 12:00"), "12:00 PM");
  assert.strictEqual(ctx.fmtDateTime("2026-12-28 23:05"), "28 Dec 2026 11:05 PM");
  // ISO/UTC instants convert to Asia/Dhaka (UTC+6): 17:05Z = 11:05 PM Dhaka.
  assert.strictEqual(ctx.fmtTime12("2026-12-28T17:05:00Z"), "11:05 PM");
  assert.strictEqual(ctx.fmtDateTime(Date.UTC(2026, 11, 28, 17, 5)), "28 Dec 2026 11:05 PM");
  // Native time-input value stays HH:mm.
  assert.match(ctx.dhakaTimeValue(), /^\d{2}:\d{2}$/);
});

test("no 24-hour display formatting left", () => {
  assert.doesNotMatch(html, /toLocaleTimeString\("en-GB"/);
  assert.doesNotMatch(html, /toLocaleTimeString\("en-US"[^)]*\)\.toLowerCase\(\)/);
  // Only the native time-input value may use hour12:false.
  assert.strictEqual((html.match(/hour12:false/g) || []).length, 1);
  assert.match(html, /function dhakaTimeValue\(\)\{[^}]*hour12:false/);
  assert.match(html, /<html lang="en-US">/);
  assert.match(html, /'Time: '\+fmtTime12\(now\)/);
  assert.match(api, /time: fmtDhakaTime12\(c\.created_at\)/);
});

test("mobile toast fully visible, desktop centering unchanged", () => {
  assert.match(html, /#toasts\{position:fixed;left:50%;transform:translateX\(-50%\)/);
  assert.match(html, /#toasts\{left:12px;right:12px;width:auto;transform:none;bottom:calc\(12px/);
  assert.match(html, /\.toast\{max-width:100%;box-sizing:border-box;overflow-wrap:anywhere\}/);
});
