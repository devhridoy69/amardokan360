/* AmarDokan360 API client layer.
   Login + data + writes go through the Node/MariaDB API.
   If the API is DOWN there is NO local fallback data:
   badge shows API DOWN, login is blocked, and every work action
   (save/edit/delete/POS sale/...) is blocked with an error + safe
   exit — nothing changes in local data. Read-only viewing,
   search and print of already-loaded data still work. There is NO
   background health poll (Entry-Process friendly): health is checked
   once at boot, on manual Retry, and every 10s only while the Server
   Info page is open. A real failed API request raises the API DOWN
   badge immediately; the next successful request clears it.
   Speed: one /api/bootstrap load, products/barcodes cached in memory
   (search/scan is already local + debounced); a completed POS sale
   is server-confirmed (stock lock) before the receipt prints. */
(function () {
  "use strict";
  if (!window.App || !window.S) return;
  /* Security: the API base comes only from the deployed config.js
     (same-origin by default). There is NO ?api= or localStorage override:
     a crafted link must never redirect a cashier's login to another
     server. Clear any override stored by an older version. */
  try { localStorage.removeItem("ad360-api-base"); } catch (e) {}
  var BASE = ((window.AD360_CONFIG && window.AD360_CONFIG.apiBase) || "")
    .replace(/\/$/, "");
  /* Security: access token memory-only (never localStorage — XSS cannot
     steal it); session lives in httpOnly refresh cookie + CSRF token. */
  var token = null, csrf = null;
  try { localStorage.removeItem("ad360-api-token"); } catch (e) {}
  function csrfFromCookie() {
    var m = document.cookie.match(/(?:^|; )ad360_csrf=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : csrf;
  }
  var online = false, known = false, syncing = 0, refreshTimer = null;
  var apiOnline = false, dbOnline = false;
  var barcodeCache = {}; // code -> product (local, instant scan)
  var lastDownModal = 0, checking = false;
  var DOWN_MSG = "API DOWN — no server connection.";
  /* Print/PDF/POS receipt must never include screen overlays (offline
     sync badge, boot overlay, toasts). Injected here too so the rule
     holds even if the shell CSS is an older cached copy. */
  try {
    var printHide = document.createElement("style");
    printHide.id = "ad360-print-hide";
    printHide.textContent = "@media print{#ad360-mode,#ad360-boot,#toasts,.toast,.no-print{display:none!important;visibility:hidden!important}}";
    (document.head || document.documentElement).appendChild(printHide);
  } catch (e) {}
  var lastDownToast = 0, lastOnlineToast = 0;
  function toastDown(manual) {
    var now = Date.now();
    // One toast per outage; manual Retry may re-show after 5s only.
    if (now - lastDownToast < (manual ? 5000 : 60000)) return;
    lastDownToast = now;
    if (window.toast) toast(DOWN_MSG);
  }


  /* ---------- boot loading overlay: never hang blank ---------- */
  var bootLoaded=false;
  function bootOverlay(html){
    var el=document.getElementById("ad360-boot");
    if(!el){el=document.createElement("div");el.id="ad360-boot";el.className="no-print";
      el.style.cssText="position:fixed;inset:0;z-index:10000;background:rgba(250,250,250,.92);display:flex;align-items:center;justify-content:center;font-family:system-ui";
      document.body.appendChild(el);}
    el.innerHTML='<div style="text-align:center;padding:24px;max-width:340px">'+html+'</div>';
    el.style.display="flex"; return el;
  }
  function bootLoading(msg){
    bootOverlay('<div style="width:38px;height:38px;margin:0 auto 14px;border:4px solid #ddd;border-top-color:#111;border-radius:50%;animation:ad360spin .8s linear infinite"></div>'+
      '<style>@keyframes ad360spin{to{transform:rotate(360deg)}}</style>'+
      '<div style="font-weight:800;font-size:16px;color:#111">AmarDokan360</div>'+
      '<div style="color:#555;margin-top:6px;font-size:13px">'+(msg||"Please wait")+'</div>');
  }
  function bootError(){
    var el=bootOverlay('<div style="font-weight:800;font-size:16px;color:#b91c1c">✕ API DOWN</div>'+
      '<div style="color:#555;margin:8px 0 16px;font-size:13px">Could not load data from the server. Please check your internet/hosting, then retry.</div>'+
      '<button type="button" id="ad360-boot-retry" style="border:0;cursor:pointer;background:#111;color:#fff;font:800 13px system-ui;padding:10px 22px;border-radius:999px">↻ Retry</button>');
    document.getElementById("ad360-boot-retry").addEventListener("click",function(){
      bootLoading("Please wait");
      checkHealth(true).then(function(up){ if(up&&token) refresh(false, true); else if(!token) bootHide(); else bootError(); });
    });
  }
  function bootHide(){var el=document.getElementById("ad360-boot");if(el)el.style.display="none";}

  function statusInfo() {
    var secured = location.protocol === "https:" ||
      location.hostname === "localhost" || location.hostname === "127.0.0.1";
    return {
      known: known, online: online, apiOnline: apiOnline, dbOnline: dbOnline,
      secured: secured,
      apiText: !known ? "● Checking API…" : apiOnline ?
        (syncing ? "● API is online — syncing…" : "● API is online") : "✕ API is offline",
      dbText: !known ? "● Checking database…" : dbOnline ?
        "● Database is online" : "✕ Database is offline",
      securedText: secured ? "Secured connection" : "Connection is not secured",
    };
  }
  function badge() {
    var el = document.getElementById("ad360-mode");
    if (!el) {
      el = document.createElement("div"); el.id = "ad360-mode"; el.className = "no-print";
      el.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:9999;padding:5px 8px 5px 12px;" +
        "border-radius:999px;font:700 11px system-ui;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.25);" +
        "display:flex;align-items:center;gap:8px";
      el.innerHTML = '<span id="ad360-mode-text"></span>' +
        '<button type="button" id="ad360-retry" style="display:none;border:0;cursor:pointer;' +
        'background:#fff;color:#b91c1c;font:800 11px system-ui;padding:2px 10px;border-radius:999px">↻ Retry</button>';
      document.body.appendChild(el);
      document.getElementById("ad360-retry").addEventListener("click", function () { retry(true); });
    }
    var txt = document.getElementById("ad360-mode-text");
    var btn = document.getElementById("ad360-retry");
    var status = !known ? "● Checking API…" :
      online ? (syncing ? "● API is online — syncing…" : "● API is online") :
      "✕ API is offline";
    var st = statusInfo();
    document.querySelectorAll("[data-ad360-status]").forEach(function (x) {
      x.textContent = status; });
    document.querySelectorAll("[data-ad360-api-status]").forEach(function (x) {
      x.textContent = st.apiText.replace(/^●\s*/,"");
      x.style.color = st.apiOnline ? "" : (known ? "#b91c1c" : "");
      x.style.fontWeight = "800"; });
    document.querySelectorAll("[data-ad360-db-status]").forEach(function (x) {
      x.textContent = st.dbText.replace(/^●\s*/,"");
      x.style.color = st.dbOnline ? "" : (known ? "#b91c1c" : "");
      x.style.fontWeight = "800"; });
    document.querySelectorAll("[data-ad360-secured]").forEach(function (x) {
      x.lastChild.textContent = " " + st.securedText;
      x.style.color = st.secured ? "" : "#fecaca"; });
    var qn = 0;
    try { qn = queueCache ? queueCount() : 0; } catch (e) {}
    if (online && !qn) { el.style.display = "none"; }
    else if (!known && !qn) { el.style.display = "none"; }
    else {
      el.style.display = "flex";
      txt.textContent = qn ? status + " · Sync pending: " + qn : status;
      el.style.background = online ? "#b45309" : "#b91c1c";
      btn.style.display = online ? "none" : "";
      el.style.cursor = qn ? "pointer" : "";
      el.onclick = qn ? function () { location.hash = "#/syncfailed"; } : null;
    }
  }
  function setOnline(v) {
    var was = online, wasKnown = known;
    online = v; known = true; badge();
    if (wasKnown && !was && v) { // recovery: toast once, flap-proof
      if (Date.now() - lastOnlineToast >= 60000) {
        lastOnlineToast = Date.now();
        if (window.toast) toast("API and database are online");
      }
      if (window.closeModal) closeModal();
      if (token) syncQueue().then(function () { refresh(true, true); });
    }
    if (wasKnown && was && !v) toastDown(false);
    // No background health poll: status changes only from real API
    // requests, manual Retry, boot, or the Server Info page tick.
  }
  async function checkHealth(manual) {
    if (checking) return online;
    if (!manual && document.hidden) return online;
    checking = true;
    try {
      var h = await api("/api/health", { timeout: 12000 }); // cPanel cold Passenger can take >4s; a slow-but-alive server must not read API DOWN
      apiOnline = true;
      dbOnline = !!(h && h.db !== false);
      if (!dbOnline) { setOnline(false); if (manual) toastDown(true); return false; }
      setOnline(true);
      return true;
    } catch (e) {
      if (!apiOnline || !dbOnline) { /* keep partial state from health response */ }
      if (!(e && e.message === "MariaDB down")) { apiOnline = false; dbOnline = false; }
      setOnline(false);
      if (manual) toastDown(true);
      return false;
    } finally { checking = false; }
  }
  function retry(manual) { return checkHealth(manual); }
  /* Absolute 12-hour session cap: the server reports the seconds left
     in this login on login/refresh; at zero every tab logs out, even
     idle. Refresh never extends it (server enforces the same cap). */
  var sessionTimer = null, sessionExpiresAt = 0, offlineMode = false;
  function armSessionTimer(expiresIn) {
    clearTimeout(sessionTimer); sessionTimer = null;
    var secs = Number(expiresIn);
    if (!isFinite(secs) || secs <= 0) return;
    sessionExpiresAt = Date.now() + Math.min(secs, 12 * 3600) * 1000;
    sessionTimer = setTimeout(function () {
      authBroadcast({ type: "logout" });
      forceLogin(true);
    }, Math.min(secs, 12 * 3600) * 1000);
  }
  function forceLogin(expired) { // clean session -> login screen, never blank shell
    clearTimeout(sessionTimer); sessionTimer = null;
    try { localStorage.removeItem("amardokan360-demo-v3");
      localStorage.removeItem("amardokan360-state-v1"); } catch (e) {}
    offlineMode = false; sessionExpiresAt = 0;
    if (typeof snapshotClear === "function") snapshotClear();
    try { if (expired) sessionStorage.setItem("ad360-session-expired", "1"); } catch (e) {}
    token = null; bootLoaded = false;
    csrf = null;
    if (window.closeModal) closeModal();
    bootHide();
    if (window.markLoggedOut) markLoggedOut();
    if (location.hash !== "#/logout") location.hash = "#/logout";
    if (window.render) render(false);
  }
  function safeExit() { forceLogin(); }
  function apiDownError() {
    var now = Date.now();
    if (now - lastDownModal < 1500) return false; // don't stack modals/toasts
    lastDownModal = now;
    toastDown(true);
    if (window.openModal) openModal("✕ API DOWN",
      '<p style="margin:0 0 8px"><b>No connection to the server (Node.js / MariaDB).</b></p>' +
      '<p style="margin:0 0 8px">Sale, purchase, return, exchange and due pay save offline on this device and sync automatically. Other save, edit and delete actions are unavailable right now.</p>' +
      '<p style="margin:0">When the connection returns, press Retry, or open the Server Info page for a live check.</p>' +
      '<div class="modalfoot">' +
      '<button type="button" class="btn gray" onclick="AD360.safeExit()">Logout (Safe Exit)</button>' +
      '<button type="button" class="btn" onclick="AD360.retry(true)">↻ Retry Connection</button></div>');
    return false;
  }
  var lastSavePopup = { key: "", at: 0 };
  function saveErrorPopup(label, e) {
    // Global rule: a create/save/delete that does not reach the
    // database must never look successful or silently disappear.
    var names = { shops: "Branch", users: "User", products: "Product",
      customers: "Customer", suppliers: "Supplier", accounts: "Account",
      collections: "Customer Due payment", expenses: "Expense",
      supplierPayments: "Supplier Payment", transfers: "Transfer",
      prodGroups: "Product Category", units: "Unit", groups: "Customer Category",
      supplierGroups: "Supplier Group", incomeCats: "Income Head",
      expenseCats: "Expense Head", expenseSubCats: "Expense Sub Head",
      damages: "Product Damage" };
    var name = names[label] || label || "Save";
    var reason = isOffline(e) ? "API DOWN \u2014 no server connection."
      : (e && e.message ? e.message : "The server rejected this save.");
    var key = name + "|" + reason, now = Date.now();
    if (lastSavePopup.key === key && now - lastSavePopup.at < 5000) return;
    lastSavePopup = { key: key, at: now };
    if (window.openModal) {
      openModal(e && e.code === "PERIOD_LOCKED" ? "Period is locked"
        : e && e.code === "STOCK_CONFLICT" ? "Stock changed — please refresh"
        : name + " was not saved",
        '<p class="helper" id="save-error-reason"></p>' +
        '<p class="helper">Nothing was saved to the database. Check the details and try again.</p>' +
        '<div class="modalfoot"><button type="button" class="btn" onclick="App.closeModal()">OK</button></div>');
      var el = document.getElementById("save-error-reason");
      if (el) el.textContent = reason;
    } else if (window.toast) toast(name + " was not saved: " + reason);
  }
  function guardDown() { // true = blocked
    if (online) return false;
    if (!known) { if (window.toast) toast("Please wait"); return true; }
    apiDownError();
    return true;
  }

  /* Multi-tab: refresh serialized across tabs (Web Locks; backend
     rotation grace covers browsers without it), logout/login in one
     tab reaches the others so no tab keeps a dead session. */
  var authChannel = null;
  try { authChannel = new BroadcastChannel("ad360-auth"); } catch (e) {}
  function authBroadcast(msg) {
    try { if (authChannel) authChannel.postMessage(msg); } catch (e) {}
    try { localStorage.setItem("ad360-auth-event",
      JSON.stringify(Object.assign({ at: Date.now() }, msg))); } catch (e) {}
  }
  function authEvent(msg) {
    if (!msg) return;
    if (msg.type === "logout" && token) forceLogin();
    else if (msg.type === "login" && token && S.currentUserId &&
        String(msg.username) !== String(S.currentUserId)) forceLogin();
  }
  if (authChannel) authChannel.onmessage = function (ev) { authEvent(ev.data); };
  window.addEventListener("storage", function (ev) {
    if (ev.key !== "ad360-auth-event" || !ev.newValue) return;
    try { authEvent(JSON.parse(ev.newValue)); } catch (e) {}
  });
  var refreshing = null;
  function doRefreshFetch() {
    return fetch(BASE + "/api/auth/refresh", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json",
        "X-CSRF-Token": csrfFromCookie() || "" },
      body: "{}",
    }).then(async function (res) {
      if (!res.ok) throw new Error("refresh failed");
      var d = await res.json();
      token = d.token; csrf = d.csrf || csrfFromCookie();
      armSessionTimer(d.session_expires_in);
      return true;
    }).then(function () { return true; })
      .catch(function () { token = null; return false; });
  }
  function tryRefresh() {
    if (refreshing) return refreshing;
    var run = function () { return doRefreshFetch(); };
    refreshing = (typeof navigator !== "undefined" && navigator.locks && navigator.locks.request)
      ? navigator.locks.request("ad360-refresh", run).catch(run)
      : run();
    refreshing = refreshing.finally(function () { refreshing = null; });
    return refreshing;
  }
  async function apiRaw(path, opts) {
    opts = opts || {};
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, opts.timeout || 8000);
    try {
      var res = await fetch(BASE + path, {
        method: opts.method || "GET", credentials: "same-origin",
        headers: Object.assign(opts.body ? { "Content-Type": "application/json" } : {},
          { "X-CSRF-Token": csrfFromCookie() || "" },
          token ? { Authorization: "Bearer " + token } : {}),
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal,
      });
      if (res.status === 401 && token && !opts._retried &&
          path.indexOf("/api/auth/") !== 0) {
        if (await tryRefresh()) {
          setTimeout(function () {
            var h = location.hash || "";
            if (bootLoaded && h.indexOf("newinvoice") < 0 &&
                h.indexOf("purchase") < 0) refresh(true);
          }, 300);
          return apiRaw(path, Object.assign({}, opts, { _retried: true }));
        }
      }
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        var err = new Error((data.error && data.error.message) || "Request failed");
        err.status = res.status;
        err.code = data.error && data.error.code;
        err.details = data.error && data.error.details;
        // Database could not take the data (or backend/proxy down):
        // one exact error everywhere, status flips down once.
        if (!opts.statusNeutral && (err.code === "DATABASE" || err.code === "API_DOWN" ||
            (res.status >= 502 && res.status <= 504))) {
          err.message = DOWN_MSG; err.isDown = true;
          apiOnline = res.status === 503; dbOnline = false;
          setOnline(false);
        }
        throw err;
      }
      if (opts.statusNeutral) { /* e.g. metrics: proves nothing about DB */ }
      else if (path.indexOf("/api/health") === 0 && data.db === false) setOnline(false);
      else setOnline(true);
      return data;
    } catch (e) {
      if (!e.status && !opts.statusNeutral) { // network/abort/timeout = API down (metrics/status-neutral never flips the app)
        e.message = DOWN_MSG; e.isDown = true;
        apiOnline = false; dbOnline = false;
        setOnline(false);
      }
      throw e;
    } finally { clearTimeout(t); }
  }
  var isOffline = function (e) { return !e.status || e.isDown ||
    e.code === "DATABASE" || e.code === "API_DOWN" ||
    (e.status >= 502 && e.status <= 504); };


  /* ---------- Asia/Dhaka date (never device/UTC date) ---------- */
  function dhakaToday(now) {
    var d = now ? new Date(now) : new Date();
    try {
      var parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka",
        year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
      var o = {}; parts.forEach(function (x) { o[x.type] = x.value; });
      return o.year + "-" + o.month + "-" + o.day;
    } catch (e) { return d.toISOString().slice(0, 10); }
  }
  function fmtDhakaTime12(v) {
    if (!v) return "";
    var m = String(v).match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) { var h = +m[2] % 24;
      return String(h % 12 || 12).padStart(2, "0") + ":" + m[3] + ":" +
        String(m[4] || "00").padStart(2, "0") + " " + (h < 12 ? "AM" : "PM"); }
    var d = new Date(v); if (isNaN(d)) return "";
    try { return new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Dhaka",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }).format(d); }
    catch (e) { return ""; }
  }
  function dhakaStamp(now) {
    var d = now ? new Date(now) : new Date();
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka",
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
        minute: "2-digit", hour12: false }).format(d).replace(",", "");
    } catch (e) { return d.toISOString().slice(0, 16).replace("T", " "); }
  }

  /* ---------- stable idempotency per save attempt ---------- */
  var MONEY_PATH = /^\/api\/(sales|invoices|purchases|collections|supplier-payments|expenses|transfers|salary-payments|employee-advances|payrolls|payroll-items|advance-bookings|opening-balances|closing-balances|cashier-shifts|products$|stock-transfers|warehouses\/\d+\/direct-send|products\/\d+\/(damage|stock|discount)|product-damage)(\/|$)/;
  function isMoneyCall(path, opts) {
    var m = (opts && opts.method) || "GET";
    return m !== "GET" && MONEY_PATH.test(String(path).split("?")[0]);
  }
  function canonical(v) {
    if (v == null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
    return "{" + Object.keys(v).sort().filter(function (k) {
      return k !== "idempotency_key" && k !== "client_uuid" && k !== "password" && k !== "current_password" && v[k] !== undefined; })
      .map(function (k) { return JSON.stringify(k) + ":" + canonical(v[k]); })
      .join(",") + "}";
  }
  function newIdemKey() {
    try {
      if (window.crypto && crypto.randomUUID) return "ad360-" + crypto.randomUUID();
    } catch (e) {}
    return "ad360-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 12) + "-" +
      Math.random().toString(36).slice(2, 8);
  }
  var attemptKeys = {};   // signature -> key (kept after failure for retry)
  var attemptFlight = {}; // signature -> promise (double-click = one call)
  function attemptSignature(path, opts) {
    var body = (opts && opts.body) || {};
    var explicitKey = body.client_uuid || body.idempotency_key;
    /* CRITICAL: distinct idempotency keys are distinct saves, even
       when every other field is identical (4 offline sales of the
       same product/qty/payment). The old signature excluded the key
       and a 1.5s success tombstone returned the first sale's result
       for the next identical queued sales without calling the
       server — queue rows were removed as "synced" but no invoice,
       stock or cash ever reached the database. Only the same key
       (same save attempt / retry) may share an in-flight call. */
    return ((opts && opts.method) || "GET") + " " + path + " " +
      (explicitKey ? "key:" + explicitKey : canonical(body));
  }

  /* ---------- durable offline queue (IndexedDB, localStorage fallback) ----------
     Two-tab safety: a tab NEVER rewrites the whole queue from its own
     memory (the old clear()+put-all persist let a stale second tab
     erase a sale queued in the first tab). Every add/remove/update is
     a single-record write by unique id (= idempotency_key), writes are
     serialized across tabs with the Web Locks API when available, the
     stored queue is re-read and merged by id before every mutation,
     and other tabs are notified (BroadcastChannel + storage event) to
     merge the change. No duplicates: an id already queued is kept
     as-is, so its idempotency key and body never change. */
  var QUEUE_LS = "ad360-sync-queue-v1";
  var QUEUE_TOMB_LS = "ad360-sync-queue-tomb-v1";
  var QUEUE_SIGNAL_LS = "ad360-sync-queue-signal-v1";
  var queueCache = null, queueLoadPromise = null, queueSyncing = false;
  var queueChannel = null;
  function mergeQueueById(stored, local) {
    var byId = {}, out = [];
    (Array.isArray(stored) ? stored : []).forEach(function (e) {
      if (!e || e.id == null || byId[String(e.id)]) return;
      byId[String(e.id)] = e; out.push(e); });
    /* Local rows survive a merge only while their own write is still
       in flight; a row another tab already synced/discarded (gone
       from storage) must not be resurrected from this tab's memory. */
    (Array.isArray(local) ? local : []).forEach(function (e) {
      if (!e || e.id == null || byId[String(e.id)] || !e._pendingPersist)
        return;
      byId[String(e.id)] = e; out.push(e); });
    return out;
  }
  function withQueueLock(fn, ifAvailable) {
    try {
      if (navigator.locks && navigator.locks.request)
        return navigator.locks.request("ad360-offline-queue",
          { mode: "exclusive", ifAvailable: !!ifAvailable },
          function (lock) {
            if (ifAvailable && !lock) return null; // another tab syncing
            return fn(); });
    } catch (e) {}
    return Promise.resolve().then(fn);
  }
  function queueSignal() {
    try { if (queueChannel) queueChannel.postMessage("queue"); } catch (e) {}
    try { localStorage.setItem(QUEUE_SIGNAL_LS,
      String(Date.now()) + "-" + Math.random()); } catch (e) {}
  }
  function onQueueSignal() {
    queueRefresh().then(function () {
      try { reinjectQueue(); } catch (e) {}
      badge();
      try {
        if (window.render && location.hash.indexOf("syncfailed") >= 0)
          render(false);
      } catch (e) {}
    }).catch(function () {});
  }
  try {
    if (window.BroadcastChannel) {
      queueChannel = new BroadcastChannel("ad360-offline-queue");
      queueChannel.onmessage = onQueueSignal;
    }
  } catch (e) { queueChannel = null; }
  window.addEventListener("storage", function (e) {
    if (e.key === QUEUE_SIGNAL_LS || e.key === QUEUE_LS) onQueueSignal();
  });
  function idbOpen() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error("no indexeddb"));
      var req = indexedDB.open("amardokan360-sync", 2);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains("queue"))
          req.result.createObjectStore("queue", { keyPath: "id" });
        if (!req.result.objectStoreNames.contains("meta"))
          req.result.createObjectStore("meta", { keyPath: "id" }); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function idbAll(db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction("queue", "readonly");
      var req = tx.objectStore("queue").getAll();
      req.onsuccess = function () { resolve(req.result || []); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function idbPutOne(db, row) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction("queue", "readwrite");
      tx.objectStore("queue").put(row);
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { reject(tx.error); };
    });
  }
  function idbDeleteOne(db, id) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction("queue", "readwrite");
      tx.objectStore("queue").delete(id);
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { reject(tx.error); };
    });
  }
  function lsQueueRows() {
    var rows = [], tomb = {};
    try { rows = JSON.parse(localStorage.getItem(QUEUE_LS) || "[]"); }
    catch (e) { rows = []; }
    try { tomb = JSON.parse(localStorage.getItem(QUEUE_TOMB_LS) || "{}"); }
    catch (e) { tomb = {}; }
    if (!Array.isArray(rows)) rows = [];
    return rows.filter(function (e) {
      return e && e.id != null && !tomb[String(e.id)]; });
  }
  function queueReadStored() {
    return idbOpen().then(idbAll).then(function (rows) {
      return Array.isArray(rows) ? rows : []; })
    .catch(function () { return lsQueueRows(); });
  }
  function queueRefresh() {
    return queueReadStored().then(function (rows) {
      queueCache = mergeQueueById(rows, queueCache || []);
      badge(); return queueCache; });
  }
  function queueLoad() {
    if (queueCache) return Promise.resolve(queueCache);
    if (queueLoadPromise) return queueLoadPromise;
    queueLoadPromise = queueRefresh().then(function (rows) {
      queueLoadPromise = null; return rows; },
    function () { queueLoadPromise = null; queueCache = queueCache || [];
      return queueCache; });
    return queueLoadPromise;
  }
  /* Offline session snapshot (IndexedDB meta store): last bootstrap
     state so refresh / browser close / PC restart while offline still
     opens POS + Sync Failed with products, prices, stock, permissions.
     Only restored inside the original 12h session window and only
     while the httpOnly-session CSRF cookie is still present; explicit
     logout/expiry clears it. The queue itself is never cleared here.
     Clearing site data / browser storage deletes snapshot AND queue. */
  function idbMeta(db, mode, fn) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction("meta", mode);
      var req = fn(tx.objectStore("meta"));
      tx.oncomplete = function () { resolve(req && req.result); };
      tx.onerror = function () { reject(tx.error); };
      if (req) req.onerror = function () { reject(req.error); };
    });
  }
  var snapshotTimer = null;
  function isRealState(st) {
    if (!st || typeof st !== "object") return false;
    if (!Array.isArray(st.shops) || !st.shops.length) return false;
    if (!Array.isArray(st.users) || !st.users.length) return false;
    if (!st.currentUserId) return false;
    if (!st.users.some(function (u) {
      return u && (u.id === st.currentUserId || u.userId === st.currentUserId); }))
      return false;
    var demoShop = st.shops.some(function (sh) {
      return sh && (sh.id === "shop-a" || sh.id === "shop-b" ||
        sh.name === "Shop A" || sh.name === "Shop B"); });
    if (demoShop) return false;
    var demoRows = ["products", "customers", "suppliers", "staff"].some(
      function (k) { return (st[k] || []).some(function (r) {
        return r && /^Demo\b/.test(String(r.name || r.company || "")); }); });
    return !demoRows;
  }
  function snapshotSave() {
    if (!bootLoaded || !isRealState(S) || !sessionExpiresAt)
      return Promise.resolve(false);
    clearTimeout(snapshotTimer);
    return new Promise(function (resolve) {
      snapshotTimer = setTimeout(function () {
        try {
          var clean = JSON.parse(JSON.stringify(S, function (k, v) {
            return /^(password|pass|token|secret|apiKey|api_key)$/i.test(k)
              ? undefined : v; }));
          var row = { id: "offline-session", savedAt: Date.now(),
            expiresAt: sessionExpiresAt, username: S.currentUserId,
            state: clean,
            menuLayout: (typeof MENU_LAYOUT !== "undefined") ? MENU_LAYOUT : null,
            totals: window.AD360_TOTALS || null,
            dashboard: window.AD360_DASHBOARD || null };
          idbOpen().then(function (db) {
            return idbMeta(db, "readwrite", function (st) { return st.put(row); });
          }).then(function () { resolve(true); }, function () { resolve(false); });
        } catch (e) { resolve(false); }
      }, 250);
    });
  }
  function snapshotClear() {
    return idbOpen().then(function (db) {
      return idbMeta(db, "readwrite", function (st) {
        return st.delete("offline-session"); });
    }).catch(function () {});
  }
  async function snapshotRestore() {
    try {
      var db = await idbOpen();
      var row = await idbMeta(db, "readonly", function (st) {
        return st.get("offline-session"); });
      if (!row || !row.state || !row.expiresAt ||
          row.expiresAt <= Date.now() || !csrfFromCookie()) return false;
      if (!isRealState(row.state)) { snapshotClear(); return false; }
      Object.keys(S).forEach(function (k) { delete S[k]; });
      Object.assign(S, row.state);
      sessionExpiresAt = row.expiresAt;
      armSessionTimer(Math.max(1, (row.expiresAt - Date.now()) / 1000));
      if (row.menuLayout && window.applyMenuLayout)
        applyMenuLayout(row.menuLayout);
      window.AD360_TOTALS = row.totals || null;
      window.AD360_DASHBOARD = row.dashboard || null;
      barcodeCache = {};
      (S.products || []).forEach(function (pr) {
        if (pr.code) barcodeCache[pr.code] = pr; });
      await queueLoad();
      reinjectQueue();
      offlineMode = true;
      if (window.startSession) startSession();
      bootLoaded = true; bootHide(); badge();
      if (!location.hash || location.hash === "#/logout")
        location.hash = "#/syncfailed";
      if (window.render) render(false);
      if (window.toast) toast("Offline mode — pending saves are safe on this device and will sync automatically");
      return true;
    } catch (e) { return false; }
  }
  function queueStorePut(entry) {
    var row = Object.assign({}, entry); delete row._pendingPersist;
    return idbOpen().then(function (db) { return idbPutOne(db, row); })
      .catch(function () {
        /* localStorage fallback: merge by id, never replace the whole
           list with this tab's memory. */
        var rows = mergeQueueById(lsQueueRows(), []);
        var ix = rows.findIndex(function (x) {
          return String(x.id) === String(row.id); });
        if (ix >= 0) rows[ix] = row; else rows.push(row);
        var tomb = {};
        try { tomb = JSON.parse(localStorage.getItem(QUEUE_TOMB_LS) || "{}"); }
        catch (e) {}
        delete tomb[String(row.id)];
        localStorage.setItem(QUEUE_TOMB_LS, JSON.stringify(tomb));
        localStorage.setItem(QUEUE_LS, JSON.stringify(rows));
        return true;
      });
  }
  function queueStoreDelete(id) {
    return idbOpen().then(function (db) { return idbDeleteOne(db, id); })
      .catch(function () {
        var tomb = {};
        try { tomb = JSON.parse(localStorage.getItem(QUEUE_TOMB_LS) || "{}"); }
        catch (e) {}
        tomb[String(id)] = Date.now();
        Object.keys(tomb).forEach(function (k) {
          if (Date.now() - tomb[k] > 7 * 24 * 3600 * 1000) delete tomb[k]; });
        localStorage.setItem(QUEUE_TOMB_LS, JSON.stringify(tomb));
        localStorage.setItem(QUEUE_LS, JSON.stringify(
          lsQueueRows().filter(function (x) {
            return String(x.id) !== String(id); })));
        return true;
      });
  }
  function currentUserRow() {
    var me = (S.users || []).filter(function (u) {
      return u.id === S.currentUserId || u.userId === S.currentUserId; })[0];
    return me || null;
  }
  function queueScopeOk(entry) {
    var me = currentUserRow();
    if (!me) return false;
    if (me.role === "Admin" || me.role === "Super Admin") return true;
    if (String(entry.username || "") !== String(me.userId || me.id)) return false;
    var shops = me.shopIds || [];
    if (shops.indexOf("all") >= 0) return true;
    return !entry.branchId || shops.map(String).indexOf(String(entry.branchId)) >= 0;
  }
  function scopedQueue() {
    return (queueCache || []).filter(queueScopeOk)
      .slice().sort(function (a, b) {
        return String(a.createdAt).localeCompare(String(b.createdAt)); });
  }
  function queueCount() { return scopedQueue().length; }
  function canSyncFailed(action) {
    return window.can ? can("syncfailed", action) : false;
  }
  async function queueAdd(entry) {
    var me = currentUserRow() || {};
    entry.id = entry.id || (entry.body && entry.body.idempotency_key) || newIdemKey();
    if (entry.body && !entry.body.idempotency_key)
      entry.body.idempotency_key = entry.id;
    if (entry.body) entry.body.client_uuid = entry.id;
    entry.username = entry.username || me.userId || me.id || "";
    entry.userName = entry.userName || me.name || "";
    entry.createdAt = entry.createdAt || dhakaStamp();
    entry.status = entry.status || "pending";
    entry.attempts = entry.attempts || 0;
    entry.reason = entry.reason || "";
    return withQueueLock(async function () {
      await queueRefresh(); // merge other tabs' sales first
      var existing = (queueCache || []).filter(function (x) {
        return String(x.id) === String(entry.id); })[0];
      if (existing) return existing; // duplicate id: keep original
      entry._pendingPersist = true;
      queueCache.push(entry);
      try { await queueStorePut(entry); } // durable BEFORE print released
      finally { delete entry._pendingPersist; }
      queueSignal();
      snapshotSave();
      try {
        if (navigator.storage && navigator.storage.persist)
          navigator.storage.persist();
      } catch (e) {}
      badge();
      return entry;
    });
  }
  async function queueRemoveInner(id) {
    await queueStoreDelete(id);
    queueCache = (queueCache || []).filter(function (x) {
      return String(x.id) !== String(id); });
    queueSignal(); badge();
  }
  function queueRemove(id) {
    return withQueueLock(function () { return queueRemoveInner(id); });
  }
  async function queueUpdateInner(id, patch) {
    await queueRefresh();
    var e = (queueCache || []).filter(function (x) {
      return String(x.id) === String(id); })[0];
    if (!e) return null; // synced/discarded in another tab: no resurrect
    Object.assign(e, patch);
    await queueStorePut(e);
    queueSignal(); badge();
    return e;
  }
  function queueUpdate(id, patch) {
    return withQueueLock(function () { return queueUpdateInner(id, patch); });
  }
  function reinjectQueue() {
    // Pending/failed local records stay visible after bootstrap refresh:
    // no silent loss. Server totals update only after sync.
    scopedQueue().forEach(function (e) {
      var local = e.local || {};
      if (local.store && local.record && Array.isArray(S[local.store])) {
        var rec = JSON.parse(JSON.stringify(local.record));
        rec._offlinePending = e.status !== "failed";
        rec._syncFailed = e.status === "failed";
        rec._syncReason = e.reason || "";
        var ix = S[local.store].findIndex(function (r) {
          return String(r.id) === String(rec.id); });
        if (ix >= 0) S[local.store][ix] = rec;
        else S[local.store].unshift(rec);
      }
      if (local.replaceStore && local.replaceRecord &&
          Array.isArray(S[local.replaceStore])) {
        var rr = JSON.parse(JSON.stringify(local.replaceRecord));
        rr._offlinePending = e.status !== "failed";
        rr._syncFailed = e.status === "failed";
        rr._syncReason = e.reason || "";
        var jx = S[local.replaceStore].findIndex(function (r) {
          return String(r.id) === String(rr.id); });
        if (jx >= 0) S[local.replaceStore][jx] = rr;
        else S[local.replaceStore].unshift(rr);
      }
      if (local.removeStore && local.removeId && Array.isArray(S[local.removeStore]))
        S[local.removeStore] = S[local.removeStore].filter(function (r) {
          return String(r.id) !== String(local.removeId); });
    });
  }
  function syncResponseError(entry, res) {
    /* A 2xx alone is NOT proof the database saved anything (empty
       body, HTML shell from a partial deploy, wrong route). The
       queue row is removed only when the server confirms the exact
       record; otherwise it stays in Sync Failed with this cause. */
    if (!res || typeof res !== "object" || !Object.keys(res).length)
      return "Server did not confirm this save (empty response) — it was not synced. Check hosting/deploy, then Retry.";
    if (entry.kind === "sale") {
      var inv = res.invoice;
      if (!inv || inv.id == null || !inv.invoice_no)
        return "Server did not confirm this sale (no invoice number returned) — it was not synced. Check hosting/deploy, then Retry.";
      var want = (entry.body && entry.body.status) || "completed";
      if (inv.status && inv.status !== want)
        return "Server returned invoice " + inv.invoice_no + " with status " +
          inv.status + ", not " + want + " — kept in Sync Failed for checking.";
      return null;
    }
    if (entry.kind === "purchase") {
      var pur = res.purchase;
      if (!pur || pur.id == null || !(pur.purchase_no || pur.invoice_no))
        return "Server did not confirm this purchase (no purchase number returned) — it was not synced. Check hosting/deploy, then Retry.";
      return null;
    }
    var row = res.exchange || res.collection || res.payment ||
      res.supplier_payment || res.data || res;
    if (res.ok === true || (row && row.id != null)) return null;
    return "Server did not confirm this save — it was not synced. Check hosting/deploy, then Retry.";
  }
  async function syncQueue(opts) {
    opts = opts || {};
    await queueLoad();
    if (!token || queueSyncing) return { synced: 0, failed: 0, pending: queueCount() };
    if (!online && !opts.force) return { synced: 0, failed: 0, pending: queueCount() };
    /* One tab syncs at a time; the other tab keeps its queue merged
       and retries later. Same idempotency keys make any overlap safe. */
    var locked = await withQueueLock(function () {
      return syncQueueLocked(opts); }, true);
    if (locked == null)
      return { synced: 0, failed: 0, pending: queueCount() };
    return locked;
  }
  async function syncQueueLocked(opts) {
    opts = opts || {};
    await queueRefresh(); // include sales queued in other tabs
    if (!token || queueSyncing) return { synced: 0, failed: 0, pending: queueCount() };
    if (!online && !opts.force) return { synced: 0, failed: 0, pending: queueCount() };
    queueSyncing = true; syncing++; badge();
    var synced = 0, failed = 0;
    try {
      var rows = scopedQueue().filter(function (e) {
        return opts.onlyId ? e.id === opts.onlyId
          : (e.status === "pending" || opts.includeFailed); });
      for (var i = 0; i < rows.length; i++) {
        var e = rows[i];
        try {
          var res = await api(e.path, { method: e.method || "POST",
            body: e.body, timeout: 15000 });
          var confirmErr = syncResponseError(e, res);
          if (confirmErr) throw Object.assign(new Error(confirmErr),
            { code: "SYNC_NOT_CONFIRMED", status: 422 });
          var kind2 = e.kind === "purchase" ? "purchase" : "sale";
          var srv = serverRecord(res, kind2);
          if (srv && e.local && e.local.store && e.local.record) {
            var exact = reconcileLocal(e.local.store, e.local.record.id, srv);
            if (exact && window.toast)
              toast("Offline " + (e.label || "save") + " synced — server no " +
                exact.no + (e.local.record.no && e.local.record.no !== exact.no
                  ? " (printed local no " + e.local.record.no + ")" : ""));
          }
          if (res && res.exchange && Array.isArray(S.exchanges)) {
            var ex = res.exchange;
            var exIx = S.exchanges.findIndex(function (r) {
              return String(r.invoiceId || "") === String(ex.invoice_id || ""); });
            var exRec = { id: sid(ex.id), no: ex.exchange_no || ex.no || "",
              date: String(ex.exchange_date || ex.date || "").slice(0, 10),
              invoiceId: sid(ex.invoice_id), invoiceNo: ex.invoice_no || "",
              diff: num(ex.diff), cashDiff: num(ex.cash_diff),
              vatDiff: num(ex.vat_diff), transportDiff: num(ex.transport_diff),
              pointsDiff: 0,
              user: ex.created_by_name || "", userId: ex.created_by_username || "" };
            if (exIx >= 0) Object.assign(S.exchanges[exIx], exRec);
            else S.exchanges.unshift(exRec);
          }
          await queueRemoveInner(e.id);
          synced++;
        } catch (err) {
          if (isOffline(err)) {
            await queueUpdateInner(e.id, { status: "pending",
              attempts: (e.attempts || 0) + 1, reason: DOWN_MSG });
            break; // still down: keep order, retry on recovery
          }
          await queueUpdateInner(e.id, { status: "failed",
            attempts: (e.attempts || 0) + 1,
            reason: (err && err.message) || "Server rejected this save" });
          failed++;
        }
      }
    } finally { queueSyncing = false; syncing--; badge(); }
    if (synced && window.toast) toast("Offline saves synced");
    if (failed && window.toast)
      toast("Some saves could not sync — open Settings > Sync Failed");
    if (synced || failed) refresh(true, true);
    else if (window.render && location.hash.indexOf("syncfailed") >= 0)
      render(false);
    return { synced: synced, failed: failed, pending: queueCount() };
  }
  async function queueDiscard(id) {
    await queueRefresh();
    var e = queueCache.filter(function (x) { return x.id === id; })[0];
    if (!e || !queueScopeOk(e)) throw new Error("Sync item not found");
    if (!canSyncFailed("delete"))
      throw new Error("Sync Failed delete permission required — ask Admin");
    if (e.status !== "failed")
      throw new Error("Pending saves cannot be discarded — they may already have reached the server. Retry first.");
    // Remove the local pending record; cash/stock already handed over
    // must be checked manually (warned in the confirm dialog).
    var local = e.local || {};
    if (local.store && local.record && Array.isArray(S[local.store]))
      S[local.store] = S[local.store].filter(function (r) {
        return String(r.id) !== String(local.record.id); });
    await queueRemove(id);
    refreshSoon();
    return true;
  }
  function lockedCheck(branchId, accountId, date, label) {
    // Frontend pre-check from bootstrap closing balances; backend is
    // the authority. Returns reason string or null.
    if (!date) return null;
    var me = currentUserRow() || {};
    var rows = S.closingBalances || [];
    for (var i = 0; i < rows.length; i++) {
      var c = rows[i];
      if (String(c.status || "").toLowerCase() !== "locked") continue;
      if (String(c.shopId) !== String(branchId)) continue;
      var cDate = String(c.date || c.periodDate || "").slice(0, 10);
      if (c.salesmanId) {
        if (String(c.salesmanId) === String(me.apiId || "") && cDate === date)
          return "Your day closing for " + date + " is locked. Ask Admin to unlock it, or use a later date.";
        continue;
      }
      if (c.accountId && accountId && String(c.accountId) !== String(accountId))
        continue;
      if (cDate >= date)
        return "Period is locked up to " + cDate + " for this branch. Ask Admin to unlock it, or use a later date.";
    }
    return null;
  }
  function lockedPopup(reason) {
    if (window.openModal) openModal("Period is locked",
      '<p style="margin:0 0 8px">' + escHtml(reason || "This period is locked.") + '</p>' +
      '<p style="margin:0">Admin must unlock the closing first (Closing Balance &gt; Unlock). Nothing was saved.</p>' +
      '<div class="modalfoot"><button type="button" class="btn" onclick="App.closeModal()">OK</button></div>');
    else if (window.toast) toast(reason);
    return false;
  }

  async function api(path, opts) {
    opts = opts || {};
    if (!isMoneyCall(path, opts) || !opts.body) return apiRaw(path, opts);
    var sig = attemptSignature(path, opts);
    if (attemptFlight[sig]) return attemptFlight[sig];
    if (!opts.body.idempotency_key)
      opts.body.idempotency_key = attemptKeys[sig] || newIdemKey();
    attemptKeys[sig] = opts.body.idempotency_key;
    opts.body.client_uuid = opts.body.idempotency_key;
    var promise = apiRaw(path, opts).then(function (result) {
      /* Success ends this attempt: a later identical save is a new
         sale/payment and must reach the server with a fresh key. */
      delete attemptKeys[sig];
      return result;
    }).finally(function () { delete attemptFlight[sig]; });
    attemptFlight[sig] = promise;
    return promise;
  }

  /* ---------- mapping API rows -> UI state shapes ---------- */
  var sid = function (v) { return v == null ? "" : String(v); };
  /* Mirror of backend auditModule(): action prefix -> module key. */
  function logModuleFromAction(action) {
    var a = String(action || "");
    if (/^(Sale|Invoice|Draft|Collection|Exchange|Advance Booking|Booking|Due)/.test(a)) return "invoice";
    if (/^Quotation/.test(a)) return "morefeatures";
    if (/^(Purchase|Supplier Payment|Supplier Refund)/.test(a)) return "purchase";
    if (/^(Supplier|Customer)/.test(a)) return "crm";
    if (/^(Product|Stock Update|Discount|Category\/Unit|Custom Barcode|Challan|Barcode)/.test(a)) return "product";
    if (/^(Stock Transfer|Warehouse|Rack|Product Rack|Product Bin)/.test(a)) return "warehouse";
    if (/^(Employee|Attendance|Leave|Salary|Payroll|HRM|Shift Swap)/.test(a)) return "hrm";
    if (/^(Expense|Account|Transfer|Opening Balance|Closing Balance|Counter|Cashier)/.test(a)) return "accounts";
    return "settings";
  }
  var num = function (v) { return Number(v) || 0; };
  var cap = function (s) { s = String(s || ""); return s.charAt(0).toUpperCase() + s.slice(1); };
  function mapUser(u) {
    var role = u.role === "superadmin" ? "Super Admin" : cap(u.role || "staff");
    return { id: u.username, userId: u.username, apiId: u.id, name: u.full_name || u.username,
      contact: u.mobile || u.email || "", mobile: u.mobile || "", email: u.email || "", role: role, roleId: u.role_id ? sid(u.role_id) : null,
      roleName: u.role_name || null, status: cap(u.status || "active"),
      shopId: sid(u.branch_id),
      shopIds: (role === "Admin" || role === "Super Admin") ? ["all"]
        : ((u.branch_ids && u.branch_ids.length) ? u.branch_ids.map(sid)
          : (u.branch_id ? [sid(u.branch_id)] : [])),
      permissions: (function(){var p=u.permissions;
        if(typeof p==="string"){try{p=JSON.parse(p)}catch(e){p={}}}
        // Exact saved ticks only. The deploy migration backfills a
        // legacy Admin once; after that unticking really removes.
        return p||{};})(),
      canCreateUsers: role === "Super Admin" || !!u.can_create_users,
      createdBy: u.created_by, passwordSet: true };
  }
  function mapInvoice(r, kind) {
    return { id: sid(r.id), shopId: sid(r.branch_id), no: r.invoice_no || r.purchase_no,
      date: String(r.sale_date || r.purchase_date || r.created_at || "").slice(0, 10),
      time: fmtDhakaTime12(r.created_at),
      customer: r.customer_name || r.supplier_name || "Walk-in Customer",
      customerId: r.customer_id != null ? sid(r.customer_id) : "",
      supplier: r.supplier_name || r.customer_name || "",
      supplierId: r.supplier_id != null ? sid(r.supplier_id) : "",
      warehouseId: r.warehouse_id != null ? sid(r.warehouse_id) : "",
      warehouseName: r.warehouse_name || "",
      accountId: r.account_id != null ? sid(r.account_id) : "",
      initialPayment: r.initial_payment != null ? num(r.initial_payment) : null,
      contact: r.customer_mobile || r.supplier_mobile || "", address: r.customer_address || r.supplier_address || "",
      group: r.purchase_group || r.group || "General", user: r.created_by_name || "", userId: r.created_by_username || "", createdById: r.created_by != null ? r.created_by : null, createdAt: r.created_at || "",
      items: (r.items || []).map(function (i) {
        return { productId: i.product_id != null ? sid(i.product_id) : "",
          name: i.product_name, code: i.barcode || "", price: num(i.price),
          rate: num(i.rate), discAmt: num(i.discount), sell: num(i.rate),
          buy: num(i.buy_price), qty: num(i.qty), group: i.group_name || i.group || "",
          note: i.note || "",
          desc: i.note || i.description || "", returnedQty: num(i.returned_qty) }; }),
      prevDue: num(r.previous_due), discount: num(r.discount), transport: num(r.transport),
      vat: num(r.vat), lineTotal: num(r.subtotal), totalBill: num(r.total_bill != null ? r.total_bill : r.total_amount),
      payment: num(r.payment), due: num(r.due), totalDue: num(r.total_due != null ? r.total_due : r.due),
      receive: num(r.receive), change: num(r.change_amount),
      account: r.account_name || "Cash", category: r.expense_category || "",
      note: r.customer_note || r.supplier_note || "", dueDate: String(r.due_collection_date || "").slice(0,10), challan: r.challan_no || "",
      payments: num(r.payment) > 0 ? [{ date: String(r.sale_date || r.purchase_date || "").slice(0, 10),
        account: r.account_name || "Cash", amount: num(r.payment) }] : [],
      pointEarned: 0, pointsUsed: 0, totalPoint: null,
      customerPoints: null,
      status: r.status,
      returnedAmount: num(r.returned_amount), returnDate: String(r.return_date || "").slice(0,10),
      returnedQty: (r.items || []).reduce(function (a, i) { return a + num(i.returned_qty); }, 0),
      returnUser: r.returned_by_name || "", returnedBy: r.returned_by_name || "",
      returnedById: r.returned_by_resolved != null ? r.returned_by_resolved : (r.returned_by != null ? r.returned_by : null),
      returnedByUsername: r.returned_by_username || "" };
  }
  function validateBootstrap(b) {
    var bad = function () {
      var e = new Error(DOWN_MSG); e.isDown = true; return e; };
    if (!b || typeof b !== "object" || Array.isArray(b)) throw bad();
    if (!b.user || typeof b.user !== "object" || !b.user.username) throw bad();
    if (!Array.isArray(b.branches) || !b.branches.length) throw bad();
    // Core identity/branch shape is mandatory. Optional sections,
    // when present, must be arrays; a missing section stays empty
    // (initial state has no demo rows to leak).
    ["users", "products", "customers", "suppliers", "accounts",
     "invoices", "purchases", "collections", "expenses"].forEach(
      function (k) { if (b[k] != null && !Array.isArray(b[k])) throw bad(); });
    if (b.settings != null && (typeof b.settings !== "object" ||
        Array.isArray(b.settings))) throw bad();
    return b;
  }
  function applyBootstrap(b) {
    // Optional-module failures arrive as safe per-section reasons;
    // the module page shows the exact cause, everything else works.
    window.AD360_SECTION_ERRORS = b.section_errors || {};
    // Loans module was removed: old local loan rows must never leak
    // into Statement/cash events.
    S.loansReceive = []; S.loansReturn = [];
    if (b.branches && b.branches.length)
      S.shops = b.branches.map(function (x) { return { id: sid(x.id), name: x.name,
        code: x.code || "", address: x.address || "", mobile: x.mobile || "",
        status: cap(x.status || "active") }; });
    if (b.users && b.users.length) {
      var me = mapUser(b.user);
      S.users = b.users.map(mapUser);
      if (!S.users.some(function (u) { return u.id === me.id; })) S.users.unshift(me);
      else S.users = S.users.map(function (u) {
        if (u.id !== me.id) return u;
        var keepIds = u.shopIds;
        var merged = Object.assign(u, me);
        if ((!merged.shopIds || !merged.shopIds.length) && keepIds && keepIds.length)
          merged.shopIds = keepIds;
        return merged; });
    } else if (b.user) S.users = [mapUser(b.user)];
    if (b.user) {
      S.currentUserId = b.user.username;
      /* Preserve the branch the user selected (incl. All Branches for
         multi-branch users) across bootstrap refreshes; only fall back
         when it is no longer assigned. */
      var allowedIds = (b.user.branches || []).map(function (x) { return sid(x.id); });
      if (S.activeShopId === "all" && allowedIds.length > 1) { /* keep All */ }
      else if (allowedIds.indexOf(S.activeShopId) >= 0) { /* keep branch */ }
      else S.activeShopId = (b.user.role === "admin" || b.user.role === "superadmin") && allowedIds.length > 1
        ? "all" : sid(b.current_branch_id || allowedIds[0] || "");
    }
    if (b.products) {
      S.products = b.products.map(function (p) {
        var shops = {}, total = 0;
        (p.stock || []).forEach(function (s) {
          shops[sid(s.branch_id)] = { qty: num(s.qty), reserved: num(s.reserved_qty), discount: num(s.discount), discountUnit: "৳" };
          total += num(s.qty); });
        return { id: sid(p.id), name: p.name, code: p.barcode, group: p.group_name || "General",
          supplier: p.supplier_name || "", unit: p.unit || "Pcs", alert: num(p.alert_qty),
          qty: total, purchaseQty: 0, saleQty: 0, damageQty: 0, returnQty: 0,
          buy: num(p.buy_price), sell: num(p.sell_price), desc: p.description || "",
          discountAmount: Object.keys(shops).reduce(function (a, k) {
            return Math.max(a, num(shops[k].discount)); }, 0),
          variant: "", shops: shops }; });
      barcodeCache = {};
      S.products.forEach(function (p) { barcodeCache[p.code] = p; });
    }
    if (b.customers) S.customers = b.customers.map(function (c) {
      return { id: sid(c.id), shopId: sid(c.branch_id), name: c.name, group: c.group_name || "General", type: "Retail",
        email: c.email || "", mobile: c.mobile || "", address: c.address || "", idcard: "",
        opening: num(c.opening_due), openingAllocated: num(c.opening_allocated), previousDue: num(c.previous_due != null ? c.previous_due : c.opening_due),
        point: 0 }; });
    if (b.suppliers) S.suppliers = b.suppliers.map(function (s) {
      return { id: sid(s.id), shopId: sid(s.branch_id), name: s.company_name, company: s.company_name,
        proprietor: s.proprietor_name || "", group: s.group_name || "General",
        type: s.group_name || "General", email: s.email || "", mobile: s.mobile || "",
        address: s.address || "", idcard: "", opening: num(s.opening_due), openingAllocated: num(s.opening_allocated),
        previousDue: num(s.total_due != null ? s.total_due : s.opening_due) }; });
    if (b.accounts) S.accounts = b.accounts.map(function (a) {
      return { id: sid(a.id), name: a.name, number: a.number || "",
        shopId: sid(a.branch_id), balance: num(a.balance),
        desc: a.type || "", opening: num(a.opening_balance), icon: a.icon || "" }; });
    window.AD360_INVOICES_LOADED = !!b.invoices;
    window.AD360_POS_TODAY_SALES = b.pos_today_sales
      ? b.pos_today_sales.map(function (r) {
          return { branchId: sid(r.branch_id), total: num(r.total),
            date: dhakaToday() }; })
      : null;
    if (b.invoices) {
      S.invoices = b.invoices.filter(function (r) { return r.status === "completed"; })
        .map(function (r) { return mapInvoice(r, "sale"); });
      S.returns = b.invoices.filter(function (r) { return r.status === "returned"; })
        .map(function (r) { var m = mapInvoice(r, "sale"); if (!m.returnDate) m.returnDate = m.date; return m; });
      S.recycle = b.invoices.filter(function (r) { return r.status === "deleted"; })
        .map(function (r) { return mapInvoice(r, "sale"); });
    }
    if (b.purchases) S.purchases = b.purchases.map(function (r) { return mapInvoice(r, "purchase"); });
    if (b.collections) S.collections = b.collections.map(function (c) {
      return { id: sid(c.id), shopId: sid(c.branch_id), customer: c.customer_name || "",
        customerId: sid(c.customer_id), accountId: sid(c.account_id),
        _openingApplied: num(c.opening_applied),
        mobile: c.customer_mobile || "",
        date: String(c.collection_date || "").slice(0, 10),
        time: fmtDhakaTime12(c.created_at),
        category: c.category || "Due Collection",
        account: c.account_name || "Cash", amount: num(c.amount), desc: c.note || "",
        user: c.created_by_name || "",
        prevDue: c.previous_due == null ? null : num(c.previous_due),
        remainingDue: c.remaining_due == null ? null : num(c.remaining_due),
        // Server already allocated this collection to opening due /
        // invoice payment+due. Marking it applied stops customerDue()
        // subtracting it a second time after bootstrap refresh (that
        // hid the remaining due and the Pay button after partial pay).
        _appliedParts: [{ invoiceId: "", amount: num(c.amount), server: true }] }; });
    if (b.expenses) S.expenses = b.expenses.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), date: String(x.expense_date || "").slice(0, 10),
        account: x.account_name || "Cash", accountId: sid(x.account_id),
        desc: x.title || x.note || "",
        amount: num(x.amount), category: x.category || "Business Expense" }; });
    if (b.supplier_payments) S.supplierPayments = b.supplier_payments.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), supplier: x.supplier_name || "",
        supplierId: sid(x.supplier_id), purchaseId: sid(x.purchase_id),
        accountId: sid(x.account_id), _openingApplied: num(x.opening_applied),
        _appliedParts: num(x.opening_applied) > 0 ? [{ opening: num(x.opening_applied) }] : [],
        invoiceId: x.purchase_no || "", category: x.expense_category || "Supplier Payment",
        group: x.supplier_group || "",
        desc: x.note || "", account: x.account_name || "Cash", amount: num(x.amount),
        date: String(x.payment_date || "").slice(0, 10) }; });
    if (b.transfers) S.transfers = b.transfers.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), date: String(x.transfer_date || "").slice(0, 10),
        from: x.from_account_name || "", to: x.to_account_name || "",
        fromAccountId: sid(x.from_account_id), toAccountId: sid(x.to_account_id),
        method: x.method || "Cash", amount: num(x.amount), desc: x.note || "", ref: x.reference || "" }; });
    if (b.drafts) S.drafts = b.drafts.map(function (r) {
      var m = mapInvoice(r, "sale");
      return { id: sid(r.id), no: r.invoice_no || "", kind: "sale", party: m.customer,
        phone: r.customer_mobile || m.contact || "", shopId: m.shopId,
        items: m.items, total: num(r.total_bill), savedBy: r.created_by_name || "",
        createdById: r.created_by, savedAt: String(r.created_at || m.date || "").replace("T", " ").slice(0, 16),
        draft: { kind: "sale", shopId: m.shopId, party: m.customer, partyId: m.customerId, account: m.account, accountId: m.accountId,
          category: r.account || "sale", items: m.items, discount: m.discount, discUnit: "৳",
          transport: m.transport, transUnit: "৳", vat: m.vat, vatUnit: "৳",
          payment: num(r.payment), receive: num(r.receive), paymentManual: num(r.payment) > 0,
          receiveManual: num(r.receive) > 0, note: m.note || r.customer_note || "",
          dueDate: String(r.due_collection_date || "").slice(0, 10) } }; });
    if (b.purchase_drafts) {
      var pdrafts = b.purchase_drafts.map(function (r) {
        var p = r.payload;
        if (typeof p === "string") { try { p = JSON.parse(p); } catch (e) { p = {}; } }
        p = p && typeof p === "object" ? p : {};
        p.kind = "purchase"; p.shopId = sid(r.branch_id);
        if (r.supplier_id) p.partyId = sid(r.supplier_id);
        if (r.supplier_name) p.party = r.supplier_name;
        return { id: "pd" + r.id, no: "PDRAFT-" + r.id, kind: "purchase",
          party: r.supplier_name || p.party || "", shopId: sid(r.branch_id),
          items: p.items || [], total: num(r.total),
          savedBy: r.created_by_name || "",
          savedAt: String(r.updated_at || r.created_at || "").replace("T", " ").slice(0, 16),
          draft: p }; });
      S.drafts = pdrafts.concat((S.drafts || []).filter(function (x) {
        return x.kind !== "purchase"; })); }
    if (b.invoice_edit_log) {
      var byDoc = {};
      b.invoice_edit_log.forEach(function (r) {
        var k = (r.doc_type || "") + "|" + r.doc_no + "|" + (r.branch_id || "");
        if (!byDoc[k]) byDoc[k] = { no: r.doc_no, shopId: sid(r.branch_id),
          when: String(r.created_at || "").replace("T", " ").slice(0, 16),
          by: r.edited_by_name || "", times: 0 };
        byDoc[k].times++; });
      S.editLog = Object.keys(byDoc).map(function (k) { return byDoc[k]; }); }
    if (b.product_groups && b.product_groups.length)
      S.prodGroups = b.product_groups.map(function (g) { return { id: sid(g.id), name: g.name }; });
    if (b.product_units && b.product_units.length)
      S.units = b.product_units.map(function (g) { return { id: sid(g.id), name: g.name }; });
    if (b.customer_groups && b.customer_groups.length)
      S.groups = b.customer_groups.map(function (g) { return { id: sid(g.id), name: g.name, desc: "" }; });
    if (b.supplier_groups && b.supplier_groups.length)
      S.supplierGroups = b.supplier_groups.map(function (g, i) { return { id: "sg" + i, name: g.name }; });
    if (b.income_heads && b.income_heads.length)
      S.incomeCats = b.income_heads.map(function (g, i) { return { id: "ic" + i, name: g.name }; });
    if (b.expense_heads && b.expense_heads.length)
      S.expenseCats = b.expense_heads.map(function (g, i) { return { id: "ec" + i, name: g.name }; });
    if (b.expense_subheads && b.expense_subheads.length)
      S.expenseSubCats = b.expense_subheads.map(function (g, i) {
        return { id: "es" + i, cat: "", name: g.name }; });
    if (b.stock_updates) S.stockUpdates = b.stock_updates.map(function (x) {
      return { id: sid(x.id), date: String(x.created_at || "").slice(0, 10),
        product: x.product_name, code: x.barcode || "", shopId: sid(x.branch_id),
        qty: num(x.qty_added), newStock: num(x.new_stock), user: x.updated_by || "", userId: "" }; });
    if (b.discount_updates) S.discountUpdates = b.discount_updates.map(function (x) {
      return { id: sid(x.id), date: String(x.created_at || "").slice(0, 10),
        product: x.product_name, code: x.barcode || "", shopId: sid(x.branch_id),
        discount: num(x.discount), newPrice: num(x.new_price), user: x.updated_by || "", userId: "" }; });
    if (b.logs) S.logs = b.logs.map(function (l) {
      var meta = l.meta;
      if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch (e) { meta = null; } }
      meta = meta && typeof meta === "object" ? meta : {};
      /* Real module from audit meta; older rows (no meta) derive it
         from the action name — never hardcode "settings". */
      var mod = meta.module || logModuleFromAction(l.action);
      var role = l.role_name || meta.role || l.user_role || "";
      role = role === "superadmin" ? "Super Admin" : role === "admin" ? "Admin"
        : role === "manager" ? "Manager" : role === "staff" ? "Staff" : role;
      return { id: sid(l.id), shopId: sid(l.branch_id), branchName: l.branch_name || "",
        ts: Date.parse(l.created_at) || Date.now(),
        userId: l.username || "", userName: l.user_name || "", role: role,
        module: mod, action: l.action || "", details: l.details || "",
        record: meta.record || meta.invoice_no || meta.purchase_no || "",
        amount: meta.amount != null ? num(meta.amount)
          : meta.total_bill != null ? num(meta.total_bill) : null,
        before: meta.before != null ? meta.before : null,
        after: meta.after != null ? meta.after : null,
        ip: l.ip || "", device: meta.device || "", meta: meta }; });
    if (b.deleted_reports) S.deletedReports = b.deleted_reports.map(function (d) {
      return { id: sid(d.id), shopId: sid(d.branch_id), type: d.record_type || "",
        recordId: d.record_id, recordNo: d.record_no || "", party: d.party_name || "",
        amount: num(d.amount), due: num(d.due_amount), detail: d.detail || "",
        cause: d.cause || "", userName: d.deleted_by_name || "",
        userId: d.deleted_by_username || "",
        ts: Date.parse(d.deleted_at) || Date.now() }; });
    if (Array.isArray(b.roles)) S.roles = b.roles.map(function (r) {
      var perms = r.permissions;
      if (typeof perms === "string") { try { perms = JSON.parse(perms); } catch (e) { perms = null; } }
      return { id: sid(r.id), slug: r.slug, name: r.name,
        baseRole: r.base_role === "superadmin" ? "Super Admin" : cap(r.base_role || "staff"), isSystem: !!r.is_system,
        permissions: perms || null, userCount: num(r.user_count) }; });
    if (b.transfer_branches) S.transferBranches = b.transfer_branches.map(function (x) {
      return { id: sid(x.id), name: x.name, code: x.code || "",
        address: x.address || "", mobile: x.mobile || "",
        status: cap(x.status || "active") }; });
    if (b.warehouses) S.warehouses = b.warehouses.map(function (w) {
      return { id: sid(w.id), shopId: sid(w.branch_id), name: w.name,
        code: w.code || "", type: w.warehouse_type || "Main Warehouse",
        address: w.address || "", phone: w.phone || "",
        manager: w.manager_name || "",
        capacity: w.capacity == null ? null : num(w.capacity),
        totalProducts: num(w.total_products), totalQty: num(w.total_qty),
        stockValue: num(w.stock_value), lowStock: num(w.low_stock_count),
        status: cap(w.status || "active") }; });
    if (b.warehouse_stock) S.warehouseStock = b.warehouse_stock.map(function (x) {
      return { warehouseId: sid(x.warehouse_id), warehouseName: x.warehouse_name || "",
        warehouseCode: x.warehouse_code || "", productId: sid(x.product_id),
        productName: x.product_name || "", barcode: x.barcode || "",
        shopId: sid(x.branch_id), qty: num(x.qty),
        buyPrice: num(x.buy_price), sellPrice: num(x.sell_price),
        alertQty: num(x.alert_qty) }; });
    if (b.delivery_men) S.deliveryMen = b.delivery_men.map(function (d) {
      return { id: sid(d.id), name: d.name || "", phone: d.phone || "",
        status: cap(d.status || "active") }; });
    if (b.stock_transfers) S.stockTransfers = b.stock_transfers.map(function (t) {
      return { id: sid(t.id), no: t.transfer_no || "", fromShopId: sid(t.from_branch_id),
        toShopId: sid(t.to_branch_id), warehouseId: sid(t.warehouse_id),
        fromWarehouseId: sid(t.from_warehouse_id),
        fromWarehouseName: t.from_warehouse_name || "",
        toWarehouseId: sid(t.to_warehouse_id),
        toWarehouseName: t.to_warehouse_name || "",
        status: t.status, note: t.note || "",
        referenceNo: t.reference_no || "", driver: t.delivery_man_name || t.driver_name || "",
        deliveryManId: sid(t.delivery_man_id),
        deliveryMan: t.delivery_man_name || t.driver_name || "",
        deliveryManPhone: t.delivery_man_phone || "",
        transportCost: num(t.transport_cost),
        discrepancyNote: t.discrepancy_note || "",
        createdBy: t.created_by_name || t.created_by_username || "",
        createdByUsername: t.created_by_username || "",
        approvedBy: t.approved_by_name || t.approved_by_username || "",
        approvedByUsername: t.approved_by_username || "",
        dispatchedBy: t.dispatched_by_name || "",
        receivedBy: t.received_by_name || "",
        date: String(t.transfer_date || t.created_at || "").slice(0, 10),
        items: (t.items || []).map(function (i) { return {
          id: sid(i.id), productId: sid(i.product_id), name: i.product_name,
          qty: num(i.qty), barcode: i.barcode || "", batch: i.batch_no || "",
          receivedQty: i.received_qty == null ? null : num(i.received_qty),
          damageQty: num(i.damage_qty), shortQty: num(i.short_qty),
          sourceBefore: i.source_before == null ? null : num(i.source_before),
          sourceAfter: i.source_after == null ? null : num(i.source_after),
          destBefore: i.dest_before == null ? null : num(i.dest_before),
          destAfter: i.dest_after == null ? null : num(i.dest_after),
          buyPrice: num(i.buy_price), sellPrice: num(i.sell_price),
          discrepancyNote: i.discrepancy_note || "" }; }) }; });
    if (b.opening_balances) S.openingBalances = b.opening_balances.map(function (o) {
      return { id: sid(o.id), shopId: sid(o.branch_id), accountId: sid(o.account_id),
        account: o.account_name || "", customerId: sid(o.customer_id),
        customer: o.customer_name || "", supplierId: sid(o.supplier_id),
        supplier: o.supplier_name || "", type: o.balance_type,
        date: String(o.entry_date || "").slice(0, 10), amount: num(o.amount),
        direction: o.direction, note: o.note || "", applied: !!o.applied,
        salesmanId: sid(o.salesman_user_id), salesman: o.salesman_name || "",
        shiftName: o.shift_name || "", receivedFrom: o.received_from || "",
        sourceClosingId: sid(o.source_closing_id),
        createdBy: o.created_by_name || "" }; });
    if (b.opening_adjustments) S.openingAdjustments = b.opening_adjustments.map(function (a) {
      return { id: sid(a.id), openingId: sid(a.opening_balance_id),
        shopId: sid(a.branch_id), branch: a.branch_name || "",
        salesmanId: sid(a.salesman_user_id), salesman: a.salesman_name || "",
        username: a.salesman_username || "",
        date: String(a.entry_date || "").slice(0, 10),
        shiftName: a.shift_name || "", oldAmount: num(a.old_amount),
        newAmount: num(a.new_amount), cause: a.cause || "",
        admin: a.admin_name || "", adminUsername: a.admin_username || "",
        createdAt: String(a.created_at || "").slice(0, 16).replace("T", " ") }; });
    if (b.closing_balances) S.closingBalances = b.closing_balances.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), accountId: sid(x.account_id),
        account: x.account_name || "", periodType: x.period_type,
        date: String(x.period_date || "").slice(0, 10),
        periodStart: String(x.period_start || "").slice(0, 10),
        shiftName: x.shift_name || "", opening: num(x.opening_amount),
        salesmanId: sid(x.salesman_user_id), salesman: x.salesman_name || "",
        sales: num(x.sales_amount), collection: num(x.collection_amount),
        expense: num(x.expense_amount), otherIn: num(x.other_in),
        otherOut: num(x.other_out),
        totalIn: num(x.total_in), totalOut: num(x.total_out),
        closing: num(x.closing_amount),
        physical: x.physical_cash == null ? null : num(x.physical_cash),
        difference: num(x.difference), reason: x.difference_reason || "",
        status: x.status, submittedTo: x.submitted_to || "",
        handoverStatus: x.handover_status || "pending",
        lockedBy: x.locked_by_name || "",
        createdBy: x.created_by_name || "" }; });
    if (b.cashier_shifts) S.cashierShifts = b.cashier_shifts.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), userName: x.user_name || "",
        account: x.account_name || "Cash", opening: num(x.opening_cash),
        expected: x.expected_cash != null ? num(x.expected_cash) : (x.live_expected_cash == null ? null : num(x.live_expected_cash)),
        counted: x.counted_cash == null ? null : num(x.counted_cash),
        difference: x.difference == null ? null : num(x.difference),
        status: x.status, openedAt: String(x.opened_at || "").slice(0, 16).replace("T", " "),
        closedAt: String(x.closed_at || "").slice(0, 16).replace("T", " ") }; });
    if (b.employees) S.staff = b.employees.map(function (e) {
      return { id: sid(e.id), shopId: sid(e.branch_id), name: e.name,
        empId: e.employee_code || "", photo: e.photo_url || "",
        mobile: e.phone || "", email: e.email || "", desig: e.designation || "",
        dept: e.department || "", salary: num(e.salary),
        basic: num(e.basic_salary), houseRent: num(e.house_rent),
        medical: num(e.medical_allowance), transport: num(e.transport_allowance),
        otherAllowance: num(e.other_allowance), tax: num(e.tax_deduction),
        pf: num(e.pf_deduction), emergency: e.emergency_contact || "",
        nid: e.nid || "", empType: e.employment_type || "Full Time",
        payMethod: e.payment_method || "Cash", bankName: e.bank_name || "",
        bankAccount: e.bank_account || "", mobileBanking: e.mobile_banking_no || "",
        leaveBalance: num(e.leave_balance),
        guarantorName: e.guarantor_name || "", guarantorPhone: e.guarantor_phone || "",
        guarantorRelation: e.guarantor_relation || "", guarantorNid: e.guarantor_nid || "",
        payType: e.pay_type || "Fixed", hourlyRate: num(e.hourly_rate),
        dailyRate: num(e.daily_rate), shiftName: e.shift_name || "Full-Day",
        weeklyOffDay: e.weekly_off_day == null ? "" : num(e.weekly_off_day),
        userId: e.user_id ? sid(e.user_id) : "",
        join: String(e.join_date || "").slice(0, 10),
        exitDate: String(e.exit_date || "").slice(0, 10),
        status: cap(e.status || "active"), address: "" }; });
    if (b.attendance) S.attendance = b.attendance.map(function (a) {
      return { id: sid(a.id), shopId: sid(a.branch_id), employeeId: sid(a.employee_id),
        staff: a.employee_name || "", date: String(a.att_date || "").slice(0, 10),
        status: cap(String(a.status || "present").replace(/_/g, " ")),
        checkIn: String(a.check_in || "").slice(0, 5),
        checkOut: String(a.check_out || "").slice(0, 5),
        shiftName: a.shift_name || "", breakOut: String(a.break_out || "").slice(0, 5),
        breakIn: String(a.break_in || "").slice(0, 5), breakMinutes: num(a.break_minutes),
        workingMinutes: num(a.working_minutes), overtimeMinutes: num(a.overtime_minutes) }; });
    if (b.salary_payments) S.staffPayments = b.salary_payments.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), staff: x.employee_name || "",
        employeeId: sid(x.employee_id),
        payrollItemId: x.payroll_item_id != null ? sid(x.payroll_item_id) : "",
        date: String(x.payment_date || "").slice(0, 10), month: x.month_label || "",
        category: "Salary", account: "",
        amount: num(x.amount), desc: x.note || "Monthly salary", desig: "",
        payMethod: x.payment_method || "Cash", txnRef: x.transaction_ref || "",
        payStatus: x.status || "paid" }; });
    S.hrmShiftSettings = (b.hrm_shift_settings || []).map(function (x) {
      return { shopId: sid(x.branch_id), start: String(x.start_time || "09:00").slice(0, 5),
        end: String(x.end_time || "18:00").slice(0, 5), grace: num(x.grace_minutes),
        halfDay: num(x.half_day_minutes), latePenalty: num(x.late_penalty),
        overtimeRate: num(x.overtime_rate), weekend: x.weekend_days || "5" }; });
    S.leaveRequests = (b.leave_requests || []).map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), employeeId: sid(x.employee_id),
        staff: x.employee_name || "", from: String(x.from_date || "").slice(0, 10),
        to: String(x.to_date || "").slice(0, 10), days: num(x.days),
        type: x.leave_type || "Casual", reason: x.reason || "", status: cap(x.status) }; });
    S.holidays = (b.holidays || []).map(function (x) {
      return { id: sid(x.id), shopId: x.branch_id ? sid(x.branch_id) : "",
        date: String(x.holiday_date || "").slice(0, 10), name: x.name }; });
    S.employeeAdvances = (b.employee_advances || []).map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), employeeId: sid(x.employee_id),
        staff: x.employee_name || "", amount: num(x.amount), paid: num(x.paid_amount),
        balance: num(x.balance), installment: num(x.installment), cause: x.cause || "Advance", note: x.note || "",
        date: String(x.advance_date || "").slice(0, 10), status: cap(x.status) }; });
    S.payrolls = (b.payrolls || []).map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), month: x.month_label,
        cycle: x.cycle || "Monthly", periodStart: String(x.period_start || "").slice(0, 10),
        periodEnd: String(x.period_end || "").slice(0, 10),
        status: cap(x.status), gross: num(x.total_gross), additions: num(x.total_additions),
        deductions: num(x.total_deductions), net: num(x.total_net), paid: num(x.total_paid) }; });
    S.payrollItems = (b.payroll_items || []).map(function (x) {
      var bd = x.breakdown; if (typeof bd === "string") { try { bd = JSON.parse(bd); } catch (e) { bd = {}; } }
      return { id: sid(x.id), payrollId: sid(x.payroll_id), shopId: sid(x.branch_id),
        employeeId: sid(x.employee_id), staff: x.employee_name || "",
        empId: x.employee_code || "", desig: x.designation || "", dept: x.department || "",
        gross: num(x.gross), additions: num(x.additions), deductions: num(x.deductions),
        net: num(x.net), paid: num(x.paid_amount), present: num(x.present_days),
        late: num(x.late_days), absent: num(x.absent_days), leave: num(x.leave_days),
        overtime: num(x.overtime_hours), breakdown: bd || {}, status: cap(x.status),
        payMethod: x.payment_method || "", txnRef: x.transaction_ref || "",
        payDate: String(x.payment_date || "").slice(0, 10) }; });
    S.shiftSwaps = (b.shift_swaps || []).map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), employeeId: sid(x.employee_id),
        staff: x.employee_name || "", swapStaff: x.swap_employee_name || "",
        date: String(x.swap_date || "").slice(0, 10), fromShift: x.from_shift || "",
        toShift: x.to_shift || "", reason: x.reason || "", status: cap(x.status) }; });
    S.hrmShifts = (b.hrm_shifts || []).map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), name: x.name,
        start: String(x.start_time || "").slice(0, 5),
        end: String(x.end_time || "").slice(0, 5) }; });
    if (b.advance_bookings) S.advanceBookings = b.advance_bookings.map(function (x) {
      return { id: sid(x.id), no: x.booking_no || "", shopId: sid(x.branch_id),
        customer: x.customer_name, customerId: x.customer_id ? sid(x.customer_id) : "",
        phone: x.phone || "", total: num(x.total),
        advance: num(x.advance), due: num(x.due),
        deliveryDate: String(x.delivery_date || "").slice(0, 10),
        status: x.status, date: String(x.booking_date || x.created_at || "").slice(0, 10),
        createdBy: x.created_by_name || "", createdByUsername: x.created_by_username || x.created_by_name || "",
        account: x.account_name || "Cash",
        items: (x.items || []).map(function (i) { return {
          productId: sid(i.product_id), name: i.product_name,
          qty: num(i.qty), rate: num(i.rate),
          discount: num(i.discount) }; }) }; });
    if (b.quotations) S.quotations = b.quotations.map(function (x) {
      return { id: sid(x.id), no: x.quotation_no || "", shopId: sid(x.branch_id),
        customer: x.customer_name || "", customerId: x.customer_id ? sid(x.customer_id) : "",
        phone: x.phone || "", note: x.note || "", status: x.status || "open",
        subtotal: num(x.subtotal), discountTotal: num(x.discount_total),
        total: num(x.total),
        date: String(x.created_at || "").slice(0, 10),
        createdBy: x.created_by_name || "",
        createdByUsername: x.created_by_username || x.created_by_name || "",
        items: (x.items || []).map(function (i) { return {
          productId: i.product_id ? sid(i.product_id) : "",
          customBarcodeId: i.custom_barcode_id ? sid(i.custom_barcode_id) : "",
          name: i.product_name, code: i.code || "",
          qty: num(i.qty), rate: num(i.rate),
          discount: num(i.discount) }; }) }; });
    if (b.racks) S.racks = b.racks.map(function (r) {
      return { id: sid(r.id), shopId: sid(r.branch_id), name: r.name,
        warehouseId: sid(r.warehouse_id), warehouseName: r.warehouse_name || "",
        warehouseCode: r.warehouse_code || "",
        code: r.code || "", desc: r.description || "",
        zone: r.zone || "", aisle: r.aisle || "", shelf: r.shelf || "",
        capacityQty: r.capacity_qty == null ? null : num(r.capacity_qty),
        locationCode: r.location_code || "",
        assignedQty: num(r.assigned_qty), productCount: num(r.product_count),
        status: cap(r.status || "active") }; });
    if (b.custom_barcodes) S.customBarcodes = b.custom_barcodes.map(function (c) {
      return { id: sid(c.id), shopId: sid(c.branch_id), name: c.name,
        code: c.code || "", price: num(c.price), discount: num(c.discount) }; });
    if (b.product_racks) S.productRacks = b.product_racks.map(function (r) {
      return { id: sid(r.id), productId: sid(r.product_id),
        productName: r.product_name || "", barcode: r.barcode || "",
        shopId: sid(r.branch_id), rackId: sid(r.rack_id),
        rackName: r.rack_name || "", rackCode: r.rack_code || "",
        warehouseId: sid(r.warehouse_id), warehouseName: r.warehouse_name || "",
        warehouseCode: r.warehouse_code || "",
        zone: r.zone || "", aisle: r.aisle || "", shelf: r.shelf || "",
        locationCode: r.location_code || "", bin: r.bin || "",
        batch: r.batch_no || "", qty: num(r.qty) }; });
    if (b.damages) S.damages = b.damages.map(function (d) {
      return { id: sid(d.id), shopId: sid(d.branch_id), product: d.product_name || "",
        productId: sid(d.product_id), warehouseId: sid(d.warehouse_id),
        date: String(d.damage_date || "").slice(0, 10), qty: num(d.qty),
        user: d.created_by_name || "", desc: d.note || "" }; });
    S.pointHistory = []; // points option removed
    if (b.barcode_history)
      S.barcodeHistory = b.barcode_history.map(function (h) {
        var qty = Math.max(1, Math.min(10000, num(h.qty) || 1));
        var label = { name: h.product_name || "", code: h.code || "",
          price: h.price == null ? null : num(h.price),
          discount: num(h.discount),
          originalPrice: h.original_price == null ? null : num(h.original_price) };
        return { id: "bh" + h.id, shopId: sid(h.branch_id),
          at: String(h.created_at || "").replace("T", " ").slice(0, 16),
          name: h.product_name || "", code: h.code || "", qty: qty,
          size: h.size || "38x25", sizeLabel: h.size || "", type: h.type || "Barcode",
          by: h.printed_by || "",
          labels: Array.from({ length: qty }, function () {
            return Object.assign({}, label); }) }; });
    var st = b.settings || {}; window.AD360_SETTINGS_VERSIONS = b.settings_versions || {};
    if (st.default_account) S.defaultAccount = st.default_account;
    if (st.default_customer) S.defaultCustomer = st.default_customer;
    if (b.preferences) applyPreferences(b.preferences);
    if (st.business && typeof st.business === "object") Object.assign(S.business, st.business);
    if (st.logo) S.business.logo = st.logo;
    if (st.invoice_template && typeof st.invoice_template === "object")
      S.invoiceTemplate = st.invoice_template;
    if (st.favicon) { S.business.favicon = st.favicon; if (window.applyFavicon) applyFavicon(); }
    /* Whole-account menu layout: same sidebar/top menu for all users. */
    if (window.applyMenuLayout) applyMenuLayout(st.menu_layout || null);
    if (typeof MENU_DRAFT !== "undefined") MENU_DRAFT = null;
    S.business.loyalty = { enabled: false, money: 0, points: 0,
      expiryDays: 0, expiryDate: "" }; // points option removed
    window.AD360_DASHBOARD = b.dashboard || null;
    /* Full server aggregates (SQL SUM/COUNT, no 200 limit): every
       card/footer total sums these, never the limited detail lists.
       Cash groups are cash_ledger by entry_date/type, so collection /
       supplier payment count once on the actual payment date. */
    window.AD360_TOTALS = b.totals || null;
    /* Due baseline: local (limited-list) due at bootstrap, so the UI
       can show full server due + any optimistic local delta since. */
    var dueBase = { customer: {}, supplier: {}, customerId: {}, supplierId: {} };
    (S.customers || []).forEach(function (c) {
      dueBase.customerId[c.id] = (num(c.opening) || 0) +
        (S.invoices || []).filter(function (r) { return String(r.customerId) === String(c.id); })
          .reduce(function (a, r) { return a + (num(r.totalBill) - num(r.payment)); }, 0);
      dueBase.customer[c.name] = (num(c.opening) || 0) +
        (S.invoices || []).filter(function (r) { return r.customer === c.name; })
          .reduce(function (a, r) { return a + (num(r.totalBill) - num(r.payment)); }, 0); });
    (S.suppliers || []).forEach(function (c) {
      dueBase.supplierId[c.id] = (num(c.opening) || 0) +
        (S.purchases || []).filter(function (r) { return String(r.supplierId) === String(c.id); })
          .reduce(function (a, r) { return a + Math.max(0, num(r.totalBill) - num(r.payment)); }, 0);
      dueBase.supplier[c.name] = (num(c.opening) || 0) +
        (S.purchases || []).filter(function (r) { return r.supplier === c.name; })
          .reduce(function (a, r) { return a + Math.max(0, num(r.totalBill) - num(r.payment)); }, 0); });
    window.AD360_DUE_BASE = dueBase;
    window.AD360_BALANCE = b.balance_rows ? b.balance_rows.map(function (r) {
      return { date: r.date, branchId: sid(r.branch_id),
        accountId: sid(r.account_id), type: r.type, amount: num(r.amount) };
    }) : null;
    if (b.counter_balances) S.counterBalances = b.counter_balances.map(function (o) {
      return { id: sid(o.id), closingId: "", shopId: sid(o.branch_id),
        date: String(o.date || o.entry_date || "").slice(0, 10),
        shiftName: o.shift_name || "Full-Day",
        salesmanId: sid(o.salesman_user_id),
        salesman: o.salesman_name || "", username: o.salesman_username || "",
        opening: num(o.amount), receivedFrom: o.received_from || "",
        account: o.account_name || "", expected: null, physical: null,
        difference: null, sales: null, collection: null, expense: null,
        status: "Opening Submitted", handoverStatus: "", submittedTo: "" }; });
    if (b.exchanges) S.exchanges = b.exchanges.map(function (x) {
      function items(list) { return (list || []).map(function (i) {
        return { productId: i.product_id != null ? sid(i.product_id) : "",
          name: i.product_name || i.name || "", code: i.barcode || i.code || "",
          qty: num(i.qty), price: num(i.price), rate: num(i.rate),
          discAmt: num(i.discount), buy: num(i.buy_price) }; }); }
      return { id: sid(x.id), no: x.exchange_no || x.no || "",
        date: String(x.exchange_date || x.date || "").slice(0, 10),
        invoiceId: sid(x.invoice_id), invoiceNo: x.invoice_no || "",
        invoiceDate: String(x.invoice_date || x.sale_date || "").slice(0, 10),
        shopId: sid(x.branch_id), customer: x.customer_name || "",
        customerId: x.customer_id != null ? sid(x.customer_id) : "",
        contact: x.customer_mobile || "",
        returnedItems: items(x.returned_items), newItems: items(x.new_items),
        returnedValue: num(x.returned_value), newValue: num(x.new_value),
        diff: num(x.diff), cashDiff: num(x.cash_diff), dueDiff: num(x.due_diff),
        vatDiff: num(x.vat_diff), transportDiff: num(x.transport_diff),
        pointsDiff: 0,
        user: x.created_by_name || "", userId: x.created_by_username || "",
        createdById: x.created_by != null ? x.created_by : null,
        returnedBy: x.created_by_name || "",
        returnedById: x.exchanged_by != null ? x.exchanged_by : null,
        returnedByUsername: x.created_by_username || "",
        legacy: !!x.legacy }; });
    var anchors = b.balance_anchors ||
      (b.dashboard && (b.dashboard.balance_anchors || b.dashboard.opening_records)) || [];
    window.AD360_BALANCE_ANCHORS = anchors.map(function (r) {
      return { id: r.id != null ? sid(r.id) : "", accountId: sid(r.account_id),
        branchId: r.branch_id != null ? sid(r.branch_id) : "",
        entryBranchId: r.entry_branch_id != null ? sid(r.entry_branch_id) : "",
        date: String(r.date || r.entry_date || "").slice(0, 10),
        delta: num(r.delta != null ? r.delta : r.amount),
        applied: r.applied }; });
    var acctOpening = b.account_opening ||
      (b.dashboard && b.dashboard.account_opening) || [];
    window.AD360_ACCOUNT_OPENING = acctOpening.map(function (r) {
      return { accountId: sid(r.account_id),
        branchId: r.branch_id != null ? sid(r.branch_id) : "",
        opening: num(r.opening) }; });
    /* Purchase requisitions / purchase returns / supplier refunds:
       these stores are NOT in diff-sync ENDPOINTS, so a local create
       (S.purchaseRequisitions + persistState) is never re-POSTed and a
       local delete never fires a DELETE. If bootstrap sends server
       rows, merge by id: server rows win for numeric ids, local-only
       uid rows (not on the server yet) are preserved, and an absent
       section leaves the local rows untouched. */
    [["purchaseRequisitions", b.purchase_requisitions || b.purchaseRequisitions],
     ["purchaseReturns", b.purchase_returns || b.purchaseReturns],
     ["supplierRefunds", b.supplier_refunds || b.supplierRefunds]
    ].forEach(function (pair) {
      var store = pair[0], rows = pair[1];
      if (!Array.isArray(rows)) return;
      var seen = {}, merged = rows.map(function (r) {
        var row = Object.assign({}, r);
        row.id = sid(r.id);
        if (row.shopId == null && r.branch_id != null) row.shopId = sid(r.branch_id);
        if (!row.date) row.date = String(r.return_date || r.refund_date ||
          r.requisition_date || r.created_at || "").slice(0, 10);
        if (!row.no) row.no = r.return_no || r.refund_no ||
          r.requisition_no || r.purchase_no || "";
        if (!row.supplier) row.supplier = r.supplier_name || "";
        if (row.amount == null) row.amount = num(r.total_estimated != null
          ? r.total_estimated : r.total_amount != null
          ? r.total_amount : r.total);
        seen[row.id] = 1; return row; });
      (Array.isArray(S[store]) ? S[store] : []).forEach(function (r) {
        if (r && !/^\d+$/.test(String(r.id)) && !seen[String(r.id)])
          merged.push(r); });
      S[store] = merged;
    });
    reinjectQueue();
  }
  var refreshInFlight = null, refreshPending = false, lastRefreshAt = 0;
  async function refresh(silent, force, opts) {
    if (!token) return false;
    if (refreshInFlight) { // one heavy bootstrap at a time; queue one more
      if (!(opts && opts.noQueue)) refreshPending = true;
      return refreshInFlight;
    }
    var wait = force || !bootLoaded ? 0 : 2500 - (Date.now() - lastRefreshAt);
    if (wait > 0) { // burst of writes -> single bootstrap after the window
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(function () { refresh(true, true); }, wait);
      return true;
    }
    lastRefreshAt = Date.now();
    refreshInFlight = refreshNow(silent).finally(function () {
      refreshInFlight = null;
      if (refreshPending) { refreshPending = false; refreshSoon(); }
    });
    return refreshInFlight;
  }
  async function refreshNow(silent) {
    if (!bootLoaded) bootLoading("Please wait");
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        var b = validateBootstrap(await api("/api/bootstrap?today=" +
          dhakaToday(), { timeout: 15000 }));
        // Apply atomically: on any apply/render error restore the
        // previous real state; first load stays closed (API DOWN).
        var prevState = null, prevTotals = window.AD360_TOTALS,
          prevDash = window.AD360_DASHBOARD;
        try { prevState = JSON.parse(JSON.stringify(S)); } catch (e2) {}
        try { applyBootstrap(b); offlineMode = false;
          if (window.render) render(false); }
        catch (renderErr) {
          if (prevState) {
            Object.keys(S).forEach(function (k) { delete S[k]; });
            Object.assign(S, prevState);
            window.AD360_TOTALS = prevTotals;
            window.AD360_DASHBOARD = prevDash;
          }
          if (window.console) console.error("bootstrap apply/render", renderErr);
          if (!bootLoaded) { bootError(); return false; }
          if (window.toast) toast("Data loaded, but the screen could not update. Please refresh the page.");
          return false;
        }
        setOnline(true); bootLoaded = true; bootHide(); snapshotSave();
        return true;
      } catch (e) {
        if (e.status === 401) { forceLogin(true); return false; } // stale/expired token -> login
        if (isOffline(e) && attempt === 0) { // cold start / slow host: one auto-retry
          if (!bootLoaded) bootLoading("Please wait");
          await new Promise(function (r) { setTimeout(r, 1500); });
          continue;
        }
        if (isOffline(e)) setOnline(false);
        if (!bootLoaded) bootError(); // clear error + Retry, never blank hang
        else if (!silent && window.toast) toast(e.message);
        return false;
      }
    }
    return false;
  }
  var refreshQueuedAt = 0;
  function refreshSoon() { // debounce: many writes -> one bootstrap,
    // but never starve it past 5s during continuous POS sales.
    var now = Date.now();
    if (!refreshQueuedAt) refreshQueuedAt = now;
    clearTimeout(refreshTimer);
    var delay = Math.min(1000, Math.max(0, 5000 - (now - refreshQueuedAt)));
    refreshTimer = setTimeout(function () {
      refreshQueuedAt = 0; refresh(true); }, delay);
  }
  /* POS Refresh Stock: click-only manual stock/data refresh.
     No interval, no background pressure — one forced bootstrap per
     click, cart/customer/payment preserved, focus back to scan box. */
  var stockRefreshing = false;
  async function refreshStock(btn) {
    if (stockRefreshing) return false; // double-click = still one call
    if (!token) { if (window.toast) toast("Login first, then refresh stock."); return false; }
    if (guardDown()) return false; // API DOWN: blocked, nothing changes
    stockRefreshing = true;
    if (window.syncDraft) try { syncDraft(); } catch (e) {} // capture DOM edits
    var draftSnap = window.DRAFT ? JSON.parse(JSON.stringify(window.DRAFT)) : null;
    var barcodeEl = document.getElementById("inv-barcode");
    var prodEl = document.getElementById("inv-prod");
    var barcodeVal = barcodeEl ? barcodeEl.value : "";
    var prodVal = prodEl ? prodEl.value : "";
    var origHtml = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true; btn.setAttribute("aria-busy", "true");
      btn.innerHTML = '<span class="pos-refresh-spin" aria-hidden="true">\u21bb</span> Please wait';
    }
    clearTimeout(refreshTimer); refreshQueuedAt = 0; // coalesce pending sync
    var ok = false;
    try { ok = await refresh(false, true, { noQueue: true }); }
    catch (e) { ok = false; }
    // Restore the exact cart/customer/payment if the re-render moved it.
    if (draftSnap && window.DRAFT &&
        JSON.stringify(window.DRAFT) !== JSON.stringify(draftSnap)) {
      Object.keys(window.DRAFT).forEach(function (k) { delete window.DRAFT[k]; });
      Object.assign(window.DRAFT, draftSnap);
      if (window.render) render(false);
    }
    var nb = document.getElementById("inv-barcode");
    if (nb && barcodeVal) nb.value = barcodeVal;
    var np = document.getElementById("inv-prod");
    if (np && prodVal) np.value = prodVal;
    stockRefreshing = false;
    var nbtn = document.getElementById("pos-refresh-stock");
    if (nbtn) { nbtn.disabled = false; nbtn.removeAttribute("aria-busy"); }
    else if (btn && btn.isConnected) {
      btn.disabled = false; btn.removeAttribute("aria-busy"); btn.innerHTML = origHtml;
    }
    if (ok) { if (window.toast) toast("Stock refreshed"); }
    else if (online && window.toast) toast("Stock refresh failed \u2014 try again");
    // offline failure already raised the API DOWN badge/toast in refresh()
    if (window.focusScan) setTimeout(function () { focusScan(true); }, 30);
    else if (nb) { nb.focus(); try { nb.select(); } catch (e) {} }
    return ok;
  }
  var prefsApplying = false, prefsTimer = null;
  function applyPreferences(pref) {
    if (!pref || typeof pref !== "object") return;
    prefsApplying = true;
    try {
      if (pref.colorTheme) window.COLOR_THEME = pref.colorTheme;
      if (pref.mode) window.THEME = pref.mode;
      if (window.applyTheme) applyTheme();
      if (pref.labelOrient && window.setLabelOrient) setLabelOrient(pref.labelOrient);
      if (pref.paperSize && S.business) S.business.paperSize = pref.paperSize;
      if (pref.reportCols && typeof pref.reportCols === "object") {
        window.REPORT_COL_HIDDEN = pref.reportCols;
        if (typeof REPORT_COL_HIDDEN !== "undefined") {
          Object.keys(REPORT_COL_HIDDEN).forEach(function (k) { delete REPORT_COL_HIDDEN[k]; });
          Object.assign(REPORT_COL_HIDDEN, pref.reportCols);
        }
      }
    } catch (e) {}
    prefsApplying = false;
  }
  function syncPreferences() {
    if (prefsApplying || !online || !token) return;
    clearTimeout(prefsTimer);
    prefsTimer = setTimeout(function () {
      api("/api/me/preferences", { method: "PUT", body: {
        colorTheme: window.COLOR_THEME, mode: window.THEME,
        labelOrient: window.LABEL_ORIENT,
        paperSize: S.business && S.business.paperSize,
        reportCols: window.REPORT_COL_HIDDEN || {} } }).catch(function () {});
    }, 600);
  }
  function syncLogo() {
    if (!online || !token) return;
    sync("Logo", async function () {
      await api("/api/settings/logo", { method: "PUT",
        body: { value: S.business.logo || "" } }); });
  }
  function syncInvoiceTemplate() {
    if (!online || !token) return;
    sync("Invoice Design", async function () {
      var rr = await api("/api/settings/invoice_template", { method: "PUT",
        body: { value: S.invoiceTemplate || null,
          base_updated_at: (window.AD360_SETTINGS_VERSIONS || {})
            .invoice_template || null } });
      if (rr && rr.updated_at) (window.AD360_SETTINGS_VERSIONS =
        window.AD360_SETTINGS_VERSIONS || {}).invoice_template =
        rr.updated_at; });
  }
  function syncFavicon() {
    if (!online || !token) return;
    sync("Favicon", async function () {
      await api("/api/settings/favicon", { method: "PUT",
        body: { value: S.business.favicon || "" } }); });
  }
  function syncBarcodeHistory(groups) {
    if (!online || !token || !groups || !groups.length) return;
    api("/api/barcode-history", { method: "POST", body: {
      branch_id: /^\d+$/.test(String(window.operatingShopId ? operatingShopId() : ""))
        ? Number(operatingShopId()) : undefined,
      items: groups.map(function (g) {
      var prod = productOf(g);
      var lab = (g.labels || [])[0] || {};
      return { product_id: prod && /^\d+$/.test(prod.id) ? Number(prod.id) : null,
        product_name: g.name, code: g.code, qty: g.qty, size: g.size, type: g.type,
        price: lab.price == null ? null : num(lab.price),
        discount: num(lab.discount),
        original_price: lab.originalPrice == null ? null : num(lab.originalPrice) }; }) } })
      .catch(function () {});
  }
  async function sync(label, fn, onFail) {
    if (!online || !token) return false;
    syncing++; badge();
    try { await fn(); refreshSoon(); return true; }
    catch (e) {
      if (onFail) { try { onFail(e); } catch (e2) {} }
      else { if (isOffline(e)) setOnline(false); saveErrorPopup(label, e); }
      refresh(true); // immediate rollback: server truth replaces optimistic row
      return false;
    } finally { syncing--; badge(); }
  }
  // Identity is by unique ID/code only — never by name. Same-name
  // products/customers/suppliers stay distinct for stock and due.
  function productOf(item) {
    if (!item) return null;
    if (item.productId && /^\d+$/.test(String(item.productId))) {
      var byId = (S.products || []).filter(function (x) {
        return String(x.id) === String(item.productId); })[0];
      if (byId) return byId;
    }
    if (item.code && barcodeCache[item.code]) return barcodeCache[item.code];
    if (item.id && /^\d+$/.test(String(item.id)))
      return (S.products || []).filter(function (x) {
        return String(x.id) === String(item.id); })[0] || null;
    return null;
  }
  function partyIdOf(list, idValue) {
    if (!idValue || !/^\d+$/.test(String(idValue))) return null;
    var r = (list || []).filter(function (x) {
      return String(x.id) === String(idValue); })[0];
    return r ? Number(r.id) : null;
  }
  function accountIdOf(name, idValue) {
    var byId = partyIdOf(S.accounts, idValue);
    if (byId) return byId;
    var rows = (S.accounts || []).filter(function (x) { return x.name === name; });
    return rows.length === 1 && /^\d+$/.test(rows[0].id) ? Number(rows[0].id) : null;
  }
  function unmatchedError(what, name) {
    var e = new Error(what + " could not be matched by ID/code" +
      (name ? ": " + name : "") + " — select it from the list and try again. Nothing was saved.");
    e.code = "UNMATCHED_ID"; return e;
  }

  /* ---------- login: real API only — API down = login blocked ---------- */
  var loginBusy = false;
  App.login = async function (e) {
    e.preventDefault();
    if (loginBusy) return false;
    var fd = new FormData(e.target);
    var username = String(fd.get("username") || "").trim();
    var password = String(fd.get("password") || "");
    if (!username || username.length > 60 || !password || password.length > 128) {
      if (App.loginError) App.loginError("Enter your User ID and password.");
      return false;
    }
    loginBusy = true;
    if (App.loginBusy) App.loginBusy(true);
    if (App.loginError) App.loginError("");
    try {
      var r = await api("/api/auth/login", { method: "POST", body: { username: username, password: password } });
      token = r.token; csrf = r.csrf || csrfFromCookie();
      armSessionTimer(r.session_expires_in);
      try { sessionStorage.removeItem("ad360-session-expired"); } catch (e2) {}
      setOnline(true);
      var bootOk = await refresh(true, true);
      if (!bootOk) return false; // bootError/API DOWN already shown
      if (window.startSession) startSession();
      /* Move off #/logout BEFORE rendering: render() on the logout
         route with an active session logs the user straight back out.
         startSession() first so firstPermittedRoute() sees the auth. */
      location.hash = "#/" + (window.firstPermittedRoute ? firstPermittedRoute() : "home");
      authBroadcast({ type: "login", username: username });
      if (window.toast) toast("Welcome back, " + (r.user.full_name || r.user.username));
      if (window.render) render(false);
      return false;
    } catch (err) {
      var pw = document.getElementById("loginPassword");
      if (pw) { pw.value = ""; pw.type = "password"; }
      if (!isOffline(err)) {
        var msg = err && err.status === 429
          ? "Too many failed attempts. Please try again later."
          : "Invalid User ID or password.";
        if (App.loginError) App.loginError(msg);
        else if (window.toast) toast(msg);
        if (pw) pw.focus();
        return false;
      }
      setOnline(false);
      apiDownError(); // no local login — safe exit / retry only
      return false;
    } finally {
      loginBusy = false;
      if (App.loginBusy) App.loginBusy(false);
    }
  };
  window.addEventListener("hashchange", function () {
    if (location.hash === "#/logout" && token) {
      authBroadcast({ type: "logout" });
      var t = token;
      api("/api/auth/logout", { method: "POST", body: {} }).catch(function () {});
      if (token === t) forceLogin();
    }
  });

  /* ---------- POS / purchase: optimistic local, API behind ----------
     Completed SALE is server-confirmed before receipt print: another
     terminal may have sold the last stock after this screen loaded.
     The server locks branch_stock rows in its transaction; if it
     rejects (out of stock), local state rolls back, the cart is
     restored exactly, and no receipt is printed. */
  /* Stock reject popup: when the server stock check rejects an
     F9/Save confirmation, show a proper popup instead of a toast.
     The zero-stock line is removed from the cart; other items,
     customer and payment stay, and nothing is printed. */
  function escHtml(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function parseStockError(e) {
    var det = e && e.details;
    if (det && (e.code === "OUT_OF_STOCK" || e.code === "NOT_ENOUGH_STOCK"))
      return { productId: det.product_id, name: det.product_name || "Product",
        available: num(det.available), requested: num(det.requested) };
    var msg = String((e && e.message) || "");
    var m = msg.match(/^Out of stock: (.+) \u2014 available 0$/);
    if (m) return { productId: null, name: m[1], available: 0, requested: null };
    m = msg.match(/^Not enough stock for (.+) \u2014 available ([\d.]+), requested ([\d.]+)$/);
    if (m) return { productId: null, name: m[1],
      available: num(m[2]), requested: num(m[3]) };
    return null;
  }
  function closeStockPopup() {
    if (window.closeModal) closeModal();
    setTimeout(function () {
      if (window.focusScan) focusScan(true);
      else { var i = document.getElementById("inv-barcode"); if (i) i.focus(); }
    }, 80);
  }
  function showStockPopup(info, removed) {
    if (!window.openModal) { if (window.toast) toast(info.name + " — available " + info.available); return; }
    var zero = info.available <= 0;
    openModal(zero ? "\u26a0 Out of stock" : "\u26a0 Not enough stock",
      '<p style="margin:0 0 8px;font-size:16px"><b>' + escHtml(info.name) + '</b></p>' +
      '<p style="margin:0 0 8px">Available stock: <b>' + escHtml(info.available) + '</b>' +
      (info.requested != null ? ' &nbsp;·&nbsp; Requested: <b>' + escHtml(info.requested) + '</b>' : '') + '</p>' +
      '<p style="margin:0">' + (zero
        ? (removed ? 'This item was removed from the cart. The bill was not printed.'
                   : 'The bill was not printed.')
        : 'Reduce the quantity to the available stock and try again. The bill was not printed.') + '</p>' +
      '<div class="modalfoot"><button type="button" class="btn" id="stock-popup-ok" ' +
      'onclick="AD360.closeStockPopup()">OK</button></div>');
    setTimeout(function () {
      var b = document.getElementById("stock-popup-ok"); if (b) b.focus(); }, 50);
  }
  var origSaveInvoice = App.saveInvoice;
  var saleConfirming = false;
  function draftItemsPayload(d, kind) {
    return (d.items || []).map(function (i) {
      if (i.customBarcodeId && /^\d+$/.test(String(i.customBarcodeId)))
        return { custom_barcode_id: Number(i.customBarcodeId),
          qty: num(i.qty), note: i.note || i.desc || undefined };
      var p = productOf(i);
      if (!p || !/^\d+$/.test(p.id)) throw unmatchedError("Product", i.name || i.code);
      return { product_id: Number(p.id), qty: num(i.qty),
        discount: num(i.discAmt), note: i.note || i.desc || undefined,
        buy_price: kind === "purchase" ? num(i.price) : num(i.buy),
        sell_price: num(i.sell) };
    });
  }
  function saleBody(d, items, mode) {
    var walkIn = !d.partyId && /^(walking|walk[- ]?in)( customer)?$/i
      .test(String(d.party || "").trim());
    var customerId = partyIdOf(S.customers, d.partyId);
    if (!walkIn && !customerId) throw unmatchedError("Customer", d.party);
    return { branch_id: Number(d.shopId), customer_id: customerId,
      walking_customer: walkIn ? true : undefined,
      customer_name: walkIn ? "Walk-in Customer" : undefined,
      account_id: accountIdOf(d.account, d.accountId),
      status: mode === "draft" ? "draft" : "completed",
      sale_date: dhakaToday(),
      discount_value: num(d.discount), discount_unit: d.discUnit === "%" ? "%" : "tk",
      transport_value: 0, transport_unit: "tk",
      vat: 0, vat_percent: undefined,
      payment: num(d.payment), receive: num(d.receive), items: items,
      draft_id: mode !== "draft" && /^\d+$/.test(String(d.draftId || ""))
        ? Number(d.draftId) : undefined,
      customer_note: d.note || undefined,
      due_collection_date: d.dueDate || undefined };
  }
  function purchaseBody(d, rec, items) {
    var supplierId = partyIdOf(S.suppliers, d.partyId);
    if (!supplierId) throw unmatchedError("Supplier", d.party);
    return { branch_id: Number(d.shopId), supplier_id: supplierId,
      // New purchase stock goes to the selected branch only;
      // warehouse destination is preserved only when editing an
      // old warehouse purchase. Warehouse transfer stays separate.
      warehouse_id: d.editId && /^\d+$/.test(String(d.warehouseId || ""))
        ? Number(d.warehouseId) : null,
      account_id: accountIdOf(d.account, d.accountId),
      challan_no: d.challan || undefined,
      purchase_date: d.date || rec.date || dhakaToday(),
      supplier_note: d.note || undefined,
      due_collection_date: d.dueDate || undefined,
      expense_category: d.category || undefined,
      purchase_group: d.group || undefined,
      purchase_draft_id: /^pd\d+$/.test(String(d.draftId || ""))
        ? Number(String(d.draftId).slice(2)) : undefined,
      payment: num(d.payment !== "" && d.payment != null ? d.payment : rec.payment),
      discount: num(rec.discount), transport: num(rec.transport),
      vat: num(rec.vat), items: items };
  }
  function serverRecord(res, kind) {
    var row = res && (res.invoice || res.purchase || res.data || res);
    if (!row || row.id == null) return null;
    var m = mapInvoice(row, kind);
    m._purchase = kind === "purchase";
    if (row.account && !row.account_name) m.account = row.account;
    if (row.created_by_name) m.user = row.created_by_name;
    return m;
  }
  function reconcileLocal(store, localId, serverRec) {
    if (!serverRec || !Array.isArray(S[store])) return null;
    var ix = S[store].findIndex(function (r) {
      return String(r.id) === String(localId) ||
        String(r.id) === String(serverRec.id); });
    if (ix >= 0) { Object.assign(S[store][ix], serverRec);
      delete S[store][ix]._offlinePending; delete S[store][ix]._syncFailed;
      return S[store][ix]; }
    S[store].unshift(serverRec); return serverRec;
  }
  function printServerRecord(rec, kind, mode, origPrintHtml) {
    if (!rec || !origPrintHtml) return false;
    try {
      if (kind === "purchase")
        origPrintHtml(mode === "printpos" && window.purchasePosHtml
          ? purchasePosHtml(rec) : invoiceHtml(rec), true);
      else if (window.posHtml)
        origPrintHtml(posHtml(rec, null, null, "fluid"), true);
      else return false;
      return true;
    } catch (e) { return false; }
  }
  App.saveInvoice = function (kind, mode) {
    if (saleConfirming && mode !== "draft") {
      if (window.toast) toast("Please wait");
      return false;
    }
    if (window.syncDraft) try { syncDraft(); } catch (e) {}
    var d = window.DRAFT ? JSON.parse(JSON.stringify(DRAFT)) : null;
    if (mode === "draft" && kind === "purchase" && d && (d.items || []).length) {
      // Purchase draft MUST persist in database (purchase_drafts),
      // otherwise refresh/relogin loses the half-finished purchase.
      if (!online || !token) { apiDownError(); return false; }
      var snapPdS = JSON.stringify(S);
      var outPd = origSaveInvoice(kind, mode);
      var localPd = (S.drafts || [])[0];
      if (!localPd || localPd.kind !== "purchase") return outPd;
      var localPdId = localPd.id;
      var existingPd = /^pd\d+$/.test(String(d.draftId || ""))
        ? Number(String(d.draftId).slice(2)) : null;
      var pdBody = { branch_id: Number(d.shopId),
        supplier_id: /^\d+$/.test(String(d.partyId || "")) ? Number(d.partyId) : null,
        supplier_name: d.party || "", payload: d };
      syncing++; badge();
      (async function () {
        try {
          var res = existingPd
            ? await api("/api/purchase-drafts/" + existingPd,
                { method: "PUT", body: pdBody, timeout: 15000 })
            : await api("/api/purchase-drafts",
                { method: "POST", body: pdBody, timeout: 15000 });
          if (res && res.id != null) {
            var rec = (S.drafts || []).filter(function (x) {
              return String(x.id) === String(localPdId); })[0];
            if (rec) { rec.id = "pd" + res.id; rec.no = "PDRAFT-" + res.id; }
          }
          refreshSoon();
        } catch (e) {
          var back = JSON.parse(snapPdS);
          Object.keys(S).forEach(function (k) { delete S[k]; });
          Object.assign(S, back);
          if (window.DRAFT) {
            Object.keys(window.DRAFT).forEach(function (k) {
              delete window.DRAFT[k]; });
            Object.assign(window.DRAFT, JSON.parse(JSON.stringify(d)));
          }
          if (window.render) render(false);
          if (isOffline(e)) apiDownError();
          else saveErrorPopup("Purchase Draft", e);
        } finally { syncing--; badge(); }
      })();
      return outPd;
    }
    if (mode === "draft" && kind === "sale" && d && (d.items || []).length) {
      // POS draft MUST persist on the server DB (invoices status=draft),
      // otherwise hard refresh / relogin / another device loses it.
      if (!online || !token) { apiDownError(); return false; }
      var draftItems;
      try { draftItems = draftItemsPayload(d, kind); }
      catch (e) { saveErrorPopup("Draft", e); return false; }
      var draftBody;
      try { draftBody = saleBody(d, draftItems, mode); }
      catch (e) { saveErrorPopup("Draft", e); return false; }
      var snapDraftS = JSON.stringify(S);
      var outDraft = origSaveInvoice(kind, mode);
      var localDraft = (S.drafts || [])[0];
      if (!localDraft) return outDraft; // validation toast already shown
      var localDraftId = localDraft.id;
      var existingId = /^\d+$/.test(String(d.draftId || ""))
        ? Number(d.draftId) : null;
      draftBody.idempotency_key = newIdemKey();
      syncing++; badge();
      (async function () {
        try {
          var res = existingId
            ? await api("/api/drafts/" + existingId,
                { method: "PUT", body: draftBody, timeout: 15000 })
            : await api("/api/sales",
                { method: "POST", body: draftBody, timeout: 15000 });
          var row = res && (res.invoice || res.data || res);
          if (row && row.id != null) {
            var rec = (S.drafts || []).filter(function (x) {
              return String(x.id) === String(localDraftId); })[0];
            if (rec) { rec.id = String(row.id);
              if (row.invoice_no) rec.no = row.invoice_no; }
          }
          refreshSoon(); // bootstrap reloads drafts from DB (count/list)
        } catch (e) {
          var back = JSON.parse(snapDraftS);
          Object.keys(S).forEach(function (k) { delete S[k]; });
          Object.assign(S, back);
          if (window.DRAFT) {
            Object.keys(window.DRAFT).forEach(function (k) {
              delete window.DRAFT[k]; });
            Object.assign(window.DRAFT, JSON.parse(JSON.stringify(d)));
          }
          if (window.render) render(false);
          if (isOffline(e)) apiDownError();
          else saveErrorPopup("Draft", e);
        } finally { syncing--; badge(); }
      })();
      return outDraft;
    }
    if (!d || !(d.items || []).length || mode === "draft") {
      if (mode === "draft" && (!online || !token)) { apiDownError(); return false; }
      return origSaveInvoice(kind, mode);
    }
    var isEdit = !!d.editId;
    var date = kind === "purchase" ? (d.date || dhakaToday()) : dhakaToday();
    var lockedReason = lockedCheck(d.shopId,
      accountIdOf(d.account, d.accountId), date, kind);
    if (lockedReason) { lockedPopup(lockedReason); return false; }
    if (isEdit && kind !== "purchase") {
      if (window.toast) toast("Invoice edit is not available — use return/exchange or delete with cause");
      return false;
    }
    if (isEdit && (!online || !token)) {
      if (window.toast) toast("Purchase edit needs connection — reconnect and save again");
      return false;
    }
    var items;
    try { items = draftItemsPayload(d, kind); }
    catch (e) { saveErrorPopup(kind === "purchase" ? "Purchase" : "Sale", e); return false; }
    var snapS = JSON.stringify(S);
    var capturedPrint = null, origPrintHtml = window.printHtml;
    var capturedToasts = [], origToast = window.toast;
    var capture = true;
    if (capture && typeof origPrintHtml === "function")
      window.printHtml = function (html, auto) {
        capturedPrint = { html: html, auto: auto }; };
    if (capture && typeof origToast === "function")
      window.toast = function (msg) { capturedToasts.push(msg); };
    var store = kind === "purchase" ? "purchases" : "invoices";
    var beforeIds = {};
    (S[store] || []).forEach(function (r) { beforeIds[r.id] = 1; });
    var out;
    try { out = origSaveInvoice(kind, mode); }
    finally {
      window.printHtml = origPrintHtml; window.toast = origToast;
    }
    var printBlocked = window._ad360PrintBlocked || null;
    window._ad360PrintBlocked = null;
    var rec = isEdit
      ? (S[store] || []).filter(function (r) { return String(r.id) === String(d.editId); })[0]
      : (S[store] || []).filter(function (r) { return !beforeIds[r.id]; })[0];
    if (!rec) { // validation failed inside original handler
      capturedToasts.forEach(function (m) { if (origToast) origToast(m); });
      return out;
    }
    function rollback() {
      var back = JSON.parse(snapS);
      Object.keys(S).forEach(function (k) { delete S[k]; });
      Object.assign(S, back);
      if (window.DRAFT) {
        Object.keys(window.DRAFT).forEach(function (k) { delete window.DRAFT[k]; });
        Object.assign(window.DRAFT, JSON.parse(JSON.stringify(d)));
      }
      if (window.render) render(false);
    }
    function releasePrint() {
      capturedToasts.forEach(function (m) { if (origToast) origToast(m); });
      if (capturedPrint && typeof origPrintHtml === "function")
        origPrintHtml(capturedPrint.html, capturedPrint.auto);
      // F9 without print permission: save already succeeded/queued —
      // only printing is blocked, shown as a popup (never save-block).
      if (printBlocked && window.printBlockedPopup)
        printBlockedPopup(printBlocked.kind,
          (rec && rec.no) || printBlocked.no);
    }
    var body, path, method = "POST", label;
    try {
      if (kind === "purchase") {
        body = purchaseBody(d, rec, items);
        path = isEdit ? "/api/purchases/" + d.editId : "/api/purchases";
        method = isEdit ? "PUT" : "POST"; label = "Purchase";
      } else {
        body = saleBody(d, items, mode);
        path = "/api/sales"; label = "Sale";
      }
    } catch (e) { rollback(); saveErrorPopup(label || "Save", e); return false; }
    body.idempotency_key = newIdemKey(); body.client_uuid = body.idempotency_key;
    var localRecord = JSON.parse(JSON.stringify(rec));
    localRecord.customerId = body.customer_id ? String(body.customer_id) : localRecord.customerId;
    localRecord.supplierId = body.supplier_id ? String(body.supplier_id) : localRecord.supplierId;
    localRecord.warehouseId = body.warehouse_id ? String(body.warehouse_id) : "";
    saleConfirming = true; syncing++; badge();
    (async function () {
      try {
        if (!online || !token) throw Object.assign(new Error(DOWN_MSG),
          { isDown: true });
        var res = await api(path, { method: method, body: body, timeout: 15000 });
        var srv = serverRecord(res, kind);
        var exact = srv ? reconcileLocal(store, rec.id, srv) : null;
        if (exact && capturedPrint) {
          capturedToasts.forEach(function (m) {
            if (origToast) origToast(String(m).replace(localRecord.no, exact.no)); });
          if (!printServerRecord(exact, kind, mode, origPrintHtml))
            origPrintHtml(capturedPrint.html, capturedPrint.auto);
        } else releasePrint();
        refreshSoon();
      } catch (e) {
        if (isOffline(e) && !isEdit) {
          // Durable local save first, then print. Same idempotency key
          // on every retry: timeout-after-commit cannot duplicate.
          try {
            await queueAdd({ id: body.idempotency_key, kind: kind,
              label: label, method: method, path: path, body: body,
              amount: num(rec.totalBill), party: d.party || "",
              branchId: String(d.shopId),
              branchName: (S.shops || []).filter(function (x) {
                return String(x.id) === String(d.shopId); })
                .map(function (x) { return x.name; })[0] || "",
              local: { store: store, record: localRecord } });
            rec._offlinePending = true;
            releasePrint();
            if (window.toast)
              toast("Saved offline — will sync automatically when connection returns");
            if (window.render) render(false);
          } catch (qErr) {
            rollback();
            saveErrorPopup(label, new Error(
              "Offline save could not be stored on this device — nothing was saved. Free browser storage and try again."));
          }
        } else {
          rollback();
          var stockInfo = isOffline(e) ? null : parseStockError(e);
          if (e.code === "PERIOD_LOCKED") lockedPopup(e.message);
          else if (stockInfo) {
            var removed = false;
            if (stockInfo.available <= 0 && window.DRAFT && DRAFT.items) {
              var n0 = DRAFT.items.length;
              DRAFT.items = DRAFT.items.filter(function (i) {
                var p = productOf(i);
                return !(stockInfo.productId != null
                  ? p && Number(p.id) === Number(stockInfo.productId)
                  : i.name === stockInfo.name);
              });
              removed = DRAFT.items.length < n0;
              if (removed && window.render) render(false);
            }
            showStockPopup(stockInfo, removed);
          } else if (isOffline(e)) apiDownError();
          else saveErrorPopup(label, e);
          refreshSoon();
        }
      } finally { saleConfirming = false; syncing--; badge(); }
    })();
    return out;
  };

  /* ---------- generic diff-sync for CRUD/admin collections ---------- */
  var PAYLOADS = {
    shops: function (r) { var out = { name: r.name, address: r.address,
        mobile: r.mobile, status: String(r.status || "Active").toLowerCase() };
      if (r.code !== undefined) out.code = r.code || null;
      return out; },
    users: function (r) { return { username: r.userId, full_name: r.name,
      mobile: r.mobile !== undefined ? (r.mobile || null)
        : (/@/.test(String(r.contact || "")) ? undefined : (r.contact || null)),
      email: r.email !== undefined ? (r.email || null)
        : (/@/.test(String(r.contact || "")) ? r.contact : undefined),
      role: String(r.role || "Staff").toLowerCase() === "custom" ? "staff" : String(r.role).toLowerCase().replace(/\s+/g, ""),
      role_id: /^\d+$/.test(String(r.roleId || "")) ? Number(r.roleId) : null,
      custom_role_name: r.customRoleName || undefined,
      custom_role_base_role: r.customRoleName ? "staff" : undefined,
      status: String(r.status || "Active").toLowerCase(),
      branch_ids: (function () {
        var ids = (r.shopIds || []).indexOf("all") >= 0
          ? (S.shops || []).filter(function (sh) {
              return sh.status !== "Inactive"; })
              .map(function (sh) { return sh.id; })
          : (r.shopIds || []);
        var seen = {}, out = [];
        ids.forEach(function (x) {
          if (/^\d+$/.test(x) && !seen[x]) { seen[x] = 1; out.push(Number(x)); } });
        return out; })(),
      permissions: r.permissions || {}, can_create_users: !!r.canCreateUsers }; },
    products: function (r) {
      return { name: r.name, barcode: r.code, group_name: r.group,
      supplier_name: r.supplier || null,
      unit: r.unit, description: r.desc, buy_price: num(r.buy), sell_price: num(r.sell),
      alert_qty: num(r.alert),
      stocks: Object.keys(r.shops || {}).filter(function (k) { return /^\d+$/.test(k); })
        .map(function (k) { return { branch_id: Number(k), qty: num(r.shops[k].qty),
          discount: num(r.shops[k].discount) }; }) }; },
    // branch_id travels only when the row already belongs to a
    // branch (edit keeps its assignment; backend rejects branch
    // changes by non-admins). Creates get the operating branch
    // injected in the diff-sync create path below.
    // Opening/Previous Due travels only on create or an Admin
    // adjustment with cause — a plain edit can never wipe it from a
    // stale/blank local field (backend preserves when omitted).
    customers: function (r) { return { name: r.name, group_name: r.group,
      email: r.email === undefined ? undefined : (r.email || null),
      mobile: r.mobile === undefined ? undefined : (r.mobile || null),
      address: r.address,
      opening_due: (!/^\d+$/.test(String(r.id || "")) || r._dueAdjustmentCause)
        ? num(r.opening) : undefined,
      adjustment_cause: r._dueAdjustmentCause || undefined,
      branch_id: /^\d+$/.test(r.shopId || "") ? Number(r.shopId) : undefined }; },
    suppliers: function (r) { return { company_name: r.company || r.name,
      proprietor_name: r.proprietor, group_name: r.group,
      email: r.email === undefined ? undefined : (r.email || null),
      mobile: r.mobile === undefined ? undefined : (r.mobile || null),
      address: r.address,
      opening_due: (!/^\d+$/.test(String(r.id || "")) || r._dueAdjustmentCause)
        ? num(r.opening) : undefined,
      adjustment_cause: r._dueAdjustmentCause || undefined,
      branch_id: /^\d+$/.test(r.shopId || "") ? Number(r.shopId) : undefined }; },
    accounts: function (r) { return { name: r.name, opening_balance: num(r.opening), icon: r.icon || null,
      branch_id: /^\d+$/.test(r.shopId || "") ? Number(r.shopId) : undefined }; },
    collections: function (r) { return {
      customer_id: partyIdOf(S.customers, r.customerId),
      invoice_id: /^\d+$/.test(String(r.invoiceId || "")) ? Number(r.invoiceId) : undefined,
      branch_id: /^\d+$/.test(r.shopId) ? Number(r.shopId) : undefined,
      account_id: accountIdOf(r.account, r.accountId), amount: num(r.amount),
      category: r.category, note: r.desc, date: r.date }; },
    expenses: function (r) { return { branch_id: /^\d+$/.test(r.shopId) ? Number(r.shopId) : undefined,
      account_id: accountIdOf(r.account, r.accountId), title: r.desc || r.category,
      category: r.category, amount: num(r.amount), date: r.date }; },
    supplierPayments: function (r) { return {
      supplier_id: partyIdOf(S.suppliers, r.supplierId),
      purchase_id: /^\d+$/.test(String(r.purchaseId || "")) ? Number(r.purchaseId) : undefined,
      branch_id: /^\d+$/.test(r.shopId) ? Number(r.shopId) : undefined,
      account_id: accountIdOf(r.account, r.accountId), amount: num(r.amount),
      expense_category: r.category || undefined,
      supplier_group: r.group || undefined,
      note: r.desc, date: r.date }; },
    transfers: function (r) { return {
      from_account_id: accountIdOf(r.from, r.fromAccountId),
      to_account_id: accountIdOf(r.to, r.toAccountId), amount: num(r.amount),
      branch_id: /^\d+$/.test(r.shopId || "") ? Number(r.shopId) : undefined,
      method: r.method, note: r.desc, reference: r.ref, date: r.date }; },
    prodGroups: function (r) { return { name: r.name }; },
    units: function (r) { return { name: r.name }; },
    groups: function (r) { return { name: r.name }; },
    supplierGroups: function (r) { return { name: r.name }; },
    incomeCats: function (r) { return { name: r.name }; },
    expenseCats: function (r) { return { name: r.name }; },
    expenseSubCats: function (r) { return { name: r.name }; },
    damages: function (r) { return {
      branch_id: /^\d+$/.test(r.shopId) ? Number(r.shopId) : undefined,
      warehouse_id: /^\d+$/.test(String(r.warehouseId || "")) ? Number(r.warehouseId) : undefined,
      qty: num(r.qty), note: r.desc, date: r.date }; },
  };
  var ENDPOINTS = { shops: "/api/branches", users: "/api/users", products: "/api/products",
    customers: "/api/customers", suppliers: "/api/suppliers", accounts: "/api/accounts",
    collections: "/api/collections", expenses: "/api/expenses",
    supplierPayments: "/api/supplier-payments", transfers: "/api/transfers",
    prodGroups: "/api/product-groups", units: "/api/product-units",
    groups: "/api/customer-groups", supplierGroups: "/api/supplier-groups",
    incomeCats: "/api/income-heads", expenseCats: "/api/expense-heads",
    expenseSubCats: "/api/expense-subheads", damages: "/api/product-damage" };
  // Money documents have no PUT endpoint (edit = delete + re-add), but
  // DELETE exists for all of them and must sync, else bootstrap
  // brings the deleted row back.
  var NO_PUT = {}; // money edits now persist via PUT reverse+reapply
  // Name-list stores delete by NAME, not numeric id.
  var DELETE_BY_NAME = { supplierGroups: 1, incomeCats: 1, expenseCats: 1,
    expenseSubCats: 1 };
  // Simple name stores have no PUT either; rename = delete old + add new
  // is handled by create/delete diff, so skip PUT for them.
  var NO_PUT_SIMPLE = { prodGroups: 1, units: 1, groups: 1, supplierGroups: 1,
    incomeCats: 1, expenseCats: 1, expenseSubCats: 1 };
  // Cause of Delete typed in the confirm modal (window.__deleteCause,
  // set by App.doConfirm). Financial deletes must carry it to the API.
  function deleteCauseText() {
    var c = window.__deleteCause;
    return c && c.cause && Date.now() - c.at < 300000 ? c.cause : "";
  }
  function snapshot() {
    var snap = {};
    Object.keys(ENDPOINTS).forEach(function (k) {
      snap[k] = {}; (S[k] || []).forEach(function (r) { snap[k][r.id] = JSON.stringify(r); }); });
    return snap;
  }
  var diffInFlight = {};
  function diffOnce(key, fn) { // the 60ms + 1200ms double pass must not
    if (diffInFlight[key]) return; // double-POST/PUT/DELETE the same row
    diffInFlight[key] = 1;
    var started = Date.now();
    // Success: keep the tombstone past the 1200ms second diff pass (and
    // a slow confirm), else a fast first call lets the second pass
    // re-fire. Failure: clear it once that second pass has gone by, so
    // the user can retry a rejected delete/save straight away instead
    // of being silently blocked for 10 seconds.
    fn().then(function (result) {
      // sync() reports failure by resolving false, not rejecting.
      setTimeout(function () { delete diffInFlight[key]; },
        result === false ? Math.max(0, 1400 - (Date.now() - started)) : 10000);
    }, function () {
      setTimeout(function () { delete diffInFlight[key]; },
        Math.max(0, 1400 - (Date.now() - started))); });
  }
  /* User password captured at form submit / confirm time (never stored
     in S or localStorage). The confirm modal can sit open past the
     60ms/1200ms diff passes, so the capture is stashed here and the
     applyUser argument (which still carries it after Confirm) is the
     authoritative source for the diff payload. */
  var pendingUserPassword = null, resetNonce = 0;
  function captureUserPassword(extra, method, args) {
    try {
      var data = args && args[0];
      if (method === "applyUser" && data && typeof data === "object" && data.userId) {
        extra.userKey = data.id || data.userId;
        extra.isEdit = !!data.id;
        extra.fromApplyUser = true;
        extra.resetNonce = ++resetNonce;
        if (data.password) extra.password = data.password;
      } else if (method === "doConfirm" && window.App &&
          App._pendingUser && App._pendingUser.password) {
        // Confirm modal: the form is gone, _pendingUser carries it.
        extra.password = App._pendingUser.password;
        extra.userKey = App._pendingUser.id || App._pendingUser.userId;
        extra.isEdit = !!App._pendingUser.id;
      } else {
        var pwEl = document.getElementById("uf-password");
        if (pwEl && pwEl.value) {
          extra.password = pwEl.value;
          var idEl = document.getElementById("uf-userid");
          extra.userKey = (method === "saveUser" && args[1]) ||
            (idEl ? idEl.value : null);
          extra.isEdit = method === "saveUser" ? !!args[1] : false;
        } else if (data && data.target) {
          var fd = new FormData(data.target);
          extra.password = fd.get("password") || fd.get("newPassword") || undefined;
        }
      }
      if (extra.password) {
        pendingUserPassword = { password: extra.password,
          userKey: extra.userKey || null, isEdit: !!extra.isEdit,
          at: Date.now() };
      } else if (pendingUserPassword &&
          Date.now() - pendingUserPassword.at < 300000 &&
          method === "doConfirm") {
        extra.password = pendingUserPassword.password;
        extra.userKey = extra.userKey || pendingUserPassword.userKey;
        extra.isEdit = extra.isEdit || pendingUserPassword.isEdit;
      }
    } catch (e) {}
  }
  function clearPendingPassword(userKey) {
    if (pendingUserPassword &&
        (!userKey || pendingUserPassword.userKey === userKey))
      pendingUserPassword = null;
  }

  /* Permission guard: NO optimistic local create/edit/delete without
     permission — not even for one second. Runs synchronously right
     after the UI handler, rolls the local change back immediately,
     shows an English warning popup, and never calls the API.
     Backend requirePerm remains the second line of defence. */
  var PERM_ROUTE = { shops: "branches", users: "users", products: "newproduct",
    customers: "newcustomer", suppliers: "supplier", accounts: "newaccount",
    collections: "customerdue", expenses: "expense",
    supplierPayments: "supplierpayment", transfers: "transfer",
    prodGroups: "productgroup", units: "productunit", groups: "newgroup",
    supplierGroups: "supplier", incomeCats: "incomehead",
    expenseCats: "expensehead", expenseSubCats: "expensesubhead",
    damages: "productdamage" };
  function permAllowed(k, action) {
    if (typeof window.can !== "function") return true;
    if (k === "users") {
      if (action === "create") return can("users", "create");
      if (action === "edit")
        return (typeof window.canManageUsers === "function" && canManageUsers()) ||
          can("users", "edit");
      return can("users", action);
    }
    if (k === "collections" && action === "create")
      return can("customerdue", "create");
    if (k === "products" && action === "edit")
      return can("newproduct", "edit") || can("productlist", "edit");
    return can(PERM_ROUTE[k], action);
  }
  function permDeniedPopup(k, action) {
    var label = (window.pageLabel ? pageLabel(PERM_ROUTE[k]) : PERM_ROUTE[k]);
    var act = action === "create" ? "Create / Add" :
      action === "edit" ? "Edit" : "Delete";
    var msg = "Permission required: " + label + " — " + act +
      " access is required. Nothing was created or changed. Ask Admin to grant it.";
    if (window.openModal) {
      openModal("Permission required",
        '<p class="helper" id="perm-guard-msg"></p>' +
        '<div class="modalfoot"><button type="button" class="btn" onclick="App.closeModal()">OK</button></div>');
      var el = document.getElementById("perm-guard-msg");
      if (el) el.textContent = msg;
    } else if (window.toast) toast(msg);
  }
  function guardDiff(before) {
    var denied = null;
    Object.keys(ENDPOINTS).forEach(function (k) {
      var rows = S[k] || [], now = {};
      rows.forEach(function (r) { now[r.id] = r; });
      // unauthorized CREATE: remove local row at once
      if (!permAllowed(k, "create")) {
        S[k] = rows.filter(function (r) {
          var fromServer = (k === "users" ? !!r.apiId : /^\d+$/.test(r.id)) ||
            /^(sg|ic|ec|es)\d+$/.test(r.id);
          if (!before[k][r.id] && !fromServer) {
            denied = denied || { k: k, action: "create" }; return false;
          }
          return true;
        });
        rows = S[k]; now = {};
        rows.forEach(function (r) { now[r.id] = r; });
      }
      // unauthorized EDIT: restore previous row (accounts balance-only
      // changes from money entries are not an account edit)
      if (k !== "accounts" && !NO_PUT[k] && !permAllowed(k, "edit")) {
        rows.forEach(function (r, i) {
          var isApi = k === "users" ? !!r.apiId : /^\d+$/.test(r.id);
          if (k === "products" && before[k][r.id]) {
            var _strip = function (x) { var c = JSON.parse(JSON.stringify(x));
              delete c.shops; delete c.qty; delete c.purchaseQty;
              delete c.saleQty; delete c.returnQty; return JSON.stringify(c); };
            try {
              if (_strip(JSON.parse(before[k][r.id])) === _strip(r)) return;
            } catch (e) {}
          }
          if (before[k][r.id] && isApi &&
              before[k][r.id] !== JSON.stringify(r)) {
            try { rows[i] = JSON.parse(before[k][r.id]); } catch (e) {}
            denied = denied || { k: k, action: "edit" };
          }
        });
      }
      // unauthorized DELETE: restore deleted server row
      if (k !== "shops" && !permAllowed(k, "delete")) {
        Object.keys(before[k]).forEach(function (idKey) {
          if (now[idKey]) return;
          var oldRow = null;
          try { oldRow = JSON.parse(before[k][idKey]); } catch (e) {}
          var isServer = oldRow && (DELETE_BY_NAME[k] ? !!oldRow.name :
            k === "users" ? !!oldRow.apiId : /^\d+$/.test(idKey));
          if (isServer) {
            S[k].push(oldRow);
            denied = denied || { k: k, action: "delete" };
          }
        });
      }
    });
    if (denied) {
      if (window.render) render(false);
      permDeniedPopup(denied.k, denied.action);
    }
    return !!denied;
  }
  function diffSync(before, extra) {
    guardDiff(before); // second line: never POST/PUT/DELETE unauthorized
    if (!online || !token) return;
    /* Edit with a new password: reset-password API, never silently
       ignored (the row itself may be unchanged, so this cannot ride
       on the PUT diff below). */
    if (extra && extra.fromApplyUser && extra.isEdit && extra.password) {
      var target = (S.users || []).filter(function (u) {
        return u.id === extra.userKey || u.userId === extra.userKey; })[0];
      if (target && target.apiId) {
        diffOnce("users:reset:" + target.apiId + ":" + extra.resetNonce,
          function () {
            return sync("Password reset", async function () {
              // Let a parallel user PUT land first (reset revokes sessions).
              await new Promise(function (r) { setTimeout(r, 400); });
              for (var i = 0; i < 50 && syncing > 1; i++)
                await new Promise(function (r) { setTimeout(r, 100); });
              await api("/api/users/" + target.apiId + "/reset-password",
                { method: "POST", body: { password: extra.password } });
              clearPendingPassword(extra.userKey);
              if (window.toast) toast("Password reset: " + target.userId +
                " — the user must log in again");
            }); });
      } else if (!extra._resetWarned) {
        extra._resetWarned = true;
        if (window.toast) toast("Password was not reset — this user is " +
          "not synced to the server yet. Please use Reset Password.");
      }
    }
    Object.keys(ENDPOINTS).forEach(function (k) {
      var now = {}; (S[k] || []).forEach(function (r) { now[r.id] = r; });
      Object.keys(now).forEach(function (idKey) {
        var r = now[idKey], isApi = k === "users" ? !!r.apiId : /^\d+$/.test(idKey);
        // A row that appears with a server id (numeric, a user apiId, or
        // a bootstrap name-list id) came FROM the server via a bootstrap
        // refresh that landed between the 60ms and 1200ms diff passes —
        // it is the same row just created locally under a uid, never a
        // new local create. POSTing it again duplicated the record
        // (customer/supplier/account/... created twice, product stock
        // merged twice). Only local-only uid rows are creates.
        var fromServer = isApi || /^(sg|ic|ec|es)\d+$/.test(idKey);
        if (r._offlinePending || r._syncFailed) return; // queue owns it
        if (!before[k][idKey]) { if (fromServer) return; // server row, not a create
          diffOnce(k + ":add:" + idKey, function () {
            var userCopy = k === "users" ? JSON.parse(JSON.stringify(r)) : null;
            return sync(k === "collections" ? "Customer Due payment" : k, async function () {
              var body = PAYLOADS[k](r);
              // New customer/supplier/account belongs to the operating
              // branch — never silently global from a branch user.
              if (["customers", "suppliers", "accounts"].indexOf(k) >= 0 &&
                  body.branch_id == null && window.operatingShopId) {
                var opShop = operatingShopId();
                if (/^\d+$/.test(opShop || "")) body.branch_id = Number(opShop);
              }
              if (k === "collections" && (!body.customer_id || !body.account_id))
                throw unmatchedError("Customer/account", r.customer);
              if (k === "supplierPayments" && (!body.supplier_id || !body.account_id))
                throw unmatchedError("Supplier/account", r.supplier);
              if (k === "expenses" && !body.account_id)
                throw unmatchedError("Account", r.account);
              if (k === "transfers" && (!body.from_account_id || !body.to_account_id))
                throw unmatchedError("Account", r.from);
              if (k === "users") {
                var pw = extra && extra.password &&
                  (!extra.userKey || extra.userKey === r.userId ||
                   extra.userKey === r.id) ? extra.password
                  : (pendingUserPassword &&
                     (!pendingUserPassword.userKey ||
                      pendingUserPassword.userKey === r.userId)
                     ? pendingUserPassword.password : null);
                if (!pw) throw new Error("Password is required — " +
                  "please create the user again with a password");
                body.password = pw;
              }
              if (k === "damages") { // create lives under the product
                var prod = productOf(r);
                if (!prod || !/^\d+$/.test(prod.id))
                  throw unmatchedError("Product", r.product);
                await api("/api/products/" + prod.id + "/damage",
                  { method: "POST", body: body });
              } else await api(ENDPOINTS[k], { method: "POST", body: body });
              if (k === "users") clearPendingPassword(r.userId);
            }, k === "users" ? function (e) {
              // Never silently lose a created user: clear English popup
              // with the server reason, form restored for correction.
              var reason = isOffline(e) ? "API DOWN \u2014 no server connection."
                : (e && e.message ? e.message : "The server rejected this user.");
              if (window.openModal) {
                openModal("User was not created",
                  '<p class="helper" id="user-create-error"></p>' +
                  '<p class="helper">The user was not saved. Check the details and try again.</p>' +
                  '<div class="modalfoot"><button type="button" class="btn" id="user-create-retry">Edit and Try Again</button></div>');
                var errEl = document.getElementById("user-create-error");
                if (errEl) errEl.textContent = reason;
                var retry = document.getElementById("user-create-retry");
                if (retry) retry.onclick = function () {
                  App.userModal();
                  var set = function (id, v) { var el = document.getElementById(id); if (el) el.value = v == null ? "" : v; };
                  set("uf-userid", userCopy.userId); set("uf-name", userCopy.name);
                  set("uf-contact", userCopy.contact); set("uf-status", userCopy.status);
                  set("uf-can-create", userCopy.canCreateUsers ? "1" : "0");
                  var pw = pendingUserPassword && pendingUserPassword.password;
                  if (pw) set("uf-password", pw);
                  var all = document.getElementById("uf-all-branches");
                  if (all) { all.checked = (userCopy.shopIds || []).indexOf("all") >= 0;
                    if (all.checked && App.userAllBranchesToggle) App.userAllBranchesToggle(all); }
                  document.querySelectorAll(".uf-branch").forEach(function (cb) {
                    cb.checked = (userCopy.shopIds || []).indexOf(cb.value) >= 0; });
                  document.querySelectorAll(".perm-act").forEach(function (cb) {
                    var acts = (userCopy.permissions || {})[cb.getAttribute("data-route")] || [];
                    cb.checked = acts.indexOf(cb.getAttribute("data-action")) >= 0; });
                  if (App.permChanged) App.permChanged();
                };
              } else if (window.toast) toast("User was not created: " + reason);
            } : undefined); });
        } else if (before[k][idKey] !== JSON.stringify(r) &&
            (isApi || /^(sg|ic|ec|es)\d+$/.test(idKey)) && !NO_PUT[k]) {
          var putCopy = k === "users" ? JSON.parse(JSON.stringify(r)) : null;
          diffOnce(k + ":put:" + idKey + ":" + JSON.stringify(r), function () {
            return sync(k, async function () {
              var body = PAYLOADS[k](r);
              if (k === "products") {
                var oldRow = {};
                try { oldRow = JSON.parse(before[k][idKey] || "{}"); } catch (e) {}
                // Delta against the qty this screen saw: another
                // terminal's sale/purchase is never overwritten.
                body.stocks = (body.stocks || []).map(function (st) {
                  var o = (oldRow.shops || {})[st.branch_id] || {};
                  st.base_qty = num(o.qty);
                  return st;
                }).filter(function (st) {
                  var o = (oldRow.shops || {})[st.branch_id] || {};
                  return num(st.qty) !== num(o.qty) ||
                    num(st.discount) !== num(o.discount); });
              }
              if (["collections","expenses","supplierPayments","transfers"].indexOf(k) >= 0) {
                var oldM = {};
                try { oldM = JSON.parse(before[k][idKey] || "{}"); } catch (e) {}
                var lr = lockedCheck(oldM.shopId || r.shopId,
                  body.account_id || body.from_account_id, oldM.date || r.date, k) ||
                  lockedCheck(r.shopId, body.account_id || body.from_account_id,
                    r.date, k);
                if (lr) { var le = new Error(lr); le.code = "PERIOD_LOCKED"; throw le; }
              }
              var putPath = ENDPOINTS[k] + "/" +
                (k === "users" ? r.apiId : idKey);
              if (NO_PUT_SIMPLE[k]) { // rename: numeric id or old name
                var oldSimple = {};
                try { oldSimple = JSON.parse(before[k][idKey] || "{}"); }
                catch (e) {}
                if (oldSimple.name === r.name) return;
                putPath = ENDPOINTS[k] + "/" + (/^\d+$/.test(idKey)
                  ? idKey : encodeURIComponent(oldSimple.name || ""));
                body = { name: r.name };
              }
              await api(putPath, { method: "PUT", body: body });
              if (k === "users" && window.toast)
                toast("User updated and saved to database: " + r.userId);
            }, k === "users" ? function (e) {
              var reason = isOffline(e) ? "API DOWN \u2014 no server connection."
                : (e && e.message ? e.message : "The server rejected this update.");
              if (window.openModal) {
                openModal("User was not updated",
                  '<p class="helper" id="user-update-error"></p>' +
                  '<p class="helper">Nothing was saved to the database. Check the details and try again.</p>' +
                  '<div class="modalfoot"><button type="button" class="btn gray" onclick="App.closeModal()">Close</button>' +
                  '<button type="button" class="btn" id="user-update-retry">Edit and Try Again</button></div>');
                var errEl = document.getElementById("user-update-error");
                if (errEl) errEl.textContent = reason;
                var retry = document.getElementById("user-update-retry");
                if (retry) retry.onclick = function () {
                  App.userModal(putCopy.id);
                  var set = function (id, v) { var el = document.getElementById(id);
                    if (el) el.value = v == null ? "" : v; };
                  set("uf-name", putCopy.name); set("uf-contact", putCopy.mobile);
                  set("uf-email", putCopy.email); set("uf-status", putCopy.status);
                  var roleEl = document.getElementById("uf-role");
                  if (roleEl && putCopy.roleId &&
                      roleEl.querySelector('option[value="role:' + putCopy.roleId + '"]'))
                    roleEl.value = "role:" + putCopy.roleId;
                  else if (roleEl && roleEl.querySelector(
                      'option[value="' + putCopy.role + '"]'))
                    roleEl.value = putCopy.role;
                  if (roleEl && App.userRoleChange)
                    App.userRoleChange(roleEl.value); // ticks restored below
                  var all = document.getElementById("uf-all-branches");
                  if (all) { all.checked = (putCopy.shopIds || []).indexOf("all") >= 0;
                    if (all.checked && App.userAllBranchesToggle)
                      App.userAllBranchesToggle(all); }
                  document.querySelectorAll(".uf-branch").forEach(function (cb) {
                    if (!all || !all.checked)
                      cb.checked = (putCopy.shopIds || []).indexOf(cb.value) >= 0; });
                  var cc = document.getElementById("uf-can-create");
                  if (cc && !cc.disabled)
                    cc.value = putCopy.canCreateUsers ? "1" : "0";
                  document.querySelectorAll(".perm-act").forEach(function (cb) {
                    if (cb.disabled) return;
                    var acts = (putCopy.permissions || {})[cb.getAttribute("data-route")] || [];
                    cb.checked = acts.indexOf(cb.getAttribute("data-action")) >= 0; });
                  if (App.permChanged) App.permChanged();
                };
              } else if (window.toast)
                toast("User was not updated: " + reason);
            } : undefined); });
        }
      });
      Object.keys(before[k]).forEach(function (idKey) {
        if (now[idKey]) return;
        // Branch delete goes only through delBranchConfirm with the
        // user's password — never a password-less diff DELETE (a stale
        // snapshot from an earlier action could otherwise fire one).
        if (k === "shops") return;
        var oldRow = null;
        try { oldRow = JSON.parse(before[k][idKey]); } catch (e) {}
        var delPath = null;
        if (DELETE_BY_NAME[k] && oldRow && oldRow.name)
          delPath = ENDPOINTS[k] + "/" + encodeURIComponent(oldRow.name);
        else if (k === "users" && oldRow && oldRow.apiId)
          delPath = ENDPOINTS[k] + "/" + oldRow.apiId;
        else if (/^\d+$/.test(idKey)) delPath = ENDPOINTS[k] + "/" + idKey;
        if (!delPath) return; // local-only row, nothing on server
        var finDel = { collections: 1, expenses: 1, supplierPayments: 1,
          transfers: 1 }[k];
        diffOnce(k + ":del:" + delPath, function () {
          return sync(k, async function () {
            await api(delPath, { method: "DELETE",
              body: finDel ? { cause: deleteCauseText() } : undefined }); }); });
      });
    });
  }
  // delBranch is NOT diff-synced: it only opens the password modal, and
  // delBranchConfirm calls DELETE explicitly with the password. A diff
  // pass here would re-DELETE without the password after local removal.
  ["submitCrud", "submitModal", "saveBranch", "toggleBranch",
   "saveUser", "applyUser", "toggleUser", "delUser", "delRow", "simpleAdd", "simpleEdit", "doConfirm",
   "simpleDel", "deleteCustomerGroup", "saveQuickProduct"].forEach(function (m) {
    if (typeof App[m] !== "function") return;
    var orig = App[m];
    App[m] = function () {
      var before = snapshot(), extra = {};
      captureUserPassword(extra, m, arguments);
      var out = orig.apply(this, arguments);
      guardDiff(before); // synchronous rollback before anything is seen/saved
      // confirm-modal deletes complete later; diff again shortly after
      setTimeout(function () { diffSync(before, extra); }, 60);
      setTimeout(function () { diffSync(before, extra); }, 1200);
      return out;
    };
  });

  /* Due pay queue: customer collection + supplier payment module. */
  if (typeof App.doCustPay === "function") {
    var origCustPay = App.doCustPay;
    App.doCustPay = function (e, name, customerIdArg) {
      var fd = null, amt = 0, acc = "Cash", date = dhakaToday(), selInv = "";
      try { fd = new FormData(e.target);
        amt = num(fd.get("amount")); acc = fd.get("account") || "Cash";
        selInv = fd.get("invoice_id") || "";
        date = fd.get("date") || dhakaToday(); } catch (x) {}
      var cust = (S.customers || []).filter(function (c) {
        return String(c.id) === String(customerIdArg || ""); })[0];
      var lr = lockedCheck(window.operatingShopId ? operatingShopId() : "",
        accountIdOf(acc, null), date, "due pay");
      if (lr) { lockedPopup(lr); return false; }
      var beforeIds = {};
      (S.collections || []).forEach(function (r) { beforeIds[r.id] = 1; });
      var capPrint = null, origPrint2 = window.printHtml;
      if (origPrint2) window.printHtml = function (html, auto) {
        capPrint = { html: html, auto: auto }; };
      var out = origCustPay.apply(this, arguments);
      setTimeout(function () { window.printHtml = origPrint2; }, 600);
      var row = (S.collections || []).filter(function (r) {
        return !beforeIds[r.id]; })[0];
      if (!row || !(amt > 0)) return out;
      try {
        var customerId = partyIdOf(S.customers,
          row.customerId || customerIdArg || (cust && cust.id));
        if (!customerId) throw unmatchedError("Customer", name);
        var accountId = accountIdOf(acc, row.accountId);
        if (!accountId) throw unmatchedError("Account", acc);
        row.customerId = String(customerId); row.accountId = String(accountId);
        queueOrSync({ kind: "due_pay", label: "Due Pay",
          path: "/api/collections",
          body: { customer_id: customerId,
            invoice_id: /^\d+$/.test(String(selInv || row.invoiceId || ""))
              ? Number(selInv || row.invoiceId) : undefined,
            branch_id: Number(row.shopId),
            account_id: accountId, amount: amt, date: date,
            category: "Due Collection", note: "Due payment" },
          amount: amt, party: name || row.customer || "",
          branchId: String(row.shopId || ""),
          local: { store: "collections",
            record: JSON.parse(JSON.stringify(row)) } },
          function () { row._offlinePending = true;
            setTimeout(function () {
              if (capPrint && origPrint2) origPrint2(capPrint.html, capPrint.auto);
            }, 400); });
      } catch (err) { saveErrorPopup("Due Pay", err); refreshSoon(); }
      return out;
    };
  }
  if (typeof App.submitSupplierPayment === "function") {
    var origSubmitSP = App.submitSupplierPayment;
    App.submitSupplierPayment = function (e) {
      var sp = window.SP ? JSON.parse(JSON.stringify(SP)) : {};
      var isEdit = !!sp.editId;
      if (isEdit && (!online || !token)) {
        if (window.toast) toast("Supplier payment edit needs connection — reconnect and save again");
        return false;
      }
      var lr = lockedCheck(sp.shopId, accountIdOf(sp.account, sp.accountId),
        sp.date || dhakaToday(), "supplier payment");
      if (lr) { lockedPopup(lr); return false; }
      var beforeIds = {};
      (S.supplierPayments || []).forEach(function (r) { beforeIds[r.id] = 1; });
      var out = origSubmitSP.apply(this, arguments);
      var row = isEdit
        ? (S.supplierPayments || []).filter(function (r) {
            return String(r.id) === String(sp.editId); })[0]
        : (S.supplierPayments || []).filter(function (r) {
            return !beforeIds[r.id]; })[0];
      if (!row) return out;
      try {
        var supplierId = partyIdOf(S.suppliers, row.supplierId || sp.supplierId);
        if (!supplierId) throw unmatchedError("Supplier", row.supplier);
        var accountId = accountIdOf(row.account, row.accountId || sp.accountId);
        if (!accountId) throw unmatchedError("Account", row.account);
        var purchaseId = /^\d+$/.test(String(row.purchaseId || sp.purchaseId || ""))
          ? Number(row.purchaseId || sp.purchaseId) : undefined;
        row.supplierId = String(supplierId); row.accountId = String(accountId);
        if (purchaseId) row.purchaseId = String(purchaseId);
        var body = { supplier_id: supplierId, purchase_id: purchaseId,
          branch_id: Number(row.shopId), account_id: accountId,
          amount: num(row.amount), date: row.date,
          expense_category: row.category || undefined,
          supplier_group: row.group || undefined, note: row.desc || undefined };
        if (isEdit) {
          sync("Supplier Payment", async function () {
            await api("/api/supplier-payments/" + sp.editId,
              { method: "PUT", body: body }); });
        } else {
          queueOrSync({ kind: "due_pay", label: "Supplier Payment",
            path: "/api/supplier-payments", body: body,
            amount: num(row.amount), party: row.supplier || "",
            branchId: String(row.shopId || ""),
            local: { store: "supplierPayments",
              record: JSON.parse(JSON.stringify(row)) } },
            function () { row._offlinePending = true; });
        }
      } catch (err) { saveErrorPopup("Supplier Payment", err); refreshSoon(); }
      return out;
    };
  }
  /* Multi Shop Discount: own endpoint + own permission, qty untouched */
  ["saveMultiDiscount"].forEach(function (m) {
    if (typeof App[m] !== "function") return;
    var orig = App[m];
    App[m] = function () {
      var before = JSON.parse(JSON.stringify(S.products));
      var out = orig.apply(this, arguments);
      if (online && token) S.products.forEach(function (p) {
        var old = before.filter(function (x) { return x.id === p.id; })[0];
        if (!old || !/^\d+$/.test(p.id)) return;
        Object.keys(p.shops || {}).forEach(function (bid) {
          if (!/^\d+$/.test(bid)) return;
          var o = old.shops[bid] || {}, n = p.shops[bid];
          if (num(o.discount) !== num(n.discount))
            sync("Discount", async function () {
              await api("/api/products/" + p.id + "/discount", { method: "PUT", body: {
                branch_id: Number(bid), discount: num(n.discount) } }); });
        });
      });
      return out;
    };
  });
  /* stock update only — discount never sent, stock perm cannot change it */
  ["saveMultiStock", "saveStockUpdate"].forEach(function (m) {
    if (typeof App[m] !== "function") return;
    var orig = App[m];
    App[m] = function () {
      var before = JSON.parse(JSON.stringify(S.products));
      var out = orig.apply(this, arguments);
      if (online && token) S.products.forEach(function (p) {
        var old = before.filter(function (x) { return x.id === p.id; })[0];
        if (!old || !/^\d+$/.test(p.id)) return;
        Object.keys(p.shops || {}).forEach(function (bid) {
          if (!/^\d+$/.test(bid)) return;
          var o = old.shops[bid] || {}, n = p.shops[bid];
          if (num(o.qty) !== num(n.qty))
            sync("Stock", async function () {
              await api("/api/products/" + p.id + "/stock", { method: "PUT", body: {
                branch_id: Number(bid), qty: num(n.qty), base_qty: num(o.qty),
                mode: "set" } }); });
        });
      });
      return out;
    };
  });
  /* return / exchange / delete / restore / pay due.
     Confirm-gated actions (invReturn / invDelete / delStaffPayment) only
     OPEN a confirm modal in the original handler — the local change runs
     inside the confirm callback. The API sync must therefore fire from
     inside that callback, never on a timer after the first click:
     previously a 1200ms setTimeout sent the return/delete to the server
     even when the user never pressed Confirm (or pressed Cancel), so the
     invoice came back returned/deleted on the next refresh.
     Immediate actions (invRestore, no confirm) pass opts.before /
     opts.done so sync fires only when the local change actually happened
     (not when validation blocked it). */

  async function queueOrSync(entry, onOk, onFail) {
    entry.body = entry.body || {};
    entry.body.idempotency_key = entry.body.idempotency_key || newIdemKey();
    entry.body.client_uuid = entry.body.idempotency_key;
    entry.id = entry.body.idempotency_key;
    try {
      if (!online || !token) throw Object.assign(new Error(DOWN_MSG), { isDown: true });
      var res = await api(entry.path, { method: entry.method || "POST",
        body: entry.body, timeout: 15000 });
      if (onOk) onOk(res);
      refreshSoon();
      return true;
    } catch (e) {
      if (isOffline(e)) {
        try {
          await queueAdd(entry);
          if (window.toast) toast("Saved offline — will sync automatically when connection returns");
          if (onOk) onOk(null);
          if (window.render) render(false);
          return true;
        } catch (qErr) {
          saveErrorPopup(entry.label || "Save", new Error(
            "Offline save could not be stored on this device — nothing was saved. Free browser storage and try again."));
          if (onFail) onFail(qErr);
          return false;
        }
      }
      if (e.code === "PERIOD_LOCKED") lockedPopup(e.message);
      else saveErrorPopup(entry.label || "Save", e);
      if (onFail) onFail(e);
      refreshSoon();
      return false;
    }
  }
  function pendingOriginal(rec) {
    return !!(rec && (rec._offlinePending || rec._syncFailed ||
      !/^\d+$/.test(String(rec.id))));
  }
  function wrapInvoiceAction(m, fn, opts) {
    if (typeof App[m] !== "function") return;
    var orig = App[m];
    App[m] = function () {
      var args = arguments, fired = false, confirmSeen = false;
      var pre = opts && opts.before ? opts.before(args) : null;
      var capturedPrint = null, origPrint = window.printHtml;
      function releasePrint() {
        if (capturedPrint && origPrint)
          origPrint(capturedPrint.html, capturedPrint.auto);
        capturedPrint = null;
      }
      function fire() {
        if (fired) return; // double Confirm click = one API call
        fired = true;
        fn(args, releasePrint);
      }
      var origConfirm = window.confirmModal;
      if (typeof origConfirm === "function") {
        window.confirmModal = function (msg, cb, label, confirmOpts) {
          confirmSeen = true;
          window.confirmModal = origConfirm;
          origConfirm(msg, function () {
            if (origPrint) window.printHtml = function (html, auto) {
              capturedPrint = { html: html, auto: auto }; };
            var r;
            try { r = cb ? cb() : undefined; }
            finally { window.printHtml = origPrint; }
            fire();
            return r;
          }, label, confirmOpts);
        };
      }
      var out;
      try { out = orig.apply(this, args); }
      finally {
        if (window.confirmModal !== origConfirm)
          window.confirmModal = origConfirm;
      }
      if (!confirmSeen && opts && opts.done && opts.done(args, pre)) fire();
      return out;
    };
  }
  wrapInvoiceAction("invReturn", function (a, releasePrint) {
    if (!/^\d+$/.test(String(a[0]))) {
      if (window.toast) toast("This invoice is still waiting to sync — return it after sync completes");
      return;
    }
    var ret = (S.returns || []).filter(function (r) {
      return String(r.id) === String(a[0]); })[0] || {};
    queueOrSync({ kind: "return", label: "Return",
      path: "/api/invoices/" + a[0] + "/return", body: {},
      amount: num(ret.totalBill), party: ret.customer || "",
      branchId: String(ret.shopId || ""),
      local: { store: "returns", record: JSON.parse(JSON.stringify(ret)),
        removeStore: "invoices", removeId: String(a[0]) } },
      releasePrint);
  }, { before: function (a) {
      var inv = (S.invoices || []).filter(function (r) {
        return String(r.id) === String(a[0]); })[0];
      window.__ad360AllowConfirm = true;
      if (inv) {
        var lr = lockedCheck(inv.shopId, inv.accountId, inv.date, "return") ||
          lockedCheck(inv.shopId, inv.accountId, dhakaToday(), "return");
        if (lr) { lockedPopup(lr); }
      }
      return inv; } });
  /* exchange / partial return: capture EXC before local save, sync to API.
     (Previously local-only — server stock/due never moved.) */
  if (typeof App.excSave === "function") {
    var origExcSave = App.excSave;
    App.excSave = function () {
      var cap = null;
      try {
        if (window.EXC && /^\d+$/.test(String(EXC.id))) {
          var inv = S.invoices.filter(function (r) { return r.id === EXC.id; })[0];
          if (inv) cap = { id: EXC.id, settle: (+inv.due || 0) > 0.004 ? "due" : "cash",
            shopId: inv.shopId, accountId: inv.accountId, date: inv.date,
            customer: inv.customer,
            returned_items: (inv.items || []).map(function (it, idx) {
              var prod = productOf(it);
              if (num(EXC.ret[idx]) > 0 && (!prod || !/^\d+$/.test(prod.id)))
                throw unmatchedError("Product", it.name || it.code);
              return { product_id: prod ? Number(prod.id) : null,
                qty: num(EXC.ret[idx]) };
            }).filter(function (x) { return x.product_id && x.qty > 0; }),
            new_items: (EXC.newItems || []).map(function (it) {
              var prod = productOf(it);
              if (!prod || !/^\d+$/.test(prod.id))
                throw unmatchedError("Product", it.name || it.code);
              return { product_id: Number(prod.id),
                qty: num(it.qty), discount: num(it.discAmt) };
            }).filter(function (x) { return x.qty > 0; }) };
        }
      } catch (e) { saveErrorPopup("Exchange", e); return false; }
      if (cap) {
        var lr = lockedCheck(cap.shopId, cap.accountId, cap.date, "exchange") ||
          lockedCheck(cap.shopId, cap.accountId, dhakaToday(), "exchange");
        if (lr) { lockedPopup(lr); return false; }
      }
      var out = origExcSave.apply(this, arguments);
      if (cap && cap.returned_items.length && !window.EXC) {
        var invAfter = (S.invoices || []).filter(function (r) {
          return String(r.id) === String(cap.id); })[0];
        var excRec = (S.exchanges || [])[0];
        queueOrSync({ kind: "exchange", label: "Exchange",
          path: "/api/invoices/" + cap.id + "/exchange",
          body: { returned_items: cap.returned_items,
            new_items: cap.new_items, settle: cap.settle },
          amount: excRec ? num(excRec.diff) : 0, party: cap.customer || "",
          branchId: String(cap.shopId || ""),
          local: invAfter ? { store: "exchanges",
            record: excRec ? JSON.parse(JSON.stringify(excRec)) : null,
            replaceStore: "invoices",
            replaceRecord: JSON.parse(JSON.stringify(invAfter)) } : null },
          function () { if (App.excPrintReady) App.excPrintReady(true); },
          function () { if (App.excPrintReady) App.excPrintReady(false); });
      }
      else if (!window.EXC && App.excPrintReady) App.excPrintReady(true);
      return out;
    };
  }
  /* purchase return: capture qty inputs before local save, sync to API */
  if (typeof App.purReturnSave === "function") {
    var origPurRetSave = App.purReturnSave;
    App.purReturnSave = function (id) {
      var cap = null;
      try {
        var pur = S.purchases.filter(function (r) { return r.id === id; })[0];
        if (pur && /^\d+$/.test(String(id))) {
          var items = [];
          document.querySelectorAll(".pur-ret-qty").forEach(function (inp) {
            var it = (pur.items || [])[Number(inp.getAttribute("data-idx"))];
            var qty = num(inp.value);
            if (!it || qty <= 0) return;
            var prod = productOf(it);
            if (!prod || !/^\d+$/.test(prod.id))
              throw unmatchedError("Product", it.name || it.code);
            items.push({ product_id: Number(prod.id), qty: qty });
          });
          if (items.length) cap = { id: id, items: items,
            before: num(pur.returnedAmount), shopId: pur.shopId,
            accountId: pur.accountId, date: pur.date, supplier: pur.supplier };
        }
      } catch (e) { saveErrorPopup("Purchase Return", e); return false; }
      if (cap) {
        var lr2 = lockedCheck(cap.shopId, cap.accountId, cap.date, "return") ||
          lockedCheck(cap.shopId, cap.accountId, dhakaToday(), "return");
        if (lr2) { lockedPopup(lr2); return false; }
      }
      var out = origPurRetSave.apply(this, arguments);
      if (cap) {
        var after = S.purchases.filter(function (r) { return r.id === cap.id; })[0];
        if (after && num(after.returnedAmount) > cap.before)
          queueOrSync({ kind: "purchase_return", label: "Purchase Return",
            path: "/api/purchases/" + cap.id + "/return",
            body: { items: cap.items },
            amount: num(after.returnedAmount) - cap.before,
            party: cap.supplier || "", branchId: String(cap.shopId || ""),
            local: { store: "purchases",
              record: JSON.parse(JSON.stringify(after)) } });
      }
      return out;
    };
  }
  wrapInvoiceAction("invDelete", function (a) {
    if (!/^\d+$/.test(String(a[1]))) return;
    var causeBody = { cause: deleteCauseText() };
    if (a[0] === "invoices") sync("Delete", async function () {
      await api("/api/invoices/" + a[1], { method: "DELETE", body: causeBody }); });
    else if (a[0] === "purchases") sync("Delete", async function () {
      await api("/api/purchases/" + a[1], { method: "DELETE", body: causeBody }); });
    else if (a[0] === "returns") sync("Delete return", async function () {
      await api("/api/invoices/" + a[1] + "/return",
        { method: "DELETE", body: causeBody }); });
    else if (a[0] === "recycle") sync("Delete", async function () {
      await api("/api/invoices/" + a[1] + "/permanent",
        { method: "DELETE", body: causeBody }); }); });
  wrapInvoiceAction("delStaffPayment", function (a) {
    var pay = (S.staffPayments || []).filter(function (r) {
      return String(r.id) === String(a[0]); })[0];
    if (pay && pay.payrollItemId) {
      var item = (S.payrollItems || []).filter(function (r) {
        return String(r.id) === String(pay.payrollItemId); })[0];
      if (item) {
        item.paid = Math.max(0, num(item.paid) - num(pay.amount));
        item.status = item.paid <= 0 ? "Pending"
          : item.paid + 0.004 >= num(item.net) ? "Paid" : "Partial";
        var pr = (S.payrolls || []).filter(function (r) {
          return String(r.id) === String(item.payrollId); })[0];
        if (pr) { pr.paid = Math.max(0, num(pr.paid) - num(pay.amount));
          if (pr.paid <= 0 && String(pr.status).toLowerCase() === "paid")
            pr.status = "Locked"; }
      }
    }
    if (/^\d+$/.test(String(a[0]))) sync("Delete", async function () {
      await api("/api/salary-payments/" + a[0], { method: "DELETE",
        body: { cause: deleteCauseText() } }); }); });
  wrapInvoiceAction("invRestore", function (a) {
    if (/^\d+$/.test(String(a[0]))) sync("Restore", async function () {
      await api("/api/invoices/" + a[0] + "/restore", { method: "POST", body: {} }); }); },
    { before: function (a) {
        return (S.recycle || []).some(function (r) { return r.id === a[0]; }); },
      done: function (a, wasInRecycle) {
        return !!wasInRecycle &&
          (S.invoices || []).some(function (r) { return r.id === a[0]; }); } });
  if (typeof App.doPay === "function") {
    var origDoPay = App.doPay;
    App.doPay = function (e, store, id) {
      var amt = 0, payAcc = null, payDate = null;
      try { var _fd = new FormData(e.target);
        amt = parseFloat(_fd.get("amount")) || 0;
        payAcc = _fd.get("account"); payDate = _fd.get("date"); } catch (x) {}
      var inv = (S[store] || []).filter(function (r) { return r.id === id; })[0];
      if (inv && pendingOriginal(inv)) {
        if (window.toast) toast("This record is still waiting to sync — pay due after sync completes");
        return false;
      }
      if (inv) {
        var lr = lockedCheck(inv.shopId, accountIdOf(payAcc || inv.account, inv.accountId),
          payDate || dhakaToday(), "due pay");
        if (lr) { lockedPopup(lr); return false; }
      }
      var beforeIds = {};
      (S.collections || []).forEach(function (r) { beforeIds[r.id] = 1; });
      (S.supplierPayments || []).forEach(function (r) { beforeIds[r.id] = 1; });
      var capPrint3 = null, origPrint3 = window.printHtml;
      if (origPrint3) window.printHtml = function (html, auto) {
        capPrint3 = { html: html, auto: auto }; };
      var out = origDoPay.apply(this, arguments);
      setTimeout(function () { window.printHtml = origPrint3; }, 600);
      if (!(amt > 0 && inv)) return out;
      var after = (S[store] || []).filter(function (r) { return r.id === id; })[0];
      var accountId = accountIdOf(payAcc || inv.account, null);
      var entry;
      try {
        if (store === "invoices") {
          var customerId = partyIdOf(S.customers, inv.customerId);
          if (!customerId) throw unmatchedError("Customer", inv.customer);
          entry = { kind: "due_pay", label: "Due Pay", path: "/api/collections",
            body: { customer_id: customerId, invoice_id: Number(id),
              branch_id: Number(inv.shopId), account_id: accountId,
              amount: amt, date: payDate || dhakaToday() },
            party: inv.customer || "" };
        } else {
          var supplierId = partyIdOf(S.suppliers, inv.supplierId);
          if (!supplierId) throw unmatchedError("Supplier", inv.supplier);
          entry = { kind: "due_pay", label: "Due Pay",
            path: "/api/supplier-payments",
            body: { supplier_id: supplierId, purchase_id: Number(id),
              branch_id: Number(inv.shopId), account_id: accountId,
              amount: amt, date: payDate || dhakaToday() },
            party: inv.supplier || "" };
        }
        if (!accountId) throw unmatchedError("Account", payAcc || inv.account);
      } catch (err) { saveErrorPopup("Due Pay", err); refreshSoon(); return out; }
      entry.amount = amt;
      entry.branchId = String(inv.shopId || "");
      entry.local = after ? { store: store,
        record: JSON.parse(JSON.stringify(after)) } : null;
      queueOrSync(entry, function () {
        setTimeout(function () {
          if (capPrint3 && origPrint3) origPrint3(capPrint3.html, capPrint3.auto);
        }, 450); });
      return out;
    };
  }
  /* settings / logo (points option removed) */
  [["saveBusiness", "business"], ["saveLoyalty", null]].forEach(function (pair) {
    if (typeof App[pair[0]] !== "function") return;
    var orig = App[pair[0]];
    App[pair[0]] = function () {
      // Suppress the local "saved" toast until the server confirms:
      // a failed/conflicting save must never look saved.
      var realToast = window.toast, held = [];
      if (online && token) window.toast = function (m) { held.push(m); };
      var out;
      try { out = orig.apply(this, arguments); }
      finally { window.toast = realToast; }
      if (online && token) sync("Settings", async function () {
        if (pair[1]) { var rr = await api("/api/settings/business", { method: "PUT",
          body: { value: S.business,
            base_updated_at: (window.AD360_SETTINGS_VERSIONS || {}).business || null } });
          if (rr && rr.updated_at) (window.AD360_SETTINGS_VERSIONS =
            window.AD360_SETTINGS_VERSIONS || {}).business = rr.updated_at; }
        else { /* points option removed: nothing to save */
          S.business.loyalty = { enabled: false, money: 0, points: 0,
            expiryDays: 0, expiryDate: "" }; } })
        .then(function (ok) { if (ok) held.forEach(function (m) { toast(m); }); });
      return out;
    };
  });

  if (typeof App.saveDefault === "function") {
    var origSaveDefault = App.saveDefault;
    App.saveDefault = function (e, kind) {
      var out = origSaveDefault.apply(this, arguments);
      if (online && token) sync("Settings", async function () {
        await api("/api/settings/" + (kind === "account" ? "default_account" : "default_customer"),
          { method: "PUT", body: { value: kind === "account" ? S.defaultAccount : S.defaultCustomer } }); });
      return out;
    };
  }

  /* ---------- branch delete: password re-entry, server verifies first.
     No optimistic local delete — wrong password leaves the branch and
     the modal exactly as they were. ---------- */
  var branchDelBusy = false;
  App.delBranchConfirm = async function (e, id) {
    e.preventDefault();
    if (guardDown()) return false;
    if (branchDelBusy) return false;
    var pwEl = document.getElementById("bd-password");
    var pw = pwEl ? pwEl.value : "";
    if (!pw) { toast("Enter your password to delete this branch"); return false; }
    if (!/^\d+$/.test(String(id))) { toast("Branch not found"); return false; }
    branchDelBusy = true;
    try {
      await api("/api/branches/" + id, { method: "DELETE", body: { password: pw } });
      if (pwEl) pwEl.value = "";
      if (App.applyDelBranch) App.applyDelBranch(id); // local removal + toast
      refreshSoon();
    } catch (err) {
      if (pwEl) { pwEl.value = ""; pwEl.focus(); }
      saveErrorPopup("Branch delete", err); // e.g. Incorrect password — branch was not deleted
    } finally { branchDelBusy = false; }
    return false;
  };

  /* ---------- password change (own) + reset (admin/delegated) ---------- */
  App.changePassword = async function (e) {
    e.preventDefault();
    if (guardDown()) return false;
    var cur = document.getElementById("cp-current").value;
    var nw = document.getElementById("cp-new").value;
    var cf = document.getElementById("cp-confirm").value;
    if (nw !== cf) { toast("Passwords do not match"); return false; }
    try {
      await api("/api/auth/change-password", { method: "POST",
        body: { current_password: cur, new_password: nw } });
      toast("Password changed — logged out from all devices. Please log in again.");
      forceLogin();
    } catch (err) { saveErrorPopup("Password change", err); }
    return false;
  };
  App.resetPassword = async function (e, id) {
    e.preventDefault();
    if (guardDown()) return false;
    var pw = document.getElementById("rp-password").value;
    var cf = document.getElementById("rp-confirm").value;
    if (pw !== cf) { toast("Passwords do not match"); return false; }
    var u = S.users.filter(function (x) { return x.id === id; })[0];
    if (!u || !u.apiId) { toast("User not found"); return false; }
    try {
      await api("/api/users/" + u.apiId + "/reset-password",
        { method: "POST", body: { password: pw } });
      toast("Password reset: " + u.userId + " — the user must log in again");
      if (window.closeModal) closeModal();
    } catch (err) { saveErrorPopup("Password reset", err); }
    return false;
  };

  /* ---------- Role Management (Admin only, server-enforced) ---------- */
  App.saveRole = async function (e, id) {
    e.preventDefault();
    if (guardDown()) return false;
    var nameEl = document.getElementById("rf-name");
    var name = nameEl ? nameEl.value.trim() : "";
    if (!name) { toast("Enter a role name"); return false; }
    var baseEl = document.getElementById("rf-base");
    var permissions = {};
    document.querySelectorAll(".role-perm-act:checked").forEach(function (cb) {
      var route = cb.getAttribute("data-route");
      if (!permissions[route]) permissions[route] = [];
      permissions[route].push(cb.getAttribute("data-action")); });
    var isNumeric = /^\d+$/.test(String(id || ""));
    try {
      if (isNumeric) await api("/api/roles/" + id, { method: "PUT", body: {
        name: name, base_role: baseEl ? baseEl.value.toLowerCase() : undefined,
        permissions: baseEl ? permissions : undefined } });
      else await api("/api/roles", { method: "POST", body: {
        name: name, base_role: baseEl ? baseEl.value.toLowerCase() : "staff",
        permissions: permissions } });
      toast(isNumeric ? "Role updated: " + name : "Custom role added: " + name);
      if (window.closeModal) closeModal();
      await refresh(true, true);
    } catch (err) { saveErrorPopup("Role", err); }
    return false;
  };
  /* Add Role (User & Permission page): save the role NAME only.
     Permissions stay empty on the role; each user is ticked manually. */
  App.saveRoleName = async function (e) {
    e.preventDefault();
    if (guardDown()) return false;
    var nameEl = document.getElementById("arn-name");
    var name = nameEl ? nameEl.value.trim() : "";
    if (!name) { toast("Enter a role name"); return false; }
    try {
      await api("/api/roles", { method: "POST", body: {
        name: name, base_role: "staff", permissions: {} } });
      toast("Role added: " + name);
      if (window.closeModal) closeModal();
      await refresh(true, true);
    } catch (err) { saveErrorPopup("Role", err); }
    return false;
  };
  App.delRole = function (id) {
    if (guardDown()) return;
    var r = (S.roles || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!r) return;
    if (r.isSystem) { toast("System roles cannot be deleted — you can rename them"); return; }
    var cnt = S.users.filter(function (u) { return String(u.roleId || "") === String(id); }).length;
    if (cnt) { toast("This role is assigned to " + cnt + " user(s). Reassign them first, then delete the role."); return; }
    confirmModal("Custom role " + r.name + " — delete? This cannot be undone.", async function () {
      try { await api("/api/roles/" + id, { method: "DELETE" });
        toast("Custom role deleted"); await refresh(true, true);
      } catch (err) { saveErrorPopup("Role delete", err); } });
  };

  /* Draft delete must reach server, else bootstrap brings it back. */
  var origDraftDelete = App.draftDelete;
  App.draftDelete = function (id) {
    var pdId = /^pd(\d+)$/.exec(String(id));
    if (online && token && pdId) {
      var origConfirmPd = window.confirmModal;
      window.confirmModal = function (msg, fn, label) {
        window.confirmModal = origConfirmPd;
        origConfirmPd(msg, async function () {
          try { await api("/api/purchase-drafts/" + pdId[1], { method: "DELETE" }); fn(); refreshSoon(); }
          catch (e) { saveErrorPopup("Purchase Draft delete", e); }
        }, label);
      };
      try { return origDraftDelete(id); }
      finally { window.confirmModal = origConfirmPd; }
    }
    if (!online || !token || !/^\d+$/.test(String(id))) return origDraftDelete(id);
    var origConfirm = window.confirmModal;
    window.confirmModal = function (msg, fn, label) {
      window.confirmModal = origConfirm;
      origConfirm(msg, async function () {
        try { await api("/api/drafts/" + id, { method: "DELETE" }); fn(); refreshSoon(); }
        catch (e) { saveErrorPopup("Draft delete", e); }
      }, label);
    };
    try { return origDraftDelete(id); }
    finally { window.confirmModal = origConfirm; }
  };

  /* ---------- API DOWN guard: block every work/mutation action ----------
     Wrapped last, outside all sync wrappers, so when the API is down the
     original action never runs and local data never changes.
     Read-only stays open: navigation, search, filters, view, print,
     export, theme, branch switch (view context). */
  var MUTATIONS = [
    // POS / purchase cart + save
    // Sale/purchase/return/exchange/due-pay cart+save stay usable
    // offline: they save to the durable queue and print after queueing.
    "quickProductModal", "saveQuickProduct",
    // invoice actions that are NOT offline-queued
    "invEdit",
    "invDelete", "invRestore", "draftOpen", "draftDelete",
    // CRUD / modal submits + add/edit openers
    "submitCrud", "submitModal", "editRow", "delRow",
    "simpleAdd", "simpleEdit", "simpleDel", "deleteCustomerGroup",
    "addAccountModal", "addIncomeCatModal", "addExpenseCatModal",
    "addCustomerModal", "addCustomerGroupModal", "addSupplierModal",
    "addSupplierGroupModal", "addGroupModal", "addProdGroupModal",
    "addUnitModal", "defaultAccountModal", "defaultCustomerModal", "saveDefault",
    // stock / discount / barcode write
    "saveMultiStock", "saveMultiDiscount", "saveStockUpdate", "createBarcode", "generateLabels",
    "printLabels", "barcodeReprint", "cbAdd", "cbSaveEdit", "cbDelete",
    // admin panel: branch / user / permission
    "branchModal", "saveBranch", "applyBranch", "toggleBranch", "delBranch",
    "delBranchConfirm",
    "userModal", "saveUser", "applyUser", "toggleUser", "delUser",
    "resetPasswordModal", "resetPassword", "changePasswordModal", "changePassword",
    "roleModal", "saveRole", "delRole", "addRoleNameModal", "saveRoleName",
    // settings / misc writes
    "saveBusiness", "saveLoyalty", "logoPick", "logoReset",
    "sendSupport",
    // staff/sms legacy writes (menus removed, guard anyway)
    "addStaff", "staffAction", "addSalary", "addAttendance", "sendSms",
    "delStaffPayment",
    // confirm-dialog execution is always a mutation (delete/return/etc.)
    "doConfirm",
  ];
  MUTATIONS.forEach(function (m) {
    if (typeof App[m] !== "function") return;
    var orig = App[m];
    App[m] = function () {
      if (m === "doConfirm" && window.__ad360AllowConfirm) {
        window.__ad360AllowConfirm = false;
        return orig.apply(this, arguments);
      }
      if (guardDown()) {
        var ev = arguments[0];
        if (ev && ev.preventDefault) ev.preventDefault();
        return false;
      }
      return orig.apply(this, arguments);
    };
  });

  /* ---------- live server metrics (Settings, admin) ---------- */
  var metricsTimer=null,metricsBusy=false;
  function fmtBytes(n){if(n==null||!isFinite(n))return "—";
    var u=["B","KB","MB","GB","TB"],i=0;while(n>=1024&&i<4){n/=1024;i++;}
    return (n>=100?Math.round(n):parseFloat(n.toFixed(2)))+" "+u[i];}
  function fmtPct(p){return (p<10?parseFloat(p.toFixed(2)):Math.round(p*10)/10)+"%";}
  function metricColor(p){return p==null?"#999":p>=90?"#b91c1c":p>=70?"#d97706":"#15803d";}
  function buildMetricCards(el){
    var defs=[["processes","Number of Processes","count"],["entryProcesses","Entry Processes","count"],
      ["physicalMemory","Physical Memory Usage","bytes"],["cpu","CPU Usage","percent"],
      ["disk","Disk Usage","bytes"],["databaseDisk","Database Disk Usage","bytes"],
      ["mysqlDisk","MySQL Disk Usage","bytes"],["postgresDisk","PostgreSQL Disk Usage","bytes"],
      ["mailingListDisk","Mailing Lists Disk Usage","bytes"],["bandwidth","Bandwidth","bytes"],
      ["addonDomains","Addon Domains","count"],["subdomains","Subdomains","count"],
      ["aliases","Aliases / Domains","count"],["mysqlDatabases","MySQL Databases","count"],
      ["postgresDatabases","PostgreSQL Databases","count"],["sqlDatabases","SQL Databases","count"],
      ["emailAccounts","Email Accounts","count"],["mailingLists","Mailing Lists","count"],
      ["autoresponders","Autoresponders","count"],["forwarders","Forwarders","count"],
      ["emailFilters","Email Filters","count"],["ftpAccounts","FTP Accounts","count"],
      ["fileUsage","File Usage (Inodes)","count"],["iops","IOPS","count"],["io","I/O Usage","rate"]];
    el._metricDefs=defs;el.innerHTML='<div class="srv-grid">'+defs.map(function(d,i){
      return '<div class="srv-card" data-metric="'+d[0]+'" >'+
      '<div class="srv-top"><span class="srv-label">'+d[1]+'</span><span class="srv-pct">—</span></div>'+
      '<div class="srv-bar"><div class="srv-fill" style="width:0%"></div></div>'+
      '<div class="srv-detail">—</div></div>';}).join("")+
      '</div><p class="helper" data-ad360-metrics-note style="margin:10px 0 0"></p>';
  }
  function renderMetrics(m){
    document.querySelectorAll("[data-ad360-metrics]").forEach(function(el){
      if(!m){el.innerHTML='<p class="helper" style="margin:14px 0 0">Resource usage unavailable (Admin only)</p>';return;}
      if(!el.querySelector("[data-metric]"))buildMetricCards(el);
      var src=function(x){return x&&x.source?' · '+x.source:'';};
      var count=function(x){return x&&x.used!=null?
        Math.round(x.used*10)/10+(x.limit?" / "+x.limit:" / ∞"):"—";};
      var bytes=function(x){return x&&x.used!=null?
        fmtBytes(x.used)+(x.limit?" / "+fmtBytes(x.limit):" used"):"—";};
      var rate=function(x){return x&&x.used!=null?
        fmtBytes(x.used)+"/s"+(x.limit?" / "+fmtBytes(x.limit)+"/s":""):"—";};
      var percentVal=function(x){return x&&x.used!=null?
        fmtPct(x.used)+(x.limit?" / "+fmtPct(x.limit):""):"—";};
      var vals={};(el._metricDefs||[]).forEach(function(d){
        vals[d[0]]=d[2]==="bytes"?bytes(m[d[0]]):d[2]==="rate"?rate(m[d[0]]):
          d[2]==="percent"?percentVal(m[d[0]]):count(m[d[0]]);});
      Object.keys(vals).forEach(function(k){
        var card=el.querySelector('[data-metric="'+k+'"]');if(!card)return;
        var x=m[k],p=x&&x.percent!=null?Math.max(0,Math.min(100,x.percent)):null,color=metricColor(p);
        var pct=card.querySelector(".srv-pct"),fill=card.querySelector(".srv-fill"),detail=card.querySelector(".srv-detail");
        if(p==null){if(pct.textContent!=="—")pct.textContent="—";card._pctVal=null;}
        else if(card._pctVal==null){card._pctVal=p;pct.textContent=fmtPct(p);}
        else if(Math.abs(card._pctVal-p)>0.05){var from=card._pctVal,to=p,t0=performance.now();
          if(card._pctRaf)cancelAnimationFrame(card._pctRaf);
          var step=function(now){var t=Math.min(1,(now-t0)/450),e=1-Math.pow(1-t,3);
            var v=from+(to-from)*e;card._pctVal=v;
            pct.textContent=fmtPct(v);
            if(t<1)card._pctRaf=requestAnimationFrame(step);};
          card._pctRaf=requestAnimationFrame(step);}
        if(pct.style.color!==color)pct.style.color=color;
        var w=(p||0)+"%";if(fill.style.width!==w)fill.style.width=w;
        var bg="linear-gradient(90deg,"+color+","+color+"cc)";
        if(fill.style.background!==bg)fill.style.background=bg;
        var detailText=vals[k]+src(x||{});
        if(detail.textContent!==detailText)detail.textContent=detailText;
      });
      var hosterEl=document.querySelector("[data-ad360-hoster]");
      if(hosterEl&&m.hoster){var hTxt=m.hoster.name?("Hosted on "+m.hoster.name+" cPanel"+(m.hoster.hostname?" · "+m.hoster.hostname:"")):(m.hoster.hostname?("cPanel host: "+m.hoster.hostname):"");
        if(hosterEl.textContent!==hTxt)hosterEl.textContent=hTxt;}
      var note=el.querySelector("[data-ad360-metrics-note]");
      var noteText=(m.note||m.source||"")+
        (m.uptimeSec!=null?" · App uptime "+Math.floor(m.uptimeSec/3600)+"h "+Math.floor(m.uptimeSec%3600/60)+"m":"");
      if(note&&note.textContent!==noteText)note.textContent=noteText;
    });}
  async function refreshMetrics(){
    if(metricsBusy||!token)return;metricsBusy=true;
    try{renderMetrics(await api("/api/system/metrics",{timeout:6000,statusNeutral:true}));}
    catch(e){if(e.status===403)renderMetrics(null);}
    finally{metricsBusy=false;}}
  var serverInfoBusy=false;
  function onServerInfo(){
    return !document.hidden&&location.hash.indexOf("serverinfo")>=0&&
      !!document.querySelector("[data-ad360-metrics]");}
  async function metricsTick(){ // Server Info ONLY: metrics + health,
    // on entry and every 5s while staying on the page. Leaving the
    // page or hiding the tab stops all of it — zero background load.
    if(serverInfoBusy||!onServerInfo())return;
    serverInfoBusy=true;
    try{
      await refreshMetrics();
      if(onServerInfo())await checkHealth(false); // health last = final truth
    }finally{serverInfoBusy=false;}}
  if(metricsTimer)clearInterval(metricsTimer); /* never duplicate timers */
  metricsTimer=setInterval(metricsTick,5000);
  document.addEventListener("visibilitychange",metricsTick);
  window.addEventListener("hashchange",function(){setTimeout(metricsTick,50);});
  setTimeout(metricsTick,1000); // direct load on #/serverinfo

  var lastFocusRefresh = 0;
  function focusRefresh() {
    if (document.hidden || !token || !online || !bootLoaded) return;
    var h = location.hash || "";
    if (h.indexOf("newinvoice") >= 0 || h.indexOf("purchase") >= 0) return;
    if (Date.now() - lastFocusRefresh < 60000) return;
    if (Date.now() - lastRefreshAt < 60000) return;
    lastFocusRefresh = Date.now();
    refresh(true);
  }
  document.addEventListener("visibilitychange", focusRefresh);
  window.addEventListener("focus", focusRefresh);
  window.addEventListener("hashchange", function () {
    setTimeout(focusRefresh, 50);
  });


  /* ---------- Settings > Backup (AD360.downloadBackup/restoreBackup) --
     Authenticated fetch (Bearer + CSRF, same-origin cookies), one
     token-refresh retry on 401. Download saves the .sql blob under
     the server's safe filename. Restore sends the raw .sql file with
     the RESTORE confirmation (typed in the UI) plus the user's
     password, which the server verifies before overwriting data. */
  var backupBusy = false;
  function backupError(res, fallback) {
    return res.json().catch(function () { return {}; }).then(function (d) {
      var e = new Error((d.error && d.error.message) || fallback);
      e.status = res.status; e.code = d.error && d.error.code; return e; });
  }
  async function backupFetch(path, opts, retried) {
    opts = opts || {};
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, 600000);
    try {
      var res = await fetch(BASE + path, {
        method: opts.method || "GET", credentials: "same-origin",
        headers: Object.assign({}, opts.headers || {},
          { "X-CSRF-Token": csrfFromCookie() || "" },
          token ? { Authorization: "Bearer " + token } : {}),
        body: opts.body, signal: ctrl.signal });
      if (res.status === 401 && token && !retried &&
          await tryRefresh())
        return backupFetch(path, opts, true);
      return res;
    } finally { clearTimeout(t); }
  }
  async function saveMenuLayout(layout, password) {
    if (!token) { if (window.toast) toast("Login required"); return false; }
    try {
      var rr = await api("/api/settings/menu_layout", { method: "PUT",
        body: { value: layout || null, password: password || undefined,
          base_updated_at: (window.AD360_SETTINGS_VERSIONS || {}).menu_layout || null } });
      if (rr && rr.updated_at) (window.AD360_SETTINGS_VERSIONS =
        window.AD360_SETTINGS_VERSIONS || {}).menu_layout = rr.updated_at;
      if (window.applyMenuLayout) applyMenuLayout(layout || null);
      if (typeof MENU_DRAFT !== "undefined") MENU_DRAFT = null;
      if (window.renderShell) renderShell();
      if (window.render) render(false);
      if (window.toast) toast(layout
        ? "Menu layout saved — every user will see this menu"
        : "Menu layout reset to default for every user");
      return true;
    } catch (e) {
      /* Keep the draft (untick/rename/drag) so the user can fix the
         password and press Save Layout again — changes are not lost. */
      if (window.render) render(false);
      if (window.toast) toast("Menu layout was not saved — " +
        ((e && e.message) || "please try again"));
      return false;
    }
  }
  async function downloadBackup() {
    if (backupBusy) { if (window.toast) toast("Please wait — backup is already running"); return false; }
    if (!token) { if (window.toast) toast("Login required"); return false; }
    backupBusy = true;
    try {
      var res = await backupFetch("/api/system/backup/download");
      if (!res.ok) throw await backupError(res, "Backup could not be downloaded");
      var blob = await res.blob();
      if (!blob || !blob.size) throw new Error("Backup file was empty — please try again");
      var disp = res.headers.get("content-disposition") || "";
      var m = disp.match(/filename="?([A-Za-z0-9._-]+)"?/);
      var name = m ? m[1] : "amardokan360-backup-" +
        dhakaToday().replace(/-/g, "") + ".sql";
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      if (window.toast) toast("Backup downloaded: " + name);
      return true;
    } catch (e) {
      if (window.toast) toast(e && e.name === "AbortError"
        ? "Backup took too long — please try again"
        : (e && e.message) || "Backup could not be downloaded");
      return false;
    } finally { backupBusy = false; }
  }
  async function restoreBackup(file) {
    if (backupBusy) { if (window.toast) toast("Please wait — backup or restore is already running"); return false; }
    if (!token) { if (window.toast) toast("Login required"); return false; }
    if (!file) { if (window.toast) toast("Select a backup file first"); return false; }
    if (!/\.sql$/i.test(file.name || "")) {
      if (window.toast) toast("Select a .sql backup file downloaded from AmarDokan360");
      return false; }
    if (file.size > 64 * 1024 * 1024) {
      if (window.toast) toast("Backup file is too large for restore on this server");
      return false; }
    var password = window.prompt
      ? window.prompt("Enter your password to restore the database. " +
          "Current data will be replaced by the backup.") : "";
    if (!password) {
      if (window.toast) toast("Restore cancelled — nothing was changed");
      return false; }
    backupBusy = true;
    try {
      var sql = await file.text();
      if (!sql || !sql.trim()) throw new Error("Backup file is empty — choose a valid .sql backup file");
      var res = await backupFetch("/api/system/backup/restore", {
        method: "POST", body: sql,
        headers: { "Content-Type": "application/sql",
          "x-restore-confirm": "RESTORE",
          "x-restore-password": password } });
      password = "";
      if (!res.ok) throw await backupError(res, "Restore failed — nothing was confirmed");
      var data = await res.json().catch(function () { return {}; });
      if (window.toast) toast(data.message ||
        "Database restored successfully. Please login again.");
      setTimeout(function () { refresh(true, true); }, 600);
      return true;
    } catch (e) {
      password = "";
      if (window.toast) toast(e && e.name === "AbortError"
        ? "Restore took too long — check the data before trying again"
        : (e && e.message) || "Restore failed");
      return false;
    } finally { backupBusy = false; }
  }
  async function backupStatus() {
    try {
      var res = await backupFetch("/api/system/backup/status");
      if (!res.ok) return null;
      return await res.json().catch(function () { return null; });
    } catch (e) { return null; }
  }


  /* Server-side report rows: fetch one page (or full export) plus
     full-filtered aggregates, mapped into the same store shapes the
     report configs already render. Browser never loads all history. */
  var reportRowsCache = {};
  async function reportRows(key, params) {
    params = params || {};
    var qs = [];
    if (params.page) qs.push("page=" + encodeURIComponent(params.page));
    if (params.limit) qs.push("limit=" + encodeURIComponent(params.limit));
    if (params.q) qs.push("q=" + encodeURIComponent(params.q));
    if (params.branch_id) qs.push("branch_id=" + encodeURIComponent(params.branch_id));
    if (params.export) qs.push("export=1");
    if (params.view_all) qs.push("view_all=1");
    if (params.f && Object.keys(params.f).length)
      qs.push("f=" + encodeURIComponent(JSON.stringify(params.f)));
    var url = "/api/report-rows/" + encodeURIComponent(key) +
      (qs.length ? "?" + qs.join("&") : "");
    if (!params.export && reportRowsCache[url]) return reportRowsCache[url];
    var r = await api(url, { timeout: 20000 });
    var d = r.datasets || {}, stores = {};
    if (d.invoices) {
      stores.invoices = d.invoices.filter(function (x) { return x.status === "completed"; })
        .map(function (x) { return mapInvoice(x, "sale"); });
      stores.returns = d.invoices.filter(function (x) { return x.status === "returned"; })
        .map(function (x) { var m = mapInvoice(x, "sale");
          if (!m.returnDate) m.returnDate = m.date; return m; });
      stores.recycle = d.invoices.filter(function (x) { return x.status === "deleted"; })
        .map(function (x) { return mapInvoice(x, "sale"); });
    }
    if (d.purchases) stores.purchases = d.purchases.map(function (x) {
      return mapInvoice(x, "purchase"); });
    if (d.expenses) stores.expenses = d.expenses.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id),
        date: String(x.expense_date || "").slice(0, 10),
        account: x.account_name || "Cash", accountId: sid(x.account_id),
        desc: x.title || x.note || "", amount: num(x.amount),
        category: x.category || "Business Expense",
        subcategory: x.subcategory || "" }; });
    if (d.collections) stores.collections = d.collections.map(function (c) {
      return { id: sid(c.id), shopId: sid(c.branch_id),
        customer: c.customer_name || "", customerId: sid(c.customer_id),
        accountId: sid(c.account_id), mobile: c.customer_mobile || "",
        date: String(c.collection_date || "").slice(0, 10),
        category: c.category || "Due Collection",
        account: c.account_name || "Cash", amount: num(c.amount),
        desc: c.note || "", user: c.created_by_name || "",
        _appliedParts: [{ invoiceId: "", amount: num(c.amount), server: true }] }; });
    if (d.products) stores.products = d.products.map(function (p) {
      var shops = {}, total = 0;
      (p.stock || []).forEach(function (st) {
        shops[sid(st.branch_id)] = { qty: num(st.qty),
          reserved: num(st.reserved_qty), discount: num(st.discount),
          discountUnit: "\u09F3" };
        total += num(st.qty); });
      return { id: sid(p.id), name: p.name, code: p.barcode,
        group: p.group_name || "General", supplier: p.supplier_name || "",
        unit: p.unit || "Pcs", alert: num(p.alert_qty), qty: total,
        purchaseQty: 0, saleQty: 0, damageQty: 0, returnQty: 0,
        buy: num(p.buy_price), sell: num(p.sell_price),
        desc: p.description || "", discountAmount: 0, variant: "",
        shops: shops }; });
    if (d.customers) stores.customers = d.customers.map(function (c) {
      return { id: sid(c.id), shopId: sid(c.branch_id), name: c.name,
        group: c.group_name || "General", type: "Retail",
        email: c.email || "", mobile: c.mobile || "",
        address: c.address || "", opening: num(c.opening_due),
        previousDue: num(c.previous_due != null ? c.previous_due : c.opening_due),
        point: 0 }; });
    if (d.accounts) stores.accounts = d.accounts.map(function (a) {
      return { id: sid(a.id), name: a.name, number: a.number || "",
        shopId: sid(a.branch_id), balance: num(a.balance),
        desc: a.type || "", opening: num(a.opening_balance),
        icon: a.icon || "" }; });
    if (d.employees) {
      stores.staff = d.employees.map(function (e) {
        return { id: sid(e.id), shopId: sid(e.branch_id), name: e.name,
          desig: e.designation || "", dept: e.department || "",
          salary: num(e.salary), mobile: e.phone || "",
          join: String(e.join_date || "").slice(0, 10),
          status: cap(e.status || "active") }; });
      stores.salaries = stores.staff.map(function (e) {
        return { id: e.id, shopId: e.shopId, staff: e.name,
          month: "", year: "", salary: e.salary }; });
    }
    if (d.attendance) stores.attendance = d.attendance.map(function (a) {
      return { id: sid(a.id), shopId: sid(a.branch_id),
        employeeId: sid(a.employee_id), staff: a.employee_name || "",
        date: String(a.att_date || "").slice(0, 10),
        status: cap(String(a.status || "present").replace(/_/g, " ")) }; });
    if (d.salary_payments) stores.staffPayments = d.salary_payments.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id),
        staff: x.employee_name || "", employeeId: sid(x.employee_id),
        date: String(x.payment_date || "").slice(0, 10),
        month: x.month_label || "", year: String(x.payment_date || "").slice(0, 4),
        category: "Salary", account: "", amount: num(x.amount),
        desc: x.note || "Monthly salary", desig: "" }; });
    if (d.deleted_reports) stores.deletedReports = d.deleted_reports.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id),
        type: x.record_type || "", recordId: x.record_id,
        recordNo: x.record_no || "", party: x.party_name || "",
        amount: num(x.amount), due: num(x.due_amount),
        detail: x.detail || "", cause: x.cause || "",
        userName: x.deleted_by_name || "",
        userId: x.deleted_by_username || "",
        ts: Date.parse(x.deleted_at) || Date.now() }; });
    if (d.stock_transfers) stores.stockTransfers = d.stock_transfers.map(function (t) {
      return { id: sid(t.id), no: t.transfer_no || "",
        fromShopId: sid(t.from_branch_id), toShopId: sid(t.to_branch_id),
        fromWarehouseName: "", toWarehouseName: "",
        deliveryMan: t.driver_name || "", deliveryManPhone: "",
        status: t.status || "", createdBy: "",
        date: String(t.transfer_date || t.created_at || "").slice(0, 10),
        items: (d.stock_transfer_items || [])
          .filter(function (i) { return String(i.transfer_id) === String(t.id); })
          .map(function (i) { return { id: sid(i.id),
            productId: sid(i.product_id), name: i.product_name,
            qty: num(i.qty), receivedQty: i.received_qty == null ? null : num(i.received_qty),
            damageQty: num(i.damage_qty),
            buyPrice: num(i.buy_price), sellPrice: num(i.sell_price) }; }) }; });
    if (d.logs) stores.logs = d.logs.map(function (x) {
      var meta = x.meta;
      if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch (e) { meta = null; } }
      meta = meta && typeof meta === "object" ? meta : {};
      return { id: sid(x.id), shopId: sid(x.branch_id),
        branchName: x.branch_name || "",
        ts: Date.parse(x.created_at) || Date.now(),
        userId: x.username || "", userName: x.user_name || "",
        role: meta.role || "", module: meta.module || "",
        action: x.action || "", details: x.details || "",
        record: meta.record || meta.invoice_no || meta.purchase_no || "",
        amount: meta.amount != null ? num(meta.amount) : null,
        before: meta.before != null ? meta.before : null,
        after: meta.after != null ? meta.after : null,
        ip: x.ip || "", device: meta.device || "", meta: meta }; });
    var out = { report: r.report, from: r.from, to: r.to,
      page: r.page, limit: r.limit, total: r.total,
      total_pages: r.total_pages, grouped: !!r.grouped,
      truncated: !!r.truncated, stores: stores,
      totals: r.totals || {}, sums: r.sums || null,
      balanceRows: d.balance_rows || null };
    if (!params.export) {
      var keys = Object.keys(reportRowsCache);
      if (keys.length > 40) delete reportRowsCache[keys[0]];
      reportRowsCache[url] = out;
    }
    return out;
  }

  window.AD360 = { api: api, dhakaToday: dhakaToday, reportRows: reportRows,
    syncFailed: {
      list: function () { return scopedQueue(); },
      count: function () { return queueCount(); },
      retry: function (id) {
        if (!canSyncFailed("edit")) {
          if (window.toast) toast("Permission required: Sync Failed — Edit access is required");
          return Promise.resolve(false); }
        return syncQueue({ onlyId: id, includeFailed: true }); },
      retryAll: function () {
        if (!canSyncFailed("edit")) {
          if (window.toast) toast("Permission required: Sync Failed — Edit access is required");
          return Promise.resolve(false); }
        return syncQueue({ includeFailed: true }); },
      discard: function (id) { return queueDiscard(id); },
      refresh: function () { return queueRefresh().then(function () { badge(); }); }
    },
    downloadBackup: downloadBackup, restoreBackup: restoreBackup,
    saveMenuLayout: saveMenuLayout,
    backupStatus: backupStatus,
    syncLogo: syncLogo, syncFavicon: syncFavicon,
    syncInvoiceTemplate: syncInvoiceTemplate, syncPreferences: syncPreferences,
    syncBarcodeHistory: syncBarcodeHistory, refresh: refresh, refreshStock: refreshStock, retry: retry, safeExit: safeExit,
    closeStockPopup: closeStockPopup,
    checkHealth: checkHealth, refreshMetrics: refreshMetrics, get online() { return online; },
    status: statusInfo,
    get sectionErrors() { return window.AD360_SECTION_ERRORS || {}; },
    statusText: function () { var st = statusInfo();
      return st.apiText + " · " + st.dbText; } };

  /* boot: one health check -> LIVE + bootstrap, else API DOWN badge.
     No poll after this — recovery via Retry / Server Info / real request. */
  badge();
  queueLoad().then(function () { badge(); });
  /* Service worker: app shell cached after first online load, so a
     refresh / browser reopen / PC restart with no internet still
     opens the app (queue + snapshot live in IndexedDB). API calls
     are never cached. */
  try {
    if ("serviceWorker" in navigator &&
        (location.protocol === "https:" || location.hostname === "localhost" ||
         location.hostname === "127.0.0.1"))
      navigator.serviceWorker.register("/sw.js").catch(function () {});
    if (navigator.storage && navigator.storage.persist)
      navigator.storage.persist();
  } catch (e) {}
  async function reconnectSync() {
    var up = await checkHealth(false);
    if (!up) return;
    if (!token) await tryRefresh();
    if (token) { await syncQueue();
      if (await refresh(true, true)) {
        if (window.startSession) startSession();
        if (!location.hash || location.hash === "#/logout")
          location.hash = "#/" + (window.firstPermittedRoute ? firstPermittedRoute() : "home");
        if (window.render) render(false); } }
  }
  window.addEventListener("online", reconnectSync);
  window.addEventListener("focus", function () {
    if (queueCache && queueCount()) reconnectSync(); });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && queueCache && queueCount()) reconnectSync(); });
  /* While anything is pending, retry connection every 20s even if the
     browser never fires "online" (router back, host back, PC wake). */
  setInterval(function () {
    if (document.hidden || !queueCache || !queueCount()) return;
    reconnectSync();
  }, 20000);
  bootLoading("Please wait");
  checkHealth(false).then(async function (up) {
    if (!up) { // cold start / slow host: wake it once more before API DOWN
      await new Promise(function (r) { setTimeout(r, 1500); });
      up = await checkHealth(false);
    }
    if (up && !token) await tryRefresh(); // httpOnly cookie session restore
    if (up && token) {
      try { sessionStorage.removeItem("ad360-logged-out"); } catch (e) {}
      await queueLoad(); await syncQueue();
      if (await refresh(true, true)) {
        if (window.startSession) startSession();
        if (!location.hash || location.hash === "#/logout")
          location.hash = "#/" + (window.firstPermittedRoute ? firstPermittedRoute() : "home");
        if (window.render) render(false);
      } else if (!(await snapshotRestore())) bootError();
    }
    else if (!up && csrfFromCookie() && !bootLoaded) {
      if (!(await snapshotRestore())) bootError();
    }
    else if (!up && await snapshotRestore()) { /* offline POS + queue */ }
    else { forceLogin(); bootHide(); }
  });
})();
