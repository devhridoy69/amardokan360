'use strict';
const test=require('node:test');const assert=require('node:assert');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appHtml=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
const reports=fs.readFileSync(path.join(root,'backend/src/routes/reports.js'),'utf8');
test('Sales Report column hide/show selector, exports sync, per-user save',()=>{
 assert.strictEqual(html,appHtml);
 // enabled on the Sales Report config
 assert.ok(html.includes('printOpts:true,colSelect:true,'));
 // selector UI: tick = visible, Show All reset
 assert.ok(html.includes('function colSelHtml(route,allCols,hidden)'));
 assert.ok(html.includes('App.toggleReportCol('));
 assert.ok(html.includes('Show All Columns'));
 assert.ok(html.includes('At least one column must stay visible'));
 // hidden columns filtered before LAST_REPORT/regTable are built,
 // so preview/PDF/POS/Excel/Copy all exclude them and the footer
 // totals stay under their visible columns
 const rr=html.slice(html.indexOf('function renderReport(route){'));
 const hideAt=rr.indexOf('if(c.colSelect){LAST_ALL_COLS[route]=_allCols;');
 const regAt=rr.indexOf('regTable(route,cols,');
 const lastAt=rr.indexOf('LAST_REPORT[route]={cols:cols');
 assert.ok(hideAt>0&&hideAt<regAt&&hideAt<lastAt,
  'column filter runs before export/print data is registered');
 assert.ok(html.includes('data.footer=data.footer.filter'));
 assert.ok(html.includes('data.raw=data.raw.map'));
 // preference: per-user localStorage + server preferences sync
 assert.ok(html.includes('"ad360-colhide-"+(S.currentUserId||"")+"-"+route'));
 assert.ok(html.includes('AD360.syncPreferences()'));
 assert.ok(api.includes('reportCols: window.REPORT_COL_HIDDEN || {}'));
 assert.ok(api.includes('window.REPORT_COL_HIDDEN = pref.reportCols'));
 // backend stores only sanitized route -> column-name lists
 assert.ok(reports.includes('pref.reportCols=rc;'));
 assert.ok(reports.includes("x.length<=60"));
});
