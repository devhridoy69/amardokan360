"use strict";
/* Regression: login from #/logout showed "Welcome back" but bounced
   straight back to the login page. render() on the logout route with
   an active session calls markLoggedOut(), so api-client must move
   the hash to the first permitted route BEFORE rendering, on login,
   boot session-restore and reconnect alike. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const apiClient = fs.readFileSync(
  path.join(__dirname, "..", "..", "frontend", "public", "api-client.js"),
  "utf8"
);

test("login: startSession -> hash first permitted -> render, no render on #/logout", () => {
  const i = apiClient.indexOf("Welcome back");
  assert.ok(i > 0, "login welcome toast not found");
  const blk = apiClient.slice(i - 900, i + 300);
  const start = blk.indexOf("startSession()");
  const hash = blk.indexOf("location.hash");
  const render = blk.indexOf("render(false)");
  assert.ok(start >= 0 && hash > start, "hash must be set after startSession");
  assert.ok(render > hash, "render must happen after leaving #/logout");
  assert.equal(
    blk.split("render(false)").length - 1,
    1,
    "login must render exactly once, after the hash move"
  );
});

test("every startSession moves off #/logout before rendering", () => {
  const re = /startSession\(\)/g;
  let m;
  let checked = 0;
  while ((m = re.exec(apiClient))) {
    const seg = apiClient.slice(m.index, m.index + 500);
    const renderAt = seg.indexOf("render(false)");
    if (renderAt < 0) continue;
    checked++;
    assert.ok(
      seg.slice(0, renderAt).includes("location.hash"),
      "startSession at offset " + m.index + " renders before setting hash"
    );
  }
  assert.ok(checked >= 3, "expected login/boot/reconnect/offline paths");
});

test("dashboard opens: simulated render rule with new order stays logged in", () => {
  function simulate(order) {
    let auth = false;
    let hash = "#/logout";
    let page = null;
    for (const step of order) {
      if (step === "start") auth = true;
      else if (step === "hash") hash = "#/home";
      else if (step === "render") {
        if (hash === "#/logout" && auth) auth = false; // markLoggedOut()
        page = auth ? "dashboard" : "login";
      }
    }
    return page;
  }
  assert.equal(simulate(["start", "render", "hash", "render"]), "login");
  assert.equal(simulate(["start", "hash", "render"]), "dashboard");
});
