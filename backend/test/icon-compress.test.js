"use strict";
/* Universal icon compression: payment icon, shop logo and favicon
   uploads resize + WebP (PNG fallback) before DB save. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const html = fs.readFileSync(path.join(__dirname, "..", "..", "index.html"), "utf8");
const apiClient = fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "public", "api-client.js"), "utf8");
const reports = fs.readFileSync(path.join(__dirname, "..", "src", "routes", "reports.js"), "utf8");

test("compressIconData: WebP first, PNG fallback, quality/size step-down", () => {
  const i = html.indexOf("function compressIconData");
  assert.ok(i > 0);
  const blk = html.slice(i, i + 1400);
  assert.match(blk, /toDataURL\("image\/webp",qs\[i\]\)/);
  assert.match(blk, /data\.indexOf\("data:image\/webp"\)!==0\)data=cv\.toDataURL\("image\/png"\)/);
  assert.match(blk, /0\.92,0\.85,0\.75,0\.65/);
  assert.match(blk, /imageSmoothingQuality="high"/);
});

test("payment 256 / logo 512 / favicon 64 use the helper", () => {
  assert.match(html, /compressIconData\(img,256,400000\)/);
  assert.match(html, /compressIconData\(img,512,850000\)/);
  assert.match(html, /compressIconData\(img,64,100000\)/);
  assert.match(html, /faviconPick:function/);
  assert.match(html, /applyFavicon\(\)/);
});

test("favicon syncs to DB settings with backend validation", () => {
  assert.match(apiClient, /syncFavicon/);
  assert.match(apiClient, /\/api\/settings\/favicon/);
  assert.match(reports, /key==='favicon'/);
});
