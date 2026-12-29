"use strict";
/* Browser-render regression: the audit batch shipped a ReferenceError in
   seed() (undefined `d`) that left zenova a blank shell — every static
   test passed because none executed the page. This test executes the
   real index.html + api-client.js in jsdom with a mocked API:
   fresh visit -> login screen; logged-in -> dashboard, every route,
   POS search, sidebar links, due-collection receipt HTML.
   Skips when jsdom is not installed (cPanel has no dev deps). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

let JSDOM = null;
try { ({ JSDOM } = require("jsdom")); } catch (e) { /* optional */ }

const ROOT = path.join(__dirname, "..", "..");
// Post-migration Admin: explicit all ticks except Server Info.
const ADMIN_PERMS = (() => { const p = require("../src/permissions").preset("all");
  delete p.serverinfo; return p; })();
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
const PAST = (() => { const d = new Date(TODAY + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
const BOOTSTRAP = {
  user: { id: 1, username: "admin", full_name: "Admin", role: "admin",
    status: "active", branch_id: 1, branches: [{ id: 1, name: "Main Branch" }],
    permissions: ADMIN_PERMS, can_create_users: true },
  current_branch_id: 1,
  branches: [{ id: 1, name: "Main Branch", code: "BR01", status: "active" },
    { id: 2, name: "Second Branch", code: "BR02", status: "active" }],
  users: [{ id: 1, username: "admin", full_name: "Admin", role: "admin",
    status: "active", branch_id: 1, permissions: ADMIN_PERMS, can_create_users: true }],
  products: [{ id: 1, name: "Test Rice", barcode: "1001", group_name: "Snacks",
    unit: "Pcs", buy_price: 50, sell_price: 80,
    stock: [{ branch_id: 1, qty: 20, reserved_qty: 0, discount: 0 }] },
    { id: 2, name: "Zero Stock Item", barcode: "1002", group_name: "Snacks",
      unit: "Pcs", buy_price: 10, sell_price: 15, alert_qty: 5,
      stock: [{ branch_id: 1, qty: 0, reserved_qty: 0, discount: 0 }] },
    { id: 3, name: "Low Stock Item", barcode: "1003", group_name: "Snacks",
      unit: "Pcs", buy_price: 10, sell_price: 15, alert_qty: 5,
      stock: [{ branch_id: 1, qty: 3, reserved_qty: 0, discount: 0 }] }],
  customers: [{ id: 1, name: "Walk-in Customer", branch_id: null, opening_due: 0, points: 0 },
    { id: 2, name: "Ashrafuzzaman", branch_id: 1, mobile: "01712345678",
      address: "Main Road", opening_due: 500, previous_due: 500, points: 0 }],
  suppliers: [{ id: 1, company_name: "Test Supplier", branch_id: 1,
    opening_due: 0, total_due: 0 }],
  accounts: [{ id: 1, name: "Cash", branch_id: 1, balance: 1000, type: "Cash" }],
  invoices: [{ id: 9, branch_id: 1, invoice_no: "INV-1046", sale_date: PAST,
    customer_name: "Walking Customer", status: "completed", subtotal: 70,
    total_bill: 70, payment: 70, due: 0, total_due: 0,
    items: [{ product_id: 1, product_name: "Ace", price: 70, rate: 70, qty: 1 }] },
    { id: 11, branch_id: 1, invoice_no: "INV-1048", sale_date: TODAY,
      customer_name: "Walk-in Customer", status: "completed", subtotal: 30,
      total_bill: 30, payment: 30, due: 0, total_due: 0,
      items: [{ product_id: 1, product_name: "Ace", price: 30, rate: 30, qty: 1 }] },
    { id: 10, branch_id: 1, invoice_no: "INV-1047", sale_date: TODAY,
      customer_name: "Walk-in Customer", status: "deleted", subtotal: 30,
      total_bill: 30, payment: 30, due: 0, total_due: 0, items: [] }],
  purchases: [{ id: 1, branch_id: 1, purchase_no: "PUR-1001",
    purchase_date: TODAY, return_date: TODAY, supplier_id: 1,
    supplier_name: "Test Supplier", status: "completed", subtotal: 250,
    total_amount: 250, payment: 250, due: 0,
    items: [{ product_id: 1, product_name: "Test Rice", barcode: "1001",
      buy_price: 50, sell_price: 80, qty: 5, returned_qty: 1 }] }],
  damages: [{ id: 1, branch_id: 1, product_id: 1,
    product_name: "Test Rice", damage_date: TODAY, qty: 1, loss_amount: 50 }],
  collections: [], expenses: [],
  supplier_payments: [], transfers: [], drafts: [], dashboard: {},
  roles: [
    { id: 1, slug: "superadmin", name: "Super Admin", base_role: "superadmin", is_system: 1, permissions: null, user_count: 1 },
    { id: 2, slug: "admin", name: "Admin", base_role: "admin", is_system: 1, permissions: null, user_count: 0 },
    { id: 3, slug: "manager", name: "Manager", base_role: "manager", is_system: 1, permissions: null, user_count: 0 },
    { id: 4, slug: "staff", name: "Staff", base_role: "staff", is_system: 1, permissions: null, user_count: 0 },
    { id: 5, slug: "custom", name: "Custom", base_role: "staff", is_system: 1, permissions: null, user_count: 0 },
    { id: 6, slug: "role-cashier", name: "Cashier", base_role: "staff", is_system: 0,
      permissions: { home: ["view"], newinvoice: ["view", "create"] }, user_count: 0 }],
  deleted_reports: [{ id: 1, branch_id: 1, record_type: "invoice", record_id: 10,
    record_no: "INV-1047", party_name: "Walk-in Customer", amount: 30,
    due_amount: 0, cause: "Wrong entry", detail: "Deleted invoice",
    deleted_by_name: "Admin", deleted_by_username: "admin",
    deleted_at: new Date().toISOString() }],
  totals: { sales: [{ date: TODAY, branch_id: 1, line_total: 30, total_bill: 30, payment: 30, due: 0, profit: 0, qty: 1, count: 1 },
      { date: PAST, branch_id: 1, line_total: 70, total_bill: 70, payment: 70, due: 0, profit: 0, qty: 1, count: 1 }], returns: [{ date: TODAY, branch_id: 1, total_bill: 800, profit: 0, qty: 1, count: 1 }],
    exchanges: [], purchases: [], expenses: [], collections: [], supplier_payments: [],
    damages: [{ date: TODAY, branch_id: 1, product_id: 1,
      product: "Test Rice", qty: 1, loss: 50 }],
    sale_items: [{ date: TODAY, branch_id: 1, product_id: 1,
      product: "Ace", code: "1001", group_name: "Snacks", qty: 1,
      gross_qty: 1, returned_qty: 0, net_qty: 1, line_net: 30,
      buy_total: 50 }],
    return_items: [],
    purchase_items: [{ date: TODAY, branch_id: 1, product_id: 1,
      product: "Test Rice", code: "1001", group_name: "Snacks",
      unit: "Pcs", supplier_id: 1, supplier: "Test Supplier",
      warehouse_id: null, qty: 5, returned_qty: 1, buy_total: 250,
      sell_total: 400 },
      { date: TODAY, branch_id: 1, product_id: 2,
      product: "Zero Stock Item", code: "1002", group_name: "Snacks",
      unit: "Pcs", supplier_id: 99, supplier: "Other Supplier",
      warehouse_id: null, qty: 4, returned_qty: 0, buy_total: 40,
      sell_total: 60 }],
    purchase_return_items: [{ date: TODAY, branch_id: 1, product_id: 1,
      product: "Test Rice", code: "1001", supplier_id: 1,
      supplier: "Test Supplier", warehouse_id: null, qty: 1 }],
    exchange_items: [],
    cash: [], advance_bookings: [], customer_due: [], supplier_due: [],
    deleted_invoices: [{ date: TODAY, branch_id: 1, amount: 30, due: 0, count: 1 }] },
  quotations: [{ id: 7, quotation_no: "QT-1007", branch_id: 1,
    customer_name: "Ashrafuzzaman", customer_id: 2, phone: "01712345678",
    status: "open", subtotal: 160, discount_total: 20, total: 140,
    created_at: TODAY + "T10:00:00", created_by_username: "admin",
    items: [{ product_id: 1, product_name: "Test Rice", code: "1001",
      qty: 2, rate: 80, discount: 10, line_total: 140 }] }],
  warehouses: [{ id: 1, name: "Main Warehouse", code: "WH-01",
    branch_id: 1, status: "active" }],
  warehouse_stock: [{ warehouse_id: 1, warehouse_name: "Main Warehouse",
    warehouse_code: "WH-01", product_id: 1, product_name: "Test Rice",
    barcode: "1001", branch_id: 1, qty: 40, buy_price: 50,
    sell_price: 80, alert_qty: 5 }],
  pos_today_sales: [{ branch_id: 1, total: 0 }], section_errors: {}
};

function jsonRes(obj, status) {
  status = status || 200;
  return { ok: status < 300, status: status, headers: { get: () => null },
    json: async () => obj, text: async () => JSON.stringify(obj) };
}

async function load(mode, boot) {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const apiClient = fs.readFileSync(
    path.join(ROOT, "frontend", "public", "api-client.js"), "utf8");
  const errors = [];
  const dom = new JSDOM(html, { url: "https://zenovasolution.xyz/",
    runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = async (u) => {
        const url = String(u);
        if (url.includes("/api/health")) return jsonRes({ ok: true, db: true, migration: "ok" });
        if (url.includes("/api/auth/refresh"))
          return mode === "loggedin" ? jsonRes({ token: "t", csrf: "c" }) : jsonRes({ error: "no" }, 401);
        if (url.includes("/api/auth/login")) return jsonRes({ token: "t", csrf: "c", user: BOOTSTRAP.user });
        if (url.includes("/api/bootstrap")) return jsonRes(boot || BOOTSTRAP);
        return jsonRes({ ok: true });
      };
      window.addEventListener("error", (e) =>
        errors.push("window: " + ((e.error && e.error.stack) || e.message)));
      window.addEventListener("unhandledrejection", (e) =>
        errors.push("unhandled: " + ((e.reason && e.reason.stack) || e.reason)));
      window.console.error = (...a) =>
        errors.push("console.error: " + a.map((x) => (x && x.stack) || String(x)).join(" "));
      window.matchMedia = window.matchMedia ||
        (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
      window.scrollTo = () => {};
      window.print = () => {};
      if (!window.BroadcastChannel)
        window.BroadcastChannel = class { postMessage() {} close() {} };
      if (!window.ResizeObserver)
        window.ResizeObserver = class { observe() {} disconnect() {} };
      if (!window.IntersectionObserver)
        window.IntersectionObserver = class { observe() {} disconnect() {} };
    } });
  const s1 = dom.window.document.createElement("script");
  s1.textContent = 'window.AD360_CONFIG={apiBase:""};';
  dom.window.document.body.appendChild(s1);
  const s2 = dom.window.document.createElement("script");
  s2.textContent = apiClient;
  dom.window.document.body.appendChild(s2);
  await new Promise((r) => setTimeout(r, 2000));
  return { dom, errors };
}

test("render smoke: fresh visit shows login, no JS errors",
  { skip: !JSDOM && "jsdom not installed" }, async () => {
    const { dom, errors } = await load("fresh");
    try {
      assert.ok(dom.window.document.getElementById("loginPassword"),
        "login password field must render (blank shell regression)");
      const loginText = dom.window.document.body.textContent || "";
      assert.ok(loginText.includes("Lokman") && loginText.includes("Super Shop"),
        "login page must show Lokman Super Shop branding");
      assert.ok(loginText.includes("Welcome back to Lokman Super Shop"),
        "login heading must welcome to Lokman Super Shop");
      assert.ok(!loginText.includes("Welcome back to AmarDokan360"),
        "login heading must not show AmarDokan360 branding");
      for (const t of ["Powered by","AmarDokan360","Customer Support","Hridoy","+880 1780-960370","Shakil","+880 1811-752662","Support Hours","10:00 AM – 10:00 PM","Break Time","1:00 PM – 4:00 PM"])
        assert.ok(loginText.includes(t), "login support block must show: "+t);
      assert.deepStrictEqual(errors, []);
    } finally { dom.window.close(); }
  });

test("render smoke: dashboard, every route, POS search, receipt",
  { skip: !JSDOM && "jsdom not installed" }, async () => {
    const { dom, errors } = await load("loggedin");
    const w = dom.window, d = w.document;
    try {
      assert.ok(d.querySelectorAll('a[href^="#/"]').length > 20, "sidebar links render");
      // Universal top search: modules/reports/actions/data grouped,
      // keyboard Enter opens, renamed found, inactive hidden.
      const gs = d.getElementById("globalSearch");
      assert.ok(gs, "universal search input renders");
      assert.ok(gs.placeholder.includes("module"), "universal placeholder");
      gs.focus(); gs.value = "supplier wise";
      gs.dispatchEvent(new w.Event("input", { bubbles: true }));
      await new Promise((res) => setTimeout(res, 100));
      assert.ok(d.getElementById("gsDrop").textContent.includes("Modules & Reports"),
        "module group in universal search");
      assert.ok(d.getElementById("gsDrop").textContent.includes("Supplier Wise Sales Report"),
        "report found by word");
      gs.dispatchEvent(new w.KeyboardEvent("keydown",
        { key: "Enter", bubbles: true, cancelable: true }));
      await new Promise((res) => setTimeout(res, 200));
      assert.equal(w.location.hash, "#/supplierwisesales", "Enter opens report");
      const gs2 = d.getElementById("globalSearch");
      gs2.focus(); gs2.value = "test rice";
      gs2.dispatchEvent(new w.Event("input", { bubbles: true }));
      await new Promise((res) => setTimeout(res, 100));
      assert.ok(d.getElementById("gsDrop").textContent.includes("Products"),
        "product group in universal search");
      assert.ok(d.getElementById("gsDrop").textContent.includes("Test Rice"),
        "product found in universal search");
      gs2.dispatchEvent(new w.KeyboardEvent("keydown",
        { key: "Escape", bubbles: true, cancelable: true }));
      assert.equal(d.getElementById("gsDrop").innerHTML, "", "Esc closes search");
      const layout = w.defaultMenuLayout();
      layout.categories.forEach((c) => c.items.forEach((it) => {
        if (it[1] === "quotationbill") it[0] = "Estimate Bill";
        if (it[1] === "stockcheck") it[2] = 0;
        if (["costprice","selfdashboard","branchdashboard","openingdue","manualbarcode","barcodecustom"].includes(it[1])) it[2] = 0;
      }));
      w.applyMenuLayout(layout); w.render(false);
      await new Promise((res) => setTimeout(res, 150));
      const gs3 = d.getElementById("globalSearch");
      gs3.focus(); gs3.value = "estimate";
      gs3.dispatchEvent(new w.Event("input", { bubbles: true }));
      await new Promise((res) => setTimeout(res, 100));
      assert.ok(d.getElementById("gsDrop").textContent.includes("Estimate Bill"),
        "renamed module found by new name");
      gs3.value = "stock check";
      gs3.dispatchEvent(new w.Event("input", { bubbles: true }));
      await new Promise((res) => setTimeout(res, 100));
      assert.ok(!d.getElementById("gsDrop").textContent.includes("Stock Check"),
        "inactive module hidden from universal search");
      w.applyMenuLayout(null); w.render(false);
      await new Promise((res) => setTimeout(res, 150));
      const routes = Object.keys(w.PAGES || {}).filter((r) => r !== "logout");
      assert.ok(routes.length > 50, "route table present");
      for (const r of routes) {
        const before = errors.length;
        w.location.hash = "#/" + r;
        await new Promise((res) => setTimeout(res, 80));
        const main = d.querySelector("main") || d.body;
        const txt = (main.textContent || "").replace(/\s+/g, " ").trim();
        assert.ok(txt.length >= 40, "route " + r + " rendered blank");
        assert.deepStrictEqual(errors.slice(before), [], "route " + r + " JS errors");
      }
      // Sales Report: bottom summary, single Generated by, category
      // options from records, exchange return/profit/footer sync.
      w.location.hash = "#/salesreport";
      await new Promise((res) => setTimeout(res, 250));
      const srText = (d.querySelector("main") || d.body).textContent || "";
      for (const t of ["Sales Total", "Due Total", "Due Payment Total",
        "Expense Total", "Payment Received Total"])
        assert.ok(srText.includes(t), "sales report summary shows " + t);
      assert.equal((srText.match(/Generated by:/g) || []).length, 1,
        "Generated by printed once");
      assert.ok([...d.querySelectorAll("main select option")]
        .some((o) => o.textContent.trim() === "General"),
        "category filter has record categories");
      const savedTotals = w.AD360_TOTALS;
      w.AD360_TOTALS = null;
      w.S.invoices.unshift({ id: "exc1", no: "INV-EXC", date: TODAY,
        shopId: "1", customer: "TEST AUDIT", contact: "", group: "General",
        account: "Cash", initialPayment: 30, discount: 5, transport: 0,
        vat: 0, totalBill: 60, payment: 40, due: 20, user: "Admin",
        items: [{ name: "Volt Battery", code: "V1", buy: 15, qty: 1, price: 25 },
          { name: "Water", code: "W1", buy: 9.5, qty: 2, returnedQty: 1, price: 20 },
          { name: "Water", code: "W1", buy: 9.5, qty: 1, price: 20 }] });
      w.S.collections.unshift({ id: "c1", date: TODAY, shopId: "1",
        customer: "TEST AUDIT", account: "Cash", amount: 10, user: "Admin" });
      w.S.expenses.unshift({ id: "e1", date: TODAY, shopId: "1",
        account: "Cash", amount: 15, category: "Test" });
      const sr = w.REPORTS.salesreport.rows(
        { __start: TODAY, __end: TODAY, customer: "TEST AUDIT" });
      const strip = (x) => String(x).replace(/<[^>]+>/g, "");
      assert.equal(strip(sr.footer[6]), "3", "footer net qty excludes exchange return");
      assert.equal(strip(sr.footer[7]), "1", "footer return qty shows exchange return");
      assert.equal(strip(sr.footer[9]), "34.00", "footer total buy net of return");
      assert.equal(strip(sr.footer[16]), "26.00", "footer profit = bill - net buy");
      assert.equal(strip(sr.rows[0].cells[16]), "26.00", "row profit matches footer");
      const sumMap = Object.fromEntries(sr.summary);
      assert.equal(sumMap["Sales Total"], 60);
      assert.equal(sumMap["Due Total"], 20);
      assert.equal(sumMap["Due Payment Total"], 10);
      assert.equal(sumMap["Expense Total"], 15);
      assert.equal(sumMap["Payment Received — Cash"], 40);
      assert.equal(sumMap["Payment Received Total"], 40);
      w.AD360_TOTALS = savedTotals;
      // Column hide/show: hidden columns leave screen table,
      // LAST_REPORT (preview/PDF/POS) and LAST_TABLE (Excel/Copy);
      // footer totals stay under their visible columns; the
      // preference saves per user and Show All restores.
      w.render(false);
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.querySelector("main .colsel"), "Columns selector present");
      const allCols = w.LAST_REPORT.salesreport.cols.slice();
      assert.ok(allCols.includes("Purchase") && allCols.includes("Gross Profit"));
      w.App.toggleReportCol("salesreport", "Purchase", false);
      w.App.toggleReportCol("salesreport", "Gross Profit", false);
      await new Promise((res) => setTimeout(res, 150));
      const visCols = w.LAST_REPORT.salesreport.cols;
      assert.ok(!visCols.includes("Purchase"), "hidden from print data");
      assert.ok(!visCols.includes("Gross Profit"), "hidden profit from print data");
      assert.equal(w.LAST_TABLE.salesreport.cols.join("|"), visCols.join("|"),
        "Excel/Copy columns match visible columns");
      assert.equal(w.LAST_REPORT.salesreport.footer.length, visCols.length,
        "footer aligned to visible columns");
      assert.ok(w.LAST_REPORT.salesreport.rows.every(
        (r) => r.cells.length === visCols.length), "rows aligned");
      const ths = [...d.querySelectorAll("main table.tbl thead th")]
        .map((x) => x.textContent.trim());
      assert.ok(!ths.includes("Purchase") && ths.includes("Total Bill"),
        "screen table hides column, keeps Total Bill");
      const savedPref = JSON.parse(w.localStorage.getItem(
        "ad360-colhide-" + w.S.currentUserId + "-salesreport") || "[]");
      assert.equal(savedPref.sort().join("|"), "Gross Profit|Purchase",
        "preference saved per user");
      assert.equal(
        (w.REPORT_COL_HIDDEN.salesreport || []).slice().sort().join("|"),
        "Gross Profit|Purchase", "preference ready for server sync");
      w.App.showAllReportCols("salesreport");
      await new Promise((res) => setTimeout(res, 150));
      assert.equal(w.LAST_REPORT.salesreport.cols.join("|"), allCols.join("|"),
        "Show All restores every column");
      w.location.hash = "#/newinvoice";
      await new Promise((res) => setTimeout(res, 250));
      const search = d.getElementById("inv-prod");
      assert.ok(search, "POS product search renders");
      search.focus(); search.value = "Test";
      search.dispatchEvent(new w.Event("input", { bubbles: true }));
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("Test Rice"), "POS search finds product");
      const pick = d.querySelector("#ddlist-pos .dditem");
      assert.ok(pick, "POS search dropdown item renders");
      pick.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await new Promise((res) => setTimeout(res, 120));
      assert.ok(d.body.textContent.includes("Test Rice"), "picked product in cart");
      const search2 = d.getElementById("inv-prod");
      search2.focus();
      search2.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true }));
      assert.equal(d.getElementById("ddlist-pos").hidden, false,
        "search click right after add reopens dropdown");
      assert.ok(d.getElementById("ddlist-pos").textContent.includes("Test Rice"));
      search2.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true }));
      assert.equal(d.getElementById("ddlist-pos").hidden, false,
        "repeated search click keeps dropdown open");
      if (w.App.closeModal) w.App.closeModal();
      d.getElementById("inv-barcode").focus();
      d.getElementById("inv-barcode").dispatchEvent(new w.KeyboardEvent("keydown",
        { key: "F2", bubbles: true, cancelable: true }));
      assert.equal(d.activeElement.id, "inv-prod", "F2 focuses product search");
      assert.equal(d.getElementById("ddlist-pos").hidden, false,
        "F2 opens product dropdown");
      d.getElementById("inv-prod").dispatchEvent(new w.KeyboardEvent("keydown",
        { key: "F2", bubbles: true, cancelable: true }));
      assert.equal(d.activeElement.id, "inv-barcode", "F2 again focuses barcode");
      // POS customer: no walking name/mobile/address fields; empty
      // search = Walk-in Customer default; name/number + Enter selects.
      assert.ok(!d.getElementById("inv-category"), "no Income Category field in POS");
      assert.ok(!(d.querySelector("main") || d.body).textContent.includes("Income Category"), "Income Category label removed from POS");
      assert.ok(d.getElementById("inv-account"), "POS payment account still present");
      assert.ok(!(d.querySelector("main") || d.body).textContent.includes("Paper Size"),
        "Paper Size selector removed from POS");
      assert.ok(!d.getElementById("inv-walk-name"), "no walking name field");
      assert.ok(!d.getElementById("inv-walk-mobile"), "no walking mobile field");
      assert.ok(!d.getElementById("inv-walk-address"), "no walking address field");
      const custSearch = d.getElementById("inv-party");
      assert.ok(custSearch && custSearch.tagName === "INPUT", "customer search input");
      assert.equal(custSearch.value, "", "customer search starts empty (walk-in)");
      assert.ok(d.body.textContent.includes("Walk-in Customer"), "walk-in default shown");
      custSearch.focus(); custSearch.value = "0171234";
      custSearch.dispatchEvent(new w.Event("input", { bubbles: true }));
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("Ashrafuzzaman"), "mobile search finds customer");
      custSearch.dispatchEvent(new w.KeyboardEvent("keydown",
        { key: "Enter", bubbles: true, cancelable: true }));
      await new Promise((res) => setTimeout(res, 200));
      assert.equal(d.getElementById("inv-party").value, "Ashrafuzzaman",
        "Enter selects customer by mobile number");
      assert.ok(d.body.textContent.includes("01712345678"), "selected customer mobile in meta");
      // Clear selection -> back to Walk-in Customer default.
      const cust2 = d.getElementById("inv-party");
      cust2.value = "";
      cust2.dispatchEvent(new w.KeyboardEvent("keydown",
        { key: "Enter", bubbles: true, cancelable: true }));
      await new Promise((res) => setTimeout(res, 200));
      assert.equal(d.getElementById("inv-party").value, "", "empty = walk-in again");
      // Name search + Enter also selects.
      const cust3 = d.getElementById("inv-party");
      cust3.focus(); cust3.value = "Ashra";
      cust3.dispatchEvent(new w.Event("input", { bubbles: true }));
      await new Promise((res) => setTimeout(res, 150));
      cust3.dispatchEvent(new w.KeyboardEvent("keydown",
        { key: "Enter", bubbles: true, cancelable: true }));
      await new Promise((res) => setTimeout(res, 200));
      assert.equal(d.getElementById("inv-party").value, "Ashrafuzzaman",
        "Enter selects customer by name");
      const receipt = w.App.collectionPosHtml(
        { id: "col1", shopId: "1", customer: "Walk-in Customer",
          date: "2026-12-25", amount: 100, remainingDue: 0, prevDue: 100 }, true);
      assert.ok(receipt.includes("Due Collection Receipt"), "receipt renders");
      assert.ok(receipt.includes("AmarDokan360- 01780960370"), "receipt brand line");
      // Quotation Bill: list renders, Select to POS transfers
      // product/qty/discount into the POS draft.
      w.location.hash = "#/quotationbill";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("Quotation List"), "quotation list renders");
      assert.ok(d.body.textContent.includes("QT-1007"), "saved quotation in list");
      assert.ok(d.getElementById("qt-scan"), "quotation scan box renders");
      assert.ok(d.getElementById("qt-search"), "quotation product search renders");
      w.App.qtSelectPos("7");
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("Test Rice"), "quotation product loaded to POS");
      assert.equal(d.getElementById("inv-party").value, "Ashrafuzzaman", "quotation customer loaded to POS");
      // Purchase Requisition: no Supplier field / shop header block,
      // Amount (not Estimated Amount), scan/search auto-fills Amount
      // qty x product price, manual edit stays.
      w.location.hash = "#/purchaserequisition";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.getElementById("req-scan"), "requisition scan box renders");
      assert.ok(d.getElementById("req-product"), "requisition product search renders");
      assert.ok(!d.body.textContent.includes("Estimated Amount"), "Amount label renamed");
      assert.ok(![...d.querySelectorAll("main label")].some((x) => x.textContent.trim() === "Supplier"),
        "no Supplier field in requisition form");
      w.App.reqScan("1001");
      assert.equal(d.getElementById("req-product").value, "Test Rice", "scan selects product");
      assert.equal(d.getElementById("req-amount").value, "50", "amount auto = product price x qty 1");
      const rq = d.getElementById("req-qty");
      rq.value = "3"; rq.dispatchEvent(new w.Event("input", { bubbles: true }));
      assert.equal(d.getElementById("req-amount").value, "150", "qty change updates amount");
      const ra = d.getElementById("req-amount");
      ra.value = "999"; ra.dispatchEvent(new w.Event("input", { bubbles: true }));
      rq.value = "5"; rq.dispatchEvent(new w.Event("input", { bubbles: true }));
      assert.equal(d.getElementById("req-amount").value, "999", "manual amount edit is kept");
      // Add appends to the product list; add as many as wanted.
      w.App.reqAdd();
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("Total Pcs: 5"), "added item total pcs");
      assert.ok(d.body.textContent.includes("999.00"), "added item amount in list");
      w.App.reqScan("1001");
      assert.equal(d.getElementById("req-amount").value, "50", "second product auto amount");
      w.App.reqAdd();
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("Total Pcs: 6"), "second add total pcs");
      assert.ok(d.body.textContent.includes("1,049.00"), "second add total amount");
      assert.ok(d.getElementById("req-hist-search"), "history search renders");
      assert.ok(d.querySelectorAll('main input[type="date"]').length >= 2,
        "history day/date search renders");
      await w.App.reqSave("");
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("Requisition History"), "history below");
      assert.ok(d.body.textContent.includes("Test Rice × 5"), "saved history products");
      assert.ok(d.body.textContent.includes("1,049.00"), "saved history total");
      // Stock Warning: stock 0 + at/below alert limit listed.
      w.location.hash = "#/stockwarning";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("Zero Stock Item"), "zero stock listed");
      assert.ok(d.body.textContent.includes("Out of Stock"), "out of stock status");
      assert.ok(d.body.textContent.includes("Low Stock Item"), "low stock listed");
      assert.ok(d.querySelector("main").textContent.includes("Zero Stock Item"), "stock warning rows in main");
      assert.ok(d.body.textContent.includes("2 warning"), "warning total footer");
      assert.equal(d.querySelector("main").textContent.split("Zero Stock Item").length - 1, 1,
        "no fake zero row for unstocked branch");
      // Recycle Bin copies are clearly marked DELETED; normal
      // invoice copies are unchanged.
      w.location.hash = "#/recyclebin";
      await new Promise((res) => setTimeout(res, 250));
      w.App.invView("recycle", "10", false);
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("DELETED INVOICE"), "recycle A4 view marked deleted");
      assert.ok(d.body.textContent.includes("DELETED COPY"), "recycle A4 copy marked");
      w.App.invView("recycle", "10", true);
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("DELETED INVOICE"), "recycle POS view marked deleted");
      w.App.closeModal();
      w.App.invView("invoices", "11", false);
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(!d.querySelector("#modalBody").textContent.includes("DELETED INVOICE"),
        "normal invoice copy unchanged");
      w.App.closeModal();
      // Warehouse > Stock: warehouse-wise product qty, separate
      // from branch stock (Test Rice branch 20, warehouse 40).
      w.location.hash = "#/warehousestock";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.querySelector("main").textContent.includes("Main Warehouse"),
        "warehouse stock warehouse name");
      assert.ok(d.querySelector("main").textContent.includes("Test Rice"),
        "warehouse stock product");
      assert.ok(d.querySelector("main").textContent.includes("40"),
        "warehouse stock qty");
      // User & Permission page: Add Role (name only) beside Add User.
      w.location.hash = "#/users";
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.body.textContent.includes("Add Role"), "Add Role button on users page");
      w.App.addRoleNameModal();
      assert.ok(d.getElementById("arn-name"), "role name input");
      w.App.closeModal();
      // Add User: role title search/select/add (no Super Admin),
      // and permissions never auto-selected.
      w.App.userModal();
      const roleSearch = d.getElementById("uf-role-search");
      assert.ok(roleSearch, "role search renders");
      roleSearch.focus();
      roleSearch.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
      const roleLabels = [...d.querySelectorAll("#ddlist-role .dditem")]
        .map((o) => o.textContent);
      assert.ok(roleLabels.some((x) => x.includes("Cashier")),
        "custom role name in role search");
      assert.ok(!roleLabels.some((x) => x.includes("Super Admin")),
        "no Super Admin option for new user");
      assert.equal(d.querySelectorAll(".perm-act:checked").length, 0,
        "new user starts with no auto permissions");
      const cashierOpt = [...d.querySelectorAll("#ddlist-role .dditem")]
        .find((o) => o.textContent.includes("Cashier"));
      cashierOpt.dispatchEvent(new w.MouseEvent("mousedown",
        { bubbles: true, cancelable: true }));
      assert.equal(d.getElementById("uf-role-search").value, "Cashier");
      assert.equal(d.querySelectorAll(".perm-act:checked").length, 0,
        "selecting a saved role does not auto-tick permissions");
      roleSearch.value = "Security";
      w.App.roleSearch("Security");
      const addRoleOpt = [...d.querySelectorAll("#ddlist-role .dditem")]
        .find((o) => o.textContent.includes("Add role"));
      assert.ok(addRoleOpt, "add typed role option");
      addRoleOpt.dispatchEvent(new w.MouseEvent("mousedown",
        { bubbles: true, cancelable: true }));
      assert.equal(d.getElementById("uf-role").value, "newrole:Security");
      assert.equal(d.querySelectorAll(".perm-act:checked").length, 0,
        "adding a role title does not auto-tick permissions");
      w.App.rolePick("Manager", "Manager");
      assert.equal(d.querySelectorAll(".perm-act:checked").length, 0,
        "selecting Manager does not auto-tick permissions");
      w.App.closeModal();
      // Invoice view: POS Print beside A4 Print (not only purchase).
      w.location.hash = "#/invoicelist";
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.body.innerHTML.includes("invPrintPos"), "invoice list POS print");
      // Invoice List defaults to current Dhaka day only; selecting a
      // day shows that day; Clear Filter returns to today. Footer
      // totals follow the shown range.
      assert.ok(d.body.textContent.includes("INV-1048"), "today invoice shown by default");
      assert.ok(!d.body.textContent.includes("INV-1046"), "past invoice hidden by default");
      let dateVals = [...d.querySelectorAll('main input[type="date"]')].map((i) => i.value);
      assert.deepStrictEqual(dateVals.slice(0, 2), [TODAY, TODAY], "date filter defaults to today");
      assert.ok([...d.querySelectorAll("main select")].some((x) => x.value === "Today"),
        "quick range defaults to Today");
      assert.ok(d.body.textContent.includes("Total Bill: 30.00"), "footer total = today only");
      w.App.setFilter("invoicelist", "__start", PAST);
      w.App.setFilter("invoicelist", "__end", PAST);
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.body.textContent.includes("INV-1046"), "selected day invoice shown");
      assert.ok(!d.body.textContent.includes("INV-1048"), "today invoice hidden on past day");
      assert.ok(d.body.textContent.includes("Total Bill: 70.00"), "footer total = selected day");
      w.App.clearFilters("invoicelist");
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.body.textContent.includes("INV-1048"), "clear filter returns to today");
      assert.ok(!d.body.textContent.includes("INV-1046"), "clear filter hides past again");
      dateVals = [...d.querySelectorAll('main input[type="date"]')].map((i) => i.value);
      assert.deepStrictEqual(dateVals.slice(0, 2), [TODAY, TODAY], "clear filter resets dates to today");
      w.App.invView("invoices", "9", false);
      const modalBtns = [...d.querySelectorAll("#modalBody button")]
        .map((b) => b.textContent.replace(/\s+/g, " ").trim());
      assert.ok(modalBtns.some((t) => t.includes("POS Print")), "invoice view POS Print button");
      assert.ok(modalBtns.some((t) => t === "Print" || t.endsWith(" Print")), "invoice view A4 Print button");
      w.App.closeModal();
      // Dashboard: today return + deleted invoice amount cards.
      w.location.hash = "#/home";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("TODAY RETURN AMOUNT"), "today return card");
      assert.ok(d.body.textContent.includes("800.00"), "today return amount value");
      // Dashboard heading follows Self/Branch switch.
      assert.ok(d.body.textContent.includes("Branch Dashboard — Main Branch"),
        "branch dashboard heading shows branch name");
      w.App.setDashMode("self");
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("Self Dashboard — Admin"),
        "self dashboard heading shows own name");
      assert.ok(!d.body.textContent.includes("Branch Dashboard — Main Branch"),
        "branch heading gone in self mode");
      w.App.setDashMode("branch");
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("Branch Dashboard — Main Branch"),
        "branch heading returns after switch back");
      assert.ok(d.body.textContent.includes("TODAY DELETED INVOICE AMOUNT"), "deleted invoice card");
      assert.ok(d.body.textContent.includes("30.00"), "deleted invoice amount value");
      // Menu layout: module rename + inactive hides nav + blocks route,
      // reset (null layout) restores default names/active.
      w.location.hash = "#/menulayout";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.querySelector(".menu-chip-name"), "module rename input");
      assert.ok(d.querySelector(".menu-check"), "module tick/untick checkbox");
      assert.ok(!d.querySelector(".menu-toggle"), "no Active/Inactive pill");
      const lay = w.defaultMenuLayout();
      lay.categories.forEach((c) => c.items.forEach((it) => {
        if (it[1] === "newinvoice") it[0] = "POS Sale X";
        if (it[1] === "stockcheck") it[2] = 0;
        if (["costprice","selfdashboard","branchdashboard","openingdue","manualbarcode","barcodecustom"].includes(it[1])) it[2] = 0;
        if (it[1] === "menulayout") it[2] = 0; // protected: must stay on
      }));
      w.applyMenuLayout(lay); w.App.rerender();
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.body.textContent.includes("POS Sale X"), "renamed module in nav");
      assert.ok(!d.querySelector('a[href="#/stockcheck"]'), "inactive module hidden from nav");
      for (const r of ["costprice","selfdashboard","branchdashboard","openingdue","manualbarcode","barcodecustom"]) {
        const el = d.querySelector('a[href="#/' + r + '"]');
        assert.ok(!el, "inactive " + r + " hidden from sidebar/topnav: " + (el && el.parentElement.parentElement.outerHTML.slice(0,300)));
      }
      w.location.hash = "#/stockcheck";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("Module Inactive"), "inactive route blocked safely");
      w.location.hash = "#/menulayout";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.querySelector(".menu-chip-name"), "menulayout protected from switch-off");
      const lay2 = w.defaultMenuLayout(); lay2.deleted = ["stockwarning", "home"];
      w.applyMenuLayout(lay2); w.App.rerender();
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(!d.querySelector('a[href="#/stockwarning"]'), "deleted module hidden from nav");
      assert.ok(!w.MENU_DELETED.home, "protected Dashboard cannot be deleted");
      w.location.hash = "#/stockwarning";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("was deleted by Admin"), "deleted route blocked, data preserved note");
      w.applyMenuLayout(null); w.App.rerender();
      await new Promise((res) => setTimeout(res, 150));
      assert.ok(d.querySelector('a[href="#/stockcheck"]'), "reset restores inactive module");
      assert.ok(!d.body.textContent.includes("POS Sale X"), "reset restores default name");
      // Logs: real module/record/amount/role + details modal, no demo rows.
      w.S.logs = [{ id: "31", shopId: "1", branchName: "Main Branch",
        ts: Date.now(), userId: "admin", userName: "Admin", role: "Super Admin",
        module: "invoice", action: "Sale", details: "INV-1057",
        record: "INV-1057", amount: 60, before: null, after: null,
        ip: "127.0.0.1", device: "Chrome / Windows" }];
      w.location.hash = "#/activitylogs";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("INV-1057"), "log record shown");
      assert.ok(d.body.textContent.includes("Super Admin"), "log role shown");
      assert.ok(!d.body.textContent.includes("Pran Chips stock updated"),
        "no demo seed log");
      w.App.logDetails("31");
      await new Promise((res) => setTimeout(res, 100));
      assert.ok(d.body.textContent.includes("Log Details"), "log details modal");
      assert.ok(d.body.textContent.includes("127.0.0.1"), "log ip in modal");
      assert.ok(d.body.textContent.includes("Chrome / Windows"), "log device in modal");
      w.App.closeModal();
      w.location.hash = "#/home";
      await new Promise((res) => setTimeout(res, 250));
      // Product Wise Sales: defaults to current day, date changeable,
      // footer Total Buy/Sell/Profit = exact row sums.
      w.location.hash = "#/productwisesale";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("INV-1048"), "product wise today row");
      assert.ok(!d.querySelector("main").textContent.includes("INV-1046"), "product wise past hidden by default");
      let pwDates = [...d.querySelectorAll('main input[type="date"]')].map((i) => i.value);
      assert.deepStrictEqual(pwDates.slice(0, 2), [TODAY, TODAY],
        "product wise dates default to today");
      assert.ok([...d.querySelectorAll("main select")].some((x) => x.value === "Today"),
        "product wise quick range Today");
      let pwFoot = [...d.querySelectorAll("main tfoot td")].map((x) => x.textContent.trim());
      assert.ok(pwFoot.includes("50.00") && pwFoot.includes("30.00")
        && pwFoot.includes("-20.00"),
        "product wise footer buy/sell/profit = row sums: " + pwFoot.join("|"));
      w.App.setFilter("productwisesale", "__start", PAST);
      w.App.setFilter("productwisesale", "__end", PAST);
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.body.textContent.includes("INV-1046"), "product wise selected day row");
      assert.ok(!d.querySelector("main").textContent.includes("INV-1048"), "product wise today hidden on past day");
      pwFoot = [...d.querySelectorAll("main tfoot td")].map((x) => x.textContent.trim());
      assert.ok(pwFoot.includes("50.00") && pwFoot.includes("70.00")
        && pwFoot.includes("20.00"),
        "product wise past footer = row sums: " + pwFoot.join("|"));
      w.App.clearFilters("productwisesale");
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.body.textContent.includes("INV-1048"), "product wise clear returns to today");
      pwDates = [...d.querySelectorAll('main input[type="date"]')].map((i) => i.value);
      assert.deepStrictEqual(pwDates.slice(0, 2), [TODAY, TODAY],
        "product wise clear resets dates to today");
      // Supplier Wise Sales: exact columns, period quantities,
      // Opening+Purchase-Sales+SalesReturn-PurchaseReturn-Damage=Stock,
      // totals = row sums, supplier filter selects purchased products.
      w.location.hash = "#/supplierwisesales";
      await new Promise((res) => setTimeout(res, 250));
      const swHeads = [...d.querySelectorAll("main thead th")]
        .map((x) => x.textContent.trim());
      assert.deepStrictEqual(swHeads,
        ["Serial Number","Product","Group","Purchase","Sales","Sales Return",
         "Purchase Return","Damage","Opening Stock","Stock","Unit",
         "Buy Price","Total Buy Price","Sales Price","Total Sales Price"],
        "supplier wise exact columns");
      const swRow = [...d.querySelectorAll("main tbody tr")]
        .find((tr) => tr.textContent.includes("Test Rice"));
      assert.ok(swRow, "supplier wise Test Rice row");
      const swCells = [...swRow.querySelectorAll("td")]
        .map((x) => x.textContent.replace(/\s+/g, " ").trim());
      assert.deepStrictEqual(swCells.slice(2),
        ["Snacks","5","1","0","1","1","18","20","Pcs","50.00","1,000.00","80.00","1,600.00"],
        "supplier wise row calculation: " + swCells.join("|"));
      const swFoot = [...d.querySelectorAll("main tfoot td")]
        .map((x) => x.textContent.trim());
      assert.ok(swFoot.includes("1,030.00") && swFoot.includes("1,645.00"),
        "supplier wise footer amounts = row sums: " + swFoot.join("|"));
      const swZero = [...d.querySelectorAll("main tbody tr")]
        .find((tr) => tr.textContent.includes("Zero Stock Item"));
      const swZeroCells = [...swZero.querySelectorAll("td")]
        .map((x) => x.textContent.replace(/\s+/g, " ").trim());
      assert.equal(swZeroCells[8], "0",
        "supplier wise opening never negative: " + swZeroCells.join("|"));
      assert.ok(![...d.querySelectorAll("main tbody tr")].some((tr) =>
        [...tr.querySelectorAll("td")].some((td) =>
          /^-[\d,]+(\.\d+)?$/.test(td.textContent.trim()))),
        "supplier wise no negative quantity cells");
      w.App.setFilter("supplierwisesales", "supplier", "Test Supplier");
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.body.textContent.includes("Test Rice"),
        "supplier filter keeps purchased product");
      assert.ok(!d.querySelector("main").textContent.includes("Zero Stock Item"),
        "supplier filter hides other supplier products");
      w.App.clearFilters("supplierwisesales");
      await new Promise((res) => setTimeout(res, 200));
      assert.ok(d.querySelector("main").textContent.includes("Zero Stock Item"),
        "supplier wise clear restores all products");
      const swDates = [...d.querySelectorAll('main input[type="date"]')].map((i) => i.value);
      assert.equal(swDates[1], TODAY, "supplier wise default end today");
      assert.ok([...d.querySelectorAll("main select")].some((x) => x.value === "Today"),
        "supplier wise quick range Today");
      assert.deepStrictEqual(swDates.slice(0, 2), [TODAY, TODAY],
        "supplier wise clear resets dates to today");
      // Stock Report: default today, period movements, real Sale qty,
      // Opening period-start never negative, equation balances.
      w.location.hash = "#/stock";
      await new Promise((res) => setTimeout(res, 250));
      const stDates = [...d.querySelectorAll('main input[type="date"]')]
        .map((i) => i.value);
      assert.deepStrictEqual(stDates.slice(0, 2), [TODAY, TODAY],
        "stock report dates default to today");
      const stRow = [...d.querySelectorAll("main tbody tr")]
        .find((tr) => tr.textContent.includes("Test Rice"));
      assert.ok(stRow, "stock report Test Rice row");
      const stCells = [...stRow.querySelectorAll("td")]
        .map((x) => x.textContent.replace(/\s+/g, " ").trim());
      // SL,Product,Category,Unit,Opening,Purchase,PurchaseReturn,Sale,
      // Return,TransferIn,TransferOut,Manual,Damage,Closing
      assert.deepStrictEqual(stCells.slice(4, 14),
        ["18","5","1","1","0","0","0","0","1","20"],
        "stock report period equation: " + stCells.join("|"));
      const stZero = [...d.querySelectorAll("main tbody tr")]
        .find((tr) => tr.textContent.includes("Zero Stock Item"));
      const stZeroCells = [...stZero.querySelectorAll("td")]
        .map((x) => x.textContent.replace(/\s+/g, " ").trim());
      assert.equal(stZeroCells[4], "0",
        "stock opening never negative: " + stZeroCells.join("|"));
      assert.equal(stZeroCells[11], "-4",
        "unrecorded outflow netted in Manual Update: " + stZeroCells.join("|"));
      // Deleted Reports lives under Account category, lists the deleted
      // invoice, and offers report print.
      assert.ok(d.querySelector('a[href="#/deletedreports"]'), "Deleted Reports menu link");
      w.location.hash = "#/deletedreports";
      await new Promise((res) => setTimeout(res, 250));
      assert.ok(d.body.textContent.includes("INV-1047"), "deleted invoice in Deleted Reports");
      assert.ok(d.body.textContent.includes("Deleted Invoice Amount"), "deleted invoice total");
      assert.ok(d.body.textContent.includes("Print PDF (A4)"), "deleted report A4 print");
      assert.ok(d.body.textContent.includes("POS Print (80mm)"), "deleted report POS print");
      assert.deepStrictEqual(errors, []);
    } finally { dom.window.close(); }
  });

