"use strict";
/* HTTP -> HTTPS redirect: Sucuri flagged the login password field on
   http://zenovasolution.xyz/ with no redirect. Two layers, both
   deploy-safe: (1) app redirects when x-forwarded-proto says http,
   (2) deploy appends a managed mod_rewrite block to the docroot
   .htaccess serving this app, preserving Passenger lines. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
// Mock DB before app load (same pattern as audit-session-partial):
// /health ping must not open a real MariaDB pool in unit tests.
require.cache[require.resolve("../src/db")] = { exports: {
  pool: { end: async () => {} }, pingDb: async () => true,
  q: async () => [], one: async () => null, tx: async (fn) => fn(null) } };
const { buildApp } = require("../src/app");

const ROOT = path.join(__dirname, "..", "..");

test("app: http proto redirects to https, https/localhost/well-known do not", async () => {
  const app = buildApp({ logger: false });
  try {
    let r = await app.inject({ method: "GET", url: "/?x=1",
      headers: { host: "zenovasolution.xyz", "x-forwarded-proto": "http" } });
    assert.strictEqual(r.statusCode, 301);
    assert.strictEqual(r.headers.location, "https://zenovasolution.xyz/?x=1");

    r = await app.inject({ method: "POST", url: "/api/auth/login",
      headers: { host: "zenovasolution.xyz", "x-forwarded-proto": "http" },
      payload: {} });
    assert.strictEqual(r.statusCode, 308, "POST keeps method/body via 308");
    assert.strictEqual(r.headers.location,
      "https://zenovasolution.xyz/api/auth/login");

    r = await app.inject({ method: "GET", url: "/health",
      headers: { host: "zenovasolution.xyz", "x-forwarded-proto": "https" } });
    assert.strictEqual(r.statusCode, 200, "https request is not redirected (no loop)");

    r = await app.inject({ method: "GET", url: "/health",
      headers: { host: "localhost:4000", "x-forwarded-proto": "http" } });
    assert.strictEqual(r.statusCode, 200, "localhost dev is not redirected");

    r = await app.inject({ method: "GET",
      url: "/.well-known/acme-challenge/test",
      headers: { host: "zenovasolution.xyz", "x-forwarded-proto": "http" } });
    assert.notStrictEqual(r.statusCode, 301, "AutoSSL challenge stays on http");
  } finally { await app.close(); }
});

test("deploy: https block appended once, Passenger preserved, idempotent", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad360-https-"));
  const dest = path.join(home, "amardokan360");
  const docroot = path.join(home, "Testdomain");
  fs.mkdirSync(docroot, { recursive: true });
  const ht = path.join(docroot, ".htaccess");
  const passenger = [
    "# DO NOT REMOVE. CLOUDLINUX PASSENGER CONFIGURATION BEGIN",
    'PassengerAppRoot "' + dest + '"',
    'PassengerBaseURI "/"',
    'PassengerNodejs "/home/lokman/nodevenv/amardokan360/22/bin/node"',
    "PassengerAppType node",
    'PassengerStartupFile "app.js"',
    "# DO NOT REMOVE. CLOUDLINUX PASSENGER CONFIGURATION END",
    "",
  ].join("\n");
  fs.writeFileSync(ht, passenger);
  // An unrelated domain .htaccess must not be touched.
  const other = path.join(home, "otherdomain");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, ".htaccess"),
    'PassengerAppRoot "' + path.join(home, "someone-else") + '"\n');

  const run = () => execFileSync("/bin/bash",
    [path.join(ROOT, "deploy", "cpanel-deploy.sh")],
    { env: { ...process.env, HOME: home, DEPLOY_DEST: dest, SKIP_NPM: "1" },
      encoding: "utf8" });
  run();
  run(); // second deploy must not duplicate the block

  const out = fs.readFileSync(ht, "utf8");
  assert.ok(out.startsWith(passenger), "Passenger block untouched at top");
  assert.strictEqual(
    out.split("# BEGIN AmarDokan360 HTTPS redirect").length - 1, 1,
    "exactly one managed block after two deploys");
  assert.ok(out.includes("RewriteCond %{HTTPS} !=on"));
  assert.ok(out.includes("RewriteCond %{REQUEST_URI} !^/\\.well-known/"),
    "AutoSSL exemption present");
  assert.ok(out.includes(
    "RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301,NE]"));
  assert.strictEqual(fs.readFileSync(ht + ".bak-amardokan360", "utf8"),
    passenger, "one-time backup of original .htaccess");
  assert.ok(!fs.readFileSync(path.join(other, ".htaccess"), "utf8")
    .includes("AmarDokan360 HTTPS"), "other domain untouched");
  fs.rmSync(home, { recursive: true, force: true });
});
