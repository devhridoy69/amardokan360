/* AmarDokan360 API client layer.
   Keeps the approved demo UI/design; login + data + writes go through
   the Node/MariaDB API. If the API is DOWN there is NO demo fallback:
   badge shows API DOWN, login is blocked, and every work action
   (save/edit/delete/POS sale/...) is blocked with an error + safe
   exit — nothing changes in local/demo data. Read-only viewing,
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
    if(!el){el=document.createElement("div");el.id="ad360-boot";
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
      el = document.createElement("div"); el.id = "ad360-mode";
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
    if (online || !known) { el.style.display = "none"; } // LIVE badge: Settings only
    else {
      el.style.display = "flex";
      txt.textContent = status;
      el.style.background = "#b91c1c"; btn.style.display = "";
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
      if (token) refresh(true, true); // server truth overwrites any stale local state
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
      var h = await api("/api/health", { timeout: 4000 });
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
  function forceLogin(expired) { // clean session -> login screen, never blank shell
    try { localStorage.removeItem("amardokan360-demo-v3"); } catch (e) {}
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
      '<p style="margin:0 0 8px">Save, edit, delete and POS sale are unavailable right now, ' +
      'and local/demo data will not change. Viewing, search and print still work.</p>' +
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
      openModal(name + " was not saved",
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

  var refreshing = null;
  function tryRefresh() {
    if (refreshing) return refreshing;
    refreshing = fetch(BASE + "/api/auth/refresh", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json",
        "X-CSRF-Token": csrfFromCookie() || "" },
      body: "{}",
    }).then(async function (res) {
      if (!res.ok) throw new Error("refresh failed");
      var d = await res.json();
      token = d.token; csrf = d.csrf || csrfFromCookie();
      return true;
    }).catch(function () { token = null; return false; })
      .finally(function () { refreshing = null; });
    return refreshing;
  }
  async function api(path, opts) {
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
        if (await tryRefresh())
          return api(path, Object.assign({}, opts, { _retried: true }));
      }
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        var err = new Error((data.error && data.error.message) || "Request failed");
        err.status = res.status;
        err.code = data.error && data.error.code;
        err.details = data.error && data.error.details;
        // Database could not take the data (or backend/proxy down):
        // one exact error everywhere, status flips down once.
        if (err.code === "DATABASE" || err.code === "API_DOWN" ||
            (res.status >= 502 && res.status <= 504)) {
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
      if (!e.status) { // network/abort/timeout = API down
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

  /* ---------- mapping API rows -> demo state shapes ---------- */
  var sid = function (v) { return v == null ? "" : String(v); };
  var num = function (v) { return Number(v) || 0; };
  var cap = function (s) { s = String(s || ""); return s.charAt(0).toUpperCase() + s.slice(1); };
  function mapUser(u) {
    var role = cap(u.role || "staff");
    return { id: u.username, userId: u.username, apiId: u.id, name: u.full_name || u.username,
      contact: u.mobile || "", role: role, roleId: u.role_id ? sid(u.role_id) : null,
      roleName: u.role_name || null, status: cap(u.status || "active"),
      shopId: sid(u.branch_id),
      shopIds: role === "Admin" ? ["all"]
        : ((u.branch_ids && u.branch_ids.length) ? u.branch_ids.map(sid)
          : (u.branch_id ? [sid(u.branch_id)] : [])),
      permissions: (function(){var p=u.permissions;
        if(typeof p==="string"){try{p=JSON.parse(p)}catch(e){p={}}}
        return p||{};})(),
      canCreateUsers: role === "Admin" || !!u.can_create_users,
      createdBy: u.created_by, passwordSet: true };
  }
  function mapInvoice(r, kind) {
    return { id: sid(r.id), shopId: sid(r.branch_id), no: r.invoice_no || r.purchase_no,
      date: String(r.sale_date || r.purchase_date || "").slice(0, 10),
      customer: r.customer_name || r.supplier_name || "Walk-in Customer",
      supplier: r.supplier_name || r.customer_name || "",
      contact: r.customer_mobile || r.supplier_mobile || "", address: r.customer_address || r.supplier_address || "",
      group: r.purchase_group || "General", user: r.created_by_name || "", userId: r.created_by_username || "", createdById: r.created_by != null ? r.created_by : null, createdAt: r.created_at || "",
      items: (r.items || []).map(function (i) {
        return { name: i.product_name, code: i.barcode || "", price: num(i.price),
          rate: num(i.rate), discAmt: num(i.discount), sell: num(i.rate),
          buy: num(i.buy_price), qty: num(i.qty), note: i.note || "",
          desc: i.note || i.description || "", returnedQty: num(i.returned_qty) }; }),
      prevDue: num(r.previous_due), discount: num(r.discount), transport: num(r.transport),
      vat: num(r.vat), lineTotal: num(r.subtotal), totalBill: num(r.total_bill != null ? r.total_bill : r.total_amount),
      payment: num(r.payment), due: num(r.due), totalDue: num(r.due),
      receive: num(r.receive), change: num(r.change_amount),
      account: r.account_name || "Cash", category: r.expense_category || "",
      note: r.customer_note || r.supplier_note || "", dueDate: String(r.due_collection_date || "").slice(0,10), challan: r.challan_no || "",
      payments: num(r.payment) > 0 ? [{ date: String(r.sale_date || r.purchase_date || "").slice(0, 10),
        account: r.account_name || "Cash", amount: num(r.payment) }] : [],
      pointEarned: num(r.points_earned), pointsUsed: num(r.points_used), status: r.status,
      returnedAmount: num(r.returned_amount), returnDate: String(r.return_date || "").slice(0,10),
      returnUser: r.returned_by_name || "", returnedBy: r.returned_by_name || "",
      returnedById: r.returned_by_resolved != null ? r.returned_by_resolved : (r.returned_by != null ? r.returned_by : null),
      returnedByUsername: r.returned_by_username || "" };
  }
  function applyBootstrap(b) {
    // Optional-module failures arrive as safe per-section reasons;
    // the module page shows the exact cause, everything else works.
    window.AD360_SECTION_ERRORS = b.section_errors || {};
    if (b.branches && b.branches.length)
      S.shops = b.branches.map(function (x) { return { id: sid(x.id), name: x.name,
        address: x.address || "", mobile: x.mobile || "", status: cap(x.status || "active") }; });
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
      else S.activeShopId = b.user.role === "admin" && allowedIds.length > 1
        ? "all" : sid(b.current_branch_id || allowedIds[0] || "");
    }
    if (b.products) {
      S.products = b.products.map(function (p) {
        var shops = {}, total = 0;
        (p.stock || []).forEach(function (s) {
          shops[sid(s.branch_id)] = { qty: num(s.qty), discount: num(s.discount), discountUnit: "৳" };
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
      return { id: sid(c.id), name: c.name, group: c.group_name || "General", type: "Retail",
        email: c.email || "", mobile: c.mobile || "", address: c.address || "", idcard: "",
        opening: num(c.opening_due), previousDue: num(c.previous_due != null ? c.previous_due : c.opening_due),
        point: num(c.points) }; });
    if (b.suppliers) S.suppliers = b.suppliers.map(function (s) {
      return { id: sid(s.id), name: s.company_name, company: s.company_name,
        proprietor: s.proprietor_name || "", group: s.group_name || "General",
        type: s.group_name || "General", email: s.email || "", mobile: s.mobile || "",
        address: s.address || "", idcard: "", opening: num(s.opening_due),
        previousDue: num(s.total_due != null ? s.total_due : s.opening_due) }; });
    if (b.accounts) S.accounts = b.accounts.map(function (a) {
      return { id: sid(a.id), name: a.name, number: a.number || "",
        shopId: sid(a.branch_id), balance: num(a.balance),
        desc: a.type || "", opening: num(a.opening_balance) }; });
    window.AD360_INVOICES_LOADED = !!b.invoices;
    window.AD360_POS_TODAY_SALES = b.pos_today_sales
      ? b.pos_today_sales.map(function (r) {
          return { branchId: sid(r.branch_id), total: num(r.total),
            date: new Date().toLocaleDateString("en-CA") }; })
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
        mobile: c.customer_mobile || "",
        date: String(c.collection_date || "").slice(0, 10),
        time: c.created_at ? new Date(String(c.created_at).replace(" ", "T"))
          .toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).toLowerCase() : "",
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
        account: x.account_name || "Cash", desc: x.title || x.note || "",
        amount: num(x.amount), category: x.category || "Business Expense" }; });
    if (b.supplier_payments) S.supplierPayments = b.supplier_payments.map(function (x) {
      return { id: sid(x.id), shopId: sid(x.branch_id), supplier: x.supplier_name || "",
        invoiceId: x.purchase_no || "", category: "Supplier Payment", group: "",
        desc: x.note || "", account: x.account_name || "Cash", amount: num(x.amount),
        date: String(x.payment_date || "").slice(0, 10) }; });
    if (b.transfers) S.transfers = b.transfers.map(function (x) {
      return { id: sid(x.id), date: String(x.transfer_date || "").slice(0, 10),
        from: x.from_account_name || "", to: x.to_account_name || "",
        method: x.method || "Cash", amount: num(x.amount), desc: x.note || "", ref: x.reference || "" }; });
    if (b.drafts) S.drafts = b.drafts.map(function (r) {
      var m = mapInvoice(r, "sale");
      return { id: sid(r.id), no: r.invoice_no || "", kind: "sale", party: m.customer,
        phone: r.customer_mobile || m.contact || "", shopId: m.shopId,
        items: m.items, total: num(r.total_bill), savedBy: r.created_by_name || "",
        createdById: r.created_by, savedAt: String(r.created_at || m.date || "").replace("T", " ").slice(0, 16),
        draft: { kind: "sale", shopId: m.shopId, party: m.customer, account: m.account,
          category: r.account || "sale", items: m.items, discount: m.discount, discUnit: "৳",
          transport: m.transport, transUnit: "৳", vat: m.vat, vatUnit: "৳",
          payment: num(r.payment), receive: num(r.receive), paymentManual: num(r.payment) > 0,
          receiveManual: num(r.receive) > 0, note: m.note || r.customer_note || "",
          dueDate: String(r.due_collection_date || "").slice(0, 10) } }; });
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
      return { id: sid(l.id), shopId: sid(l.branch_id), ts: Date.parse(l.created_at) || Date.now(),
        userId: l.username || "", userName: l.user_name || "", module: "settings",
        action: l.action || "", details: l.details || "" }; });
    if (b.deleted_reports) S.deletedReports = b.deleted_reports.map(function (d) {
      return { id: sid(d.id), shopId: sid(d.branch_id), type: d.record_type || "",
        recordId: d.record_id, recordNo: d.record_no || "", party: d.party_name || "",
        amount: num(d.amount), due: num(d.due_amount), detail: d.detail || "",
        cause: d.cause || "", userName: d.deleted_by_name || "",
        userId: d.deleted_by_username || "",
        ts: Date.parse(d.deleted_at) || Date.now() }; });
    if (b.roles && b.roles.length) S.roles = b.roles.map(function (r) {
      var perms = r.permissions;
      if (typeof perms === "string") { try { perms = JSON.parse(perms); } catch (e) { perms = null; } }
      return { id: sid(r.id), slug: r.slug, name: r.name,
        baseRole: cap(r.base_role || "staff"), isSystem: !!r.is_system,
        permissions: perms || null, userCount: num(r.user_count) }; });
    if (b.transfer_branches) S.transferBranches = b.transfer_branches.map(function (x) {
      return { id: sid(x.id), name: x.name, address: x.address || "",
        mobile: x.mobile || "", status: cap(x.status || "active") }; });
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
    if (b.stock_transfers) S.stockTransfers = b.stock_transfers.map(function (t) {
      return { id: sid(t.id), no: t.transfer_no || "", fromShopId: sid(t.from_branch_id),
        toShopId: sid(t.to_branch_id), warehouseId: sid(t.warehouse_id),
        fromWarehouseId: sid(t.from_warehouse_id),
        fromWarehouseName: t.from_warehouse_name || "",
        toWarehouseId: sid(t.to_warehouse_id),
        toWarehouseName: t.to_warehouse_name || "",
        status: t.status, note: t.note || "",
        referenceNo: t.reference_no || "", driver: t.driver_name || "",
        vehicle: t.vehicle_no || "", transportCost: num(t.transport_cost),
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
          damageQty: num(i.damage_qty),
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
        status: x.status, date: String(x.created_at || "").slice(0, 10),
        createdBy: x.created_by_name || "", createdByUsername: x.created_by_username || x.created_by_name || "",
        account: x.account_name || "Cash",
        items: (x.items || []).map(function (i) { return {
          productId: sid(i.product_id), name: i.product_name,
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
        date: String(d.damage_date || "").slice(0, 10), qty: num(d.qty),
        user: d.created_by_name || "", desc: d.note || "" }; });
    if (b.loyalty_history) S.pointHistory = b.loyalty_history.map(function (h) {
      return { id: sid(h.id), shopId: sid(h.branch_id),
        date: String(h.created_at || "").slice(0, 10),
        customer: h.customer_name || "", points: num(h.points),
        type: h.type || "", source: h.source || "" }; });
    if (b.barcode_history && b.barcode_history.length && !(S.barcodeHistory || []).length)
      S.barcodeHistory = b.barcode_history.map(function (h) {
        return { id: "bh" + h.id, at: String(h.created_at || "").replace("T", " ").slice(0, 16),
          name: h.product_name || "", code: h.code || "", qty: num(h.qty),
          size: h.size || "38x25", sizeLabel: h.size || "", type: h.type || "Barcode",
          by: h.printed_by || "", labels: [] }; });
    var st = b.settings || {};
    if (st.default_account) S.defaultAccount = st.default_account;
    if (st.default_customer) S.defaultCustomer = st.default_customer;
    if (b.preferences) applyPreferences(b.preferences);
    if (st.business && typeof st.business === "object") Object.assign(S.business, st.business);
    if (st.logo) S.business.logo = st.logo;
    if (b.loyalty) S.business.loyalty = { enabled: !!b.loyalty.enabled,
      money: num(b.loyalty.money_amount) || 100, points: num(b.loyalty.points) || 1,
      expiryDays: num(b.loyalty.validity_days), expiryDate: b.loyalty.expiry_date || "" };
    window.AD360_DASHBOARD = b.dashboard || null;
    window.AD360_BALANCE = b.balance_rows ? b.balance_rows.map(function (r) {
      return { date: r.date, branchId: sid(r.branch_id),
        accountId: sid(r.account_id), type: r.type, amount: num(r.amount) };
    }) : null;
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
        var b = await api("/api/bootstrap?today=" +
          new Date().toLocaleDateString("en-CA"), { timeout: 15000 });
        // Server answered: a screen-apply/render error is NOT API DOWN.
        try { applyBootstrap(b); if (window.render) render(false); }
        catch (renderErr) {
          if (window.console) console.error("bootstrap apply/render", renderErr);
          if (window.toast) toast("Data loaded, but the screen could not update. Please refresh the page.");
        }
        setOnline(true); bootLoaded = true; bootHide();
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
        paperSize: S.business && S.business.paperSize } }).catch(function () {});
    }, 600);
  }
  function syncLogo() {
    if (!online || !token) return;
    sync("Logo", async function () {
      await api("/api/settings/logo", { method: "PUT",
        body: { value: S.business.logo || "" } }); });
  }
  function syncBarcodeHistory(groups) {
    if (!online || !token || !groups || !groups.length) return;
    api("/api/barcode-history", { method: "POST", body: { items: groups.map(function (g) {
      var prod = byName(S.products, g.name) || barcodeCache[g.code];
      return { product_id: prod && /^\d+$/.test(prod.id) ? Number(prod.id) : null,
        product_name: g.name, code: g.code, qty: g.qty, size: g.size, type: g.type }; }) } })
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
  var byName = function (list, name) {
    return (list || []).filter(function (x) { return x.name === name; })[0]; };
  var apiIdOf = function (list, name) { var r = byName(list, name); return r && /^\d+$/.test(r.id) ? Number(r.id) : null; };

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
      try { sessionStorage.removeItem("ad360-session-expired"); } catch (e2) {}
      setOnline(true);
      await refresh(true, true);
      if (window.startSession) startSession();
      if (window.toast) toast("Welcome back, " + (r.user.full_name || r.user.username));
      location.hash = "#/" + (window.firstPermittedRoute ? firstPermittedRoute() : "home");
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
      apiDownError(); // no demo login — safe exit / retry only
      return false;
    } finally {
      loginBusy = false;
      if (App.loginBusy) App.loginBusy(false);
    }
  };
  window.addEventListener("hashchange", function () {
    if (location.hash === "#/logout" && token) {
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
  App.saveInvoice = function (kind, mode) {
    if (saleConfirming && kind !== "purchase" && mode !== "draft") {
      if (window.toast) toast("Please wait");
      return false;
    }
    if (window.syncDraft) try { syncDraft(); } catch (e) {}
    var d = window.DRAFT ? JSON.parse(JSON.stringify(DRAFT)) : null;
    var snapS = JSON.stringify(S); // rollback if API rejects/drops mid-save
    var confirmSale = kind !== "purchase" && mode !== "draft" && online && token &&
      d && !d.editId && (d.items || []).length;
    var capturedPrint = null, origPrintHtml = window.printHtml;
    var capturedToasts = [], origToast = window.toast;
    if (confirmSale && typeof origPrintHtml === "function") {
      window.printHtml = function (html, auto) {
        capturedPrint = { html: html, auto: auto }; };
    }
    if (confirmSale && typeof origToast === "function") {
      window.toast = function (msg) { capturedToasts.push(msg); };
    }
    var before = (kind === "purchase" ? S.purchases : S.invoices).length;
    var out;
    try { out = origSaveInvoice(kind, mode); }
    finally {
      if (confirmSale) { window.printHtml = origPrintHtml; window.toast = origToast; }
    }
    var after = (kind === "purchase" ? S.purchases : S.invoices).length;
    if (confirmSale && after === before && typeof origToast === "function")
      capturedToasts.forEach(function (m) { origToast(m); }); // validation toast
    if (!online || !token || !d || after === before && mode !== "draft") return out;
    if (d.editId && /^\d+$/.test(String(d.editId))) {
      if (kind === "purchase") {
        // Row Buy/Sell must reach product master on the server too.
        var priceItems = d.items.map(function (i) {
          var p = byName(S.products, i.name) || barcodeCache[i.code];
          return { product_id: p && /^\d+$/.test(p.id) ? Number(p.id) : null,
            buy_price: num(i.price), sell_price: num(i.sell),
            discount: num(i.discAmt) };
        }).filter(function (i) { return i.product_id; });
        if (priceItems.length) sync("Purchase price", async function () {
          await api("/api/purchases/" + d.editId + "/prices",
            { method: "PUT", body: { items: priceItems } });
        });
      } else if (window.toast)
        toast("Note: invoice edit is local-only (no API update endpoint yet)");
      return out;
    }
    var rec = (kind === "purchase" ? S.purchases : S.invoices)[0] || {};
    var items = d.items.map(function (i) {
      var p = byName(S.products, i.name) || barcodeCache[i.code];
      return { product_id: p && /^\d+$/.test(p.id) ? Number(p.id) : null,
        qty: num(i.qty), discount: num(i.discAmt), note: i.note || i.desc || undefined,
        buy_price: kind === "purchase" ? num(i.price) : num(i.buy),
        sell_price: num(i.sell) };
    }).filter(function (i) { return i.product_id; });
    if (!items.length) return out;
    function rollbackSale() {
      var back = JSON.parse(snapS);
      Object.keys(S).forEach(function (k) { delete S[k]; });
      Object.assign(S, back);
      if (window.DRAFT) {
        Object.keys(window.DRAFT).forEach(function (k) { delete window.DRAFT[k]; });
        Object.assign(window.DRAFT, JSON.parse(JSON.stringify(d)));
      }
      if (window.render) render(false);
    }
    if (confirmSale) {
      saleConfirming = true; syncing++; badge();
      (async function () {
        try {
          await api("/api/sales", { method: "POST", body: {
            branch_id: Number(d.shopId), customer_id: apiIdOf(S.customers, d.party),
            account_id: apiIdOf(S.accounts, d.account),
            status: "completed",
            discount_value: num(d.discount), discount_unit: d.discUnit === "%" ? "%" : "tk",
            transport_value: num(d.transport), transport_unit: d.transUnit === "%" ? "%" : "tk",
            vat: d.vatUnit === "%" ? undefined : num(d.vat),
            vat_percent: d.vatUnit === "%" ? num(d.vat) : undefined,
            payment: num(d.payment), receive: num(d.receive), items: items,
            draft_id: /^\d+$/.test(String(d.draftId || "")) ? Number(d.draftId) : undefined,
            customer_note: d.note || undefined,
            due_collection_date: d.dueDate || undefined } });
          refreshSoon();
          if (typeof origToast === "function")
            capturedToasts.forEach(function (m) { origToast(m); });
          if (capturedPrint && typeof origPrintHtml === "function")
            origPrintHtml(capturedPrint.html, capturedPrint.auto);
        } catch (e) {
          rollbackSale(); // no partial invoice, no print
          var stockInfo = isOffline(e) ? null : parseStockError(e);
          if (isOffline(e)) { setOnline(false); apiDownError(); }
          else if (stockInfo) {
            var removed = false;
            if (stockInfo.available <= 0 && window.DRAFT && DRAFT.items) {
              var beforeItems = DRAFT.items.length;
              DRAFT.items = DRAFT.items.filter(function (i) {
                var p = byName(S.products, i.name) || barcodeCache[i.code];
                var pid = p && /^\d+$/.test(p.id) ? Number(p.id) : null;
                return !(stockInfo.productId != null
                  ? pid === Number(stockInfo.productId)
                  : i.name === stockInfo.name);
              });
              removed = DRAFT.items.length < beforeItems;
              if (removed && window.render) render(false);
            }
            showStockPopup(stockInfo, removed);
          }
          else saveErrorPopup("Sale", e);
          refreshSoon(); // pull true stock so the screen matches server
        } finally { saleConfirming = false; syncing--; badge(); }
      })();
      return out;
    }
    sync(kind === "purchase" ? "Purchase" : "Sale", async function () {
      if (kind === "purchase") {
        await api("/api/purchases", { method: "POST", body: {
          branch_id: Number(d.shopId), supplier_id: apiIdOf(S.suppliers, d.party),
          supplier_name: d.party,
          account_id: apiIdOf(S.accounts, d.account), challan_no: d.challan || undefined,
          purchase_date: d.date || rec.date, supplier_note: d.note || undefined,
          due_collection_date: d.dueDate || undefined, expense_category: d.category || undefined, purchase_group: d.group || undefined,
          payment: num(rec.payment), discount: num(rec.discount), transport: num(rec.transport),
          vat: num(rec.vat), items: items } });
      } else {
        var draftNumId = /^\d+$/.test(String(d.draftId || "")) ? Number(d.draftId) : null;
        await api(mode === "draft" && draftNumId ? "/api/drafts/" + draftNumId : "/api/sales",
          { method: mode === "draft" && draftNumId ? "PUT" : "POST", body: {
          branch_id: Number(d.shopId), customer_id: apiIdOf(S.customers, d.party),
          account_id: apiIdOf(S.accounts, d.account),
          status: mode === "draft" ? "draft" : "completed",
          draft_id: mode !== "draft" && draftNumId ? draftNumId : undefined,
          customer_note: d.note || undefined,
          due_collection_date: d.dueDate || undefined,
          discount_value: num(d.discount), discount_unit: d.discUnit === "%" ? "%" : "tk",
          transport_value: num(d.transport), transport_unit: d.transUnit === "%" ? "%" : "tk",
          vat: d.vatUnit === "%" ? undefined : num(d.vat),
          vat_percent: d.vatUnit === "%" ? num(d.vat) : undefined,
          payment: num(d.payment), receive: num(d.receive), items: items } });
      }
    }).then(function (ok) {
      if (!ok && !online) rollbackSale();
    });
    return out;
  };

  /* ---------- generic diff-sync for CRUD/admin collections ---------- */
  var PAYLOADS = {
    shops: function (r) { return { name: r.name, address: r.address, mobile: r.mobile,
      status: String(r.status || "Active").toLowerCase() }; },
    users: function (r) { return { username: r.userId, full_name: r.name, mobile: r.contact,
      role: String(r.role || "Staff").toLowerCase() === "custom" ? "staff" : String(r.role).toLowerCase(),
      role_id: /^\d+$/.test(String(r.roleId || "")) ? Number(r.roleId) : null,
      status: String(r.status || "Active").toLowerCase(),
      branch_ids: (function () {
        var ids = (r.shopIds || []).indexOf("all") >= 0
          ? (S.shops || []).map(function (sh) { return sh.id; })
          : (r.shopIds || []);
        var seen = {}, out = [];
        ids.forEach(function (x) {
          if (/^\d+$/.test(x) && !seen[x]) { seen[x] = 1; out.push(Number(x)); } });
        return out; })(),
      permissions: r.permissions || {}, can_create_users: !!r.canCreateUsers }; },
    products: function (r) { return { name: r.name, barcode: r.code, group_name: r.group,
      unit: r.unit, description: r.desc, buy_price: num(r.buy), sell_price: num(r.sell),
      alert_qty: num(r.alert),
      stocks: Object.keys(r.shops || {}).filter(function (k) { return /^\d+$/.test(k); })
        .map(function (k) { return { branch_id: Number(k), qty: num(r.shops[k].qty),
          discount: num(r.shops[k].discount) }; }) }; },
    customers: function (r) { return { name: r.name, group_name: r.group, email: r.email || null,
      mobile: r.mobile || null, address: r.address, opening_due: num(r.opening) }; },
    suppliers: function (r) { return { company_name: r.company || r.name,
      proprietor_name: r.proprietor, group_name: r.group, email: r.email || null,
      mobile: r.mobile || null, address: r.address, opening_due: num(r.opening) }; },
    accounts: function (r) { return { name: r.name, opening_balance: num(r.opening) }; },
    collections: function (r) { return { customer_id: apiIdOf(S.customers, r.customer),
      branch_id: /^\d+$/.test(r.shopId) ? Number(r.shopId) : undefined,
      account_id: apiIdOf(S.accounts, r.account), amount: num(r.amount),
      category: r.category, note: r.desc, date: r.date }; },
    expenses: function (r) { return { branch_id: /^\d+$/.test(r.shopId) ? Number(r.shopId) : undefined,
      account_id: apiIdOf(S.accounts, r.account), title: r.desc || r.category,
      category: r.category, amount: num(r.amount), date: r.date }; },
    supplierPayments: function (r) { return { supplier_id: apiIdOf(S.suppliers, r.supplier),
      branch_id: /^\d+$/.test(r.shopId) ? Number(r.shopId) : undefined,
      account_id: apiIdOf(S.accounts, r.account), amount: num(r.amount),
      note: r.desc, date: r.date }; },
    transfers: function (r) { return { from_account_id: apiIdOf(S.accounts, r.from),
      to_account_id: apiIdOf(S.accounts, r.to), amount: num(r.amount),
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
  var NO_PUT = { collections: 1, expenses: 1, supplierPayments: 1, transfers: 1 };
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
    collections: "collection", expenses: "expense",
    supplierPayments: "supplierpayment", transfers: "transfer",
    prodGroups: "productgroup", units: "productunit", groups: "newgroup",
    supplierGroups: "supplier", incomeCats: "incomehead",
    expenseCats: "expensehead", expenseSubCats: "expensesubhead",
    damages: "productdamage" };
  function permAllowed(k, action) {
    if (typeof window.can !== "function") return true;
    if (k === "users")
      return (typeof window.canManageUsers === "function" && canManageUsers()) ||
        can("users", action);
    if (k === "collections" && action === "create")
      return can("collection", "create") || can("customerdue", "create") ||
        can("customerlist", "create");
    if (k === "products" && action === "edit")
      return can("newproduct", "edit") || can("purchase", "create") ||
        can("purchase", "edit");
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
        if (!before[k][idKey]) { if (fromServer) return; // server row, not a create
          diffOnce(k + ":add:" + idKey, function () {
            var userCopy = k === "users" ? JSON.parse(JSON.stringify(r)) : null;
            return sync(k === "collections" ? "Customer Due payment" : k, async function () {
              var body = PAYLOADS[k](r);
              if (k === "collections" && (!body.customer_id || !body.account_id))
                throw new Error("Customer/account not found on server — refresh and try again");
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
                var prod = byName(S.products, r.product);
                if (!prod || !/^\d+$/.test(prod.id))
                  throw new Error("Product not found on server");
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
        } else if (before[k][idKey] !== JSON.stringify(r) && isApi &&
            !NO_PUT[k] && !NO_PUT_SIMPLE[k]) {
          diffOnce(k + ":put:" + idKey + ":" + JSON.stringify(r), function () {
            return sync(k, async function () {
              await api(ENDPOINTS[k] + "/" + (k === "users" ? r.apiId : idKey),
                { method: "PUT", body: PAYLOADS[k](r) }); }); });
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
  ["submitCrud", "submitModal", "submitSupplierPayment", "saveBranch", "toggleBranch",
   "saveUser", "applyUser", "toggleUser", "delUser", "delRow", "simpleAdd", "simpleEdit", "doConfirm",
   "simpleDel", "deleteCustomerGroup", "saveQuickProduct", "doCustPay"].forEach(function (m) {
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
                branch_id: Number(bid), qty: num(n.qty) } }); });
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
  function wrapInvoiceAction(m, fn, opts) {
    if (typeof App[m] !== "function") return;
    var orig = App[m];
    App[m] = function () {
      var args = arguments, fired = false, confirmSeen = false;
      var pre = opts && opts.before ? opts.before(args) : null;
      function fire() {
        if (fired) return; // double Confirm click = one API call
        fired = true;
        if (online && token) fn(args);
      }
      var origConfirm = window.confirmModal;
      if (typeof origConfirm === "function") {
        window.confirmModal = function (msg, cb, label) {
          confirmSeen = true;
          window.confirmModal = origConfirm;
          origConfirm(msg, function () {
            var r = cb ? cb() : undefined;
            fire();
            return r;
          }, label);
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
  wrapInvoiceAction("invReturn", function (a) {
    if (/^\d+$/.test(String(a[0]))) sync("Return", async function () {
      await api("/api/invoices/" + a[0] + "/return", { method: "POST", body: {} }); }); });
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
            returned_items: (inv.items || []).map(function (it, idx) {
              var prod = byName(S.products, it.name);
              return { product_id: prod && /^\d+$/.test(prod.id) ? Number(prod.id) : null,
                qty: num(EXC.ret[idx]) };
            }).filter(function (x) { return x.product_id && x.qty > 0; }),
            new_items: (EXC.newItems || []).map(function (it) {
              var prod = byName(S.products, it.name);
              return { product_id: prod && /^\d+$/.test(prod.id) ? Number(prod.id) : null,
                qty: num(it.qty), discount: num(it.discAmt) };
            }).filter(function (x) { return x.product_id && x.qty > 0; }) };
        }
      } catch (e) {}
      var out = origExcSave.apply(this, arguments);
      if (cap && cap.returned_items.length && !window.EXC && online && token)
        sync("Exchange", async function () {
          await api("/api/invoices/" + cap.id + "/exchange", { method: "POST",
            body: { returned_items: cap.returned_items, new_items: cap.new_items,
              settle: cap.settle } }); })
          .then(function (ok) { if (App.excPrintReady) App.excPrintReady(!!ok); });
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
            var prod = byName(S.products, it.name);
            if (prod && /^\d+$/.test(prod.id))
              items.push({ product_id: Number(prod.id), qty: qty });
          });
          if (items.length) cap = { id: id, items: items,
            before: num(pur.returnedAmount) };
        }
      } catch (e) {}
      var out = origPurRetSave.apply(this, arguments);
      if (cap && online && token) {
        var after = S.purchases.filter(function (r) { return r.id === cap.id; })[0];
        if (after && num(after.returnedAmount) > cap.before)
          sync("Purchase Return", async function () {
            await api("/api/purchases/" + cap.id + "/return", { method: "POST",
              body: { items: cap.items } }); });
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
    else if (a[0] === "recycle") sync("Delete", async function () {
      await api("/api/invoices/" + a[1] + "/permanent",
        { method: "DELETE", body: causeBody }); }); });
  wrapInvoiceAction("delStaffPayment", function (a) {
    if (/^\d+$/.test(String(a[0]))) sync("Delete", async function () {
      await api("/api/salary-payments/" + a[0], { method: "DELETE" }); }); });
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
      var out = origDoPay.apply(this, arguments);
      if (online && token && amt > 0 && inv) sync("Payment", async function () {
        if (store === "invoices") await api("/api/collections", { method: "POST", body: {
          customer_id: apiIdOf(S.customers, inv.customer), branch_id: Number(inv.shopId),
          account_id: apiIdOf(S.accounts, payAcc || inv.account), amount: amt, date: payDate || undefined } });
        else await api("/api/supplier-payments", { method: "POST", body: {
          supplier_id: apiIdOf(S.suppliers, inv.supplier), branch_id: Number(inv.shopId),
          account_id: apiIdOf(S.accounts, payAcc || inv.account), amount: amt, date: payDate || undefined } }); });
      return out;
    };
  }
  /* settings / loyalty / logo */
  [["saveBusiness", "business"], ["saveLoyalty", null]].forEach(function (pair) {
    if (typeof App[pair[0]] !== "function") return;
    var orig = App[pair[0]];
    App[pair[0]] = function () {
      var out = orig.apply(this, arguments);
      if (online && token) sync("Settings", async function () {
        if (pair[1]) await api("/api/settings/business", { method: "PUT", body: { value: S.business } });
        else await api("/api/settings/loyalty", { method: "PUT", body: {
          enabled: S.business.loyalty.enabled, money_amount: S.business.loyalty.money,
          points: S.business.loyalty.points, validity_days: S.business.loyalty.expiryDays,
          expiry_date: S.business.loyalty.expiryDate || null } }); });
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
     original demo action never runs and local/demo data never changes.
     Read-only stays open: navigation, search, filters, view, print,
     export, theme, branch switch (view context). */
  var MUTATIONS = [
    // POS / purchase cart + save
    "saveInvoice", "scanAdd", "scanProductCode", "posPick", "posSellProduct",
    "addItem", "itemQty", "itemField", "removeItem", "paymentInput",
    "receiveInput", "paymentAuto", "partyChange", "draftBranchChange",
    "startScanner", "quickProductModal", "saveQuickProduct", "setPaperSize",
    // invoice actions
    "doPay", "payModal", "invEdit", "invExchange", "excSave", "invReturn", "purReturn", "purReturnSave",
    "invDelete", "invRestore", "draftOpen", "draftDelete",
    // CRUD / modal submits + add/edit openers
    "submitCrud", "submitModal", "submitSupplierPayment", "editRow", "delRow",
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
    "roleModal", "saveRole", "delRole",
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
    return (n>=100?Math.round(n):Math.round(n*10)/10)+" "+u[i];}
  function metricColor(p){return p==null?"#999":p>=90?"#b91c1c":p>=70?"#d97706":"#15803d";}
  function buildMetricCards(el){
    var defs=[["processes","Number of Processes"],["entryProcesses","Entry Processes"],
      ["physicalMemory","Physical Memory Usage"],["disk","Disk Usage"],["bandwidth","Bandwidth"],
      ["iops","IOPS"],["io","I/O Usage"]];
    el.innerHTML='<div class="srv-grid">'+defs.map(function(d,i){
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
        Math.round(x.used*10)/10+(x.limit?" / "+x.limit:""):"—";};
      var bytes=function(x){return x&&x.used!=null?
        fmtBytes(x.used)+(x.limit?" / "+fmtBytes(x.limit):" used"):"—";};
      var rate=function(x){return x&&x.used!=null?
        fmtBytes(x.used)+"/s"+(x.limit?" / "+fmtBytes(x.limit)+"/s":""):"—";};
      var vals={processes:count(m.processes),entryProcesses:count(m.entryProcesses),
        physicalMemory:bytes(m.physicalMemory),disk:bytes(m.disk),bandwidth:bytes(m.bandwidth),
        iops:count(m.iops),io:rate(m.io)};
      Object.keys(vals).forEach(function(k){
        var card=el.querySelector('[data-metric="'+k+'"]');if(!card)return;
        var x=m[k],p=x&&x.percent!=null?Math.max(0,Math.min(100,x.percent)):null,color=metricColor(p);
        var pct=card.querySelector(".srv-pct"),fill=card.querySelector(".srv-fill"),detail=card.querySelector(".srv-detail");
        if(p==null){if(pct.textContent!=="—")pct.textContent="—";card._pctVal=null;}
        else if(card._pctVal==null){card._pctVal=p;pct.textContent=(Math.round(p*10)/10)+"%";}
        else if(Math.abs(card._pctVal-p)>0.05){var from=card._pctVal,to=p,t0=performance.now();
          if(card._pctRaf)cancelAnimationFrame(card._pctRaf);
          var step=function(now){var t=Math.min(1,(now-t0)/450),e=1-Math.pow(1-t,3);
            var v=from+(to-from)*e;card._pctVal=v;
            pct.textContent=(Math.round(v*10)/10)+"%";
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
    // on entry and every 10s while staying on the page. Leaving the
    // page or hiding the tab stops all of it — zero background load.
    if(serverInfoBusy||!onServerInfo())return;
    serverInfoBusy=true;
    try{
      await refreshMetrics();
      if(onServerInfo())await checkHealth(false); // health last = final truth
    }finally{serverInfoBusy=false;}}
  metricsTimer=setInterval(metricsTick,10000);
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

  window.AD360 = { api: api, syncLogo: syncLogo, syncPreferences: syncPreferences,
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
  var loggedOutFlag = false;
  try { loggedOutFlag = sessionStorage.getItem("ad360-logged-out") === "1"; } catch (e) {}
  if (!loggedOutFlag) bootLoading("Please wait");
  else forceLogin();
  checkHealth(false).then(async function (up) {
    if (loggedOutFlag) { bootHide(); return; }
    if (up && !token) await tryRefresh(); // httpOnly cookie session restore
    if (up && token) refresh(true, true);
    else if (!up && csrfFromCookie() && !bootLoaded) bootError();
    else { forceLogin(); bootHide(); }
  });
})();