test("stock report live scenario: real Sale, Manual 0, Stock Left",
  { skip: !JSDOM && "jsdom not installed" }, async () => {
    const boot = JSON.parse(JSON.stringify(BOOTSTRAP));
    boot.branches = [{ id: 1, name: "Main Branch", status: "active" },
      { id: 2, name: "Konabar Branch", status: "active" },
      { id: 3, name: "Polli bydut Branch", status: "active" }];
    boot.user.branches = boot.branches;
    const P = (id, name, group, stock, buy, sell) => ({ id, name,
      barcode: "BC" + id, group_name: group, unit: "Pcs",
      buy_price: buy, sell_price: sell, alert_qty: 5,
      stock: stock.map(([b, q]) => ({ branch_id: b, qty: q,
        reserved_qty: 0, discount: 0 })) });
    boot.products = [
      P(1, "Gorur Mangsho", "Meat", [[1, 46.8]], 600, 750),
      P(2, "Ace", "Grocery", [[1, 26], [2, 20]], 20, 30),
      P(3, "Roll", "Grocery", [[1, 304]], 25, 50),
      P(4, "Volt Battery", "Grocery", [[1, 79]], 15, 25),
      P(5, "Water", "Grocery", [[1, 206]], 9.5, 20),
      P(6, "Murgi", "Meat", [[1, 50]], 90, 150),
      P(7, "op", "Grocery", [[1, 30]], 10, 30),
      P(8, "Super Glue", "Grocery", [[1, 330]], 15, 55)];
    boot.product_groups = [];
    const inv = (id, items) => ({ id, branch_id: 1,
      invoice_no: "INV-" + id, sale_date: TODAY,
      customer_name: "Walk-in Customer", status: "completed",
      subtotal: 0, total_bill: 0, payment: 0, due: 0, total_due: 0,
      items: items.map(([pid, name, qty]) => ({ product_id: pid,
        product_name: name, price: 1, rate: 1, qty })) });
    boot.invoices = [inv(1055, [[3, "join roll", 1], [2, "Ace", 2]]),
      inv(1056, [[1, "Gorur Mangsho", 3.2]]),
      inv(1057, [[4, "Volt Battery", 1], [5, "Water", 2], [5, "Water", 1]]),
      inv(1058, [[5, "Water", 2]])];
    boot.purchases = []; boot.damages = [];
    // Older-backend totals shape: sale_items WITHOUT gross_qty
    // (qty is net of returned_qty) — Sale must still be real gross.
    boot.totals = { sales: [], returns: [], exchanges: [], purchases: [],
      expenses: [], collections: [], supplier_payments: [], damages: [],
      sale_items: [[1, "Gorur Mangsho", 3.2, 0], [2, "Ace", 2, 0],
        [3, "Roll", 1, 0], [4, "Volt Battery", 1, 0],
        [5, "Water", 4, 1]].map(([pid, name, qty, rtn]) =>
        ({ date: TODAY, branch_id: 1, product_id: pid, product: name,
          code: "BC" + pid, group_name: "Grocery", qty,
          returned_qty: rtn, net_qty: qty, line_net: 0, buy_total: 0 })),
      return_items: [],
      purchase_items: [[1, "Gorur Mangsho", 50], [6, "Murgi", 50],
        [7, "op", 30], [4, "Volt Battery", 80], [5, "Water", 210]]
        .map(([pid, name, qty]) => ({ date: TODAY, branch_id: 1,
          product_id: pid, product: name, code: "BC" + pid,
          supplier_id: 1, supplier: "Test Supplier",
          warehouse_id: null, qty, returned_qty: 0,
          buy_total: 0, sell_total: 0 })),
      purchase_return_items: [],
      exchange_items: [
        { date: TODAY, invoice_date: TODAY, branch_id: 1, product_id: 5,
          product: "Water", kind: "returned", qty: 1 },
        { date: TODAY, invoice_date: TODAY, branch_id: 1, product_id: 5,
          product: "Water", kind: "new", qty: 1 }],
      stock_movements: [], cash: [], advance_bookings: [],
      customer_due: [], supplier_due: [], deleted_invoices: [] };
    const { dom, errors } = await load("loggedin", boot);
    const w = dom.window, d = w.document;
    try {
      w.location.hash = "#/stock";
      await new Promise((res) => setTimeout(res, 400));
      const heads = [...d.querySelectorAll("main thead th")]
        .map((x) => x.textContent.replace(/\s+/g, " ").trim());
      assert.ok(heads.includes("Stock Left"), "Stock Left header: " + heads);
      assert.ok(!heads.includes("Closing"), "no Closing header");
      const row = (name) => [...d.querySelectorAll("main tbody tr")]
        .find((tr) => tr.textContent.includes(name));
      const cells = (name) => [...row(name).querySelectorAll("td")]
        .map((x) => x.textContent.replace(/\s+/g, " ").trim());
      // Opening,Purchase,PReturn,Sale,Return,TIn,TOut,Manual,Damage,StockLeft
      assert.deepStrictEqual(cells("Gorur Mangsho").slice(4, 14),
        ["0", "50", "0", "3.2", "0", "0", "0", "0", "0", "46.8"],
        "Gorur sale in Sale column, Manual 0");
      assert.equal(cells("Ace")[7], "2", "Ace Sale 2");
      assert.equal(cells("Ace")[4], "48", "Ace Opening 48");
      assert.equal(cells("Roll")[7], "1", "Roll Sale 1");
      assert.equal(cells("Volt Battery")[7], "1", "Volt Sale 1");
      assert.deepStrictEqual(cells("Water").slice(4, 14),
        ["0", "210", "0", "5", "1", "0", "0", "0", "0", "206"],
        "Water Sale 5 Return 1 Manual 0 Stock Left 206");
      assert.ok(cells("Gorur Mangsho").some((c) => /^0\s*Stock out$/.test(c)),
        "zero branch shows 0 Stock out consistently");
      const foot = [...d.querySelectorAll("main tfoot td")]
        .map((x) => x.textContent.replace(/\s+/g, " ").trim());
      // Total row: Opening 683 Purchase 420 Sale 12.2 Return 1
      // Manual 0 Stock Left 1,091.8 (683+420-12.2+1=1091.8)
      assert.deepStrictEqual(foot.slice(4, 14),
        ["683", "420", "0", "12.2", "1", "0", "0", "0", "0", "1,091.8"],
        "footer equation/totals sync: " + foot.join("|"));
      const catOpts = [...d.querySelectorAll("main .catsearch-item")]
        .map((o) => o.textContent.trim());
      assert.ok(catOpts.includes("Meat") && catOpts.includes("Grocery"),
        "category filter options from products: " + catOpts.join(","));
      assert.deepStrictEqual(errors, []);
    } finally { dom.window.close(); }
  });
