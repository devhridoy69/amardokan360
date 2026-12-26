"use strict";
const test=require("node:test"),assert=require("node:assert");
const fs=require("node:fs"),path=require("node:path");
const ROOT=path.join(__dirname,"..","..");
const read=p=>fs.readFileSync(path.join(ROOT,p),"utf8");
const html=read("index.html");
test("quotation bill: More Features module, search/scan/cart/print/select POS",()=>{
 assert.equal(html,read("frontend/public/app.html"));
 for(const s of ["quotationbill","Quotation Bill","renderQuotationBill",
  "qtSearch","qtScan","qtSave","qtPrintHtml","qtSelectPos","Select to POS",
  "Save + A4 Print","Save + POS Print","Quotation List",
  "does not change stock, account, due or dashboard"])
  assert.ok(html.includes(s),s);
 assert.ok(html.includes('["Quotation Bill","quotationbill"]'));
 assert.ok(read("frontend/public/api-client.js").includes("S.quotations"));
});
test("quotation bill: backend permission, branch scope, no ledger/stock",()=>{
 const perm=read("backend/src/permissions.js");
 const mod=read("backend/src/routes/modules.js");
 const boot=read("backend/src/routes/bootstrap.js");
 assert.ok(perm.includes("quotationbill:'vcedp'"));
 assert.ok(mod.includes("requirePerm('quotationbill','create')"));
 assert.ok(mod.includes("requirePerm('quotationbill','view')"));
 assert.ok(mod.includes("resolveBranch(req,row.branch_id)"));
 assert.ok(mod.includes("cannot take price below Purchase Price"));
 const section=mod.slice(mod.indexOf("Quotation Bill (More Features"),
  mod.indexOf("Purchase Return list / print data"));
 assert.ok(!/cash_ledger|branch_stock|UPDATE products|INSERT INTO invoices/.test(section),
  "quotation must not touch ledger/stock/invoices");
 assert.ok(boot.includes("OPT('quotations',view('quotationbill')"));
 assert.ok(fs.existsSync(path.join(ROOT,
  "database/migrations/2026-12-26-quotation-bill.sql")));
});
