"use strict";
// POS Draft Sales must persist on server DB: hard refresh / relogin /
// another device reloads count+list from bootstrap; resume/cancel stock.
const test=require("node:test"),assert=require("node:assert");
const fs=require("node:fs"),path=require("node:path");
const ROOT=path.join(__dirname,"..","..");
const api=fs.readFileSync(path.join(ROOT,"frontend/public/api-client.js"),"utf8");
const boot=fs.readFileSync(path.join(ROOT,"backend/src/routes/bootstrap.js"),"utf8");
const sales=fs.readFileSync(path.join(ROOT,"backend/src/routes/sales.js"),"utf8");
test("draft save posts to server, existing draft PUTs, id reconciled",()=>{
 assert.ok(api.includes('mode === "draft" && kind === "sale"'));
 assert.ok(api.includes('api("/api/sales"'));
 assert.ok(api.includes('api("/api/drafts/" + existingId'));
 assert.ok(api.includes('status: mode === "draft" ? "draft" : "completed"'));
 assert.ok(api.includes("rec.id = String(row.id)"));
 assert.ok(api.includes("refreshSoon(); // bootstrap reloads drafts"));
 // failure rolls local draft/stock back, English error, no fake saved
 assert.ok(api.includes('saveErrorPopup("Draft", e)'));
});
test("bootstrap reloads drafts branch/user scoped after refresh",()=>{
 assert.ok(boot.includes("P(view('draftlist')"));
 assert.ok(boot.includes("WHERE i.status='draft'"));
 assert.ok(boot.includes("u.role==='staff'"));
 assert.ok(api.includes("if (b.drafts) S.drafts = b.drafts.map"));
});
test("backend draft reserve, resume completes once, cancel releases",()=>{
 assert.ok(sales.includes("if(isDraft)await deductStock(conn,branchId,lines,1);"));
 assert.ok(sales.includes("adjustReserve(conn,resumeDraft.branch_id"));
 assert.ok(sales.includes("app.delete('/drafts/:id'"));
 assert.ok(sales.includes("app.get('/drafts'"));
});
