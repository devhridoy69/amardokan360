"use strict";
/* Responsive refactor 2026-12-30: CSS/layout only. Static guards that
   the small-monitor rules exist in both copies and print CSS is not
   touched by the new screen-only blocks. Rendered-size proof was done
   in headless Chromium (1366x768/1280x720 POS one-screen, zero page
   horizontal scroll at 1920/1366/1280/1093/911/390/360).
   Correction: user chose many-item list grows down + page scrolls,
   not internal cart scroll. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const app = fs.readFileSync(path.join(ROOT, "frontend/public/app.html"), "utf8");

test("responsive refactor: copies identical, screen-only blocks present", () => {
  assert.equal(html, app, "index.html must equal frontend/public/app.html");
  for (const marker of [
    "RESPONSIVE REFACTOR 2026-12-30",
    "labelled icon rail up to 1500px",
    "short-height compact mode",
    "one-screen POS / Purchase",
    "tables fit instead of page sideways scroll",
    "mobile: compact header",
  ]) assert.ok(html.includes(marker), "missing block: " + marker);
  const start = html.indexOf("RESPONSIVE REFACTOR 2026-12-30");
  const block = html.slice(start, html.indexOf("</style>", start));
  assert.ok(!/@media print\s*\{/.test(block), "refactor must not touch print CSS");
  assert.ok(block.includes("overflow-x:clip"), "zero page horizontal scroll guard");
  assert.ok(block.includes("clamp("), "fluid clamp sizing used");
  assert.ok(block.includes("max-height:820px"), "720p/768 short-height mode");
  assert.ok(block.includes("section.card:has(#inv-barcode)"), "one-screen POS rules");
  assert.ok(block.includes("list grows down, page scrolls"),
    "user-chosen many-item behaviour documented");
  assert.ok(!/\.tblwrap\{max-height:clamp/.test(block),
    "cart must not internal-scroll via max-height clamp");
  assert.ok(block.includes(".tblwrap{max-height:none;overflow:visible}"),
    "cart list grows downward, page scrolls");
});
