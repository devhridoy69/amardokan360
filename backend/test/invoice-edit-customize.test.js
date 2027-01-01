const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'frontend/public/app.html'), 'utf8');
const apiClient = fs.readFileSync(path.join(root, 'frontend/public/api-client.js'), 'utf8');

function loadReceipt() {
  const seg1 = html.slice(html.indexOf('var RCPT_BLOCK_DEFS'),
    html.indexOf('function renderInvoiceEdit'));
  const seg2 = html.slice(html.indexOf('function posHtml'),
    html.indexOf('/* A4 document footer'));
  const ctx = {
    S: { business: { name: 'Lokman Super Shop', mobile: '01740717154', paperSize: '80mm' },
         customers: [], products: [], invoices: [], invoiceTemplate: null },
    esc: v => String(v == null ? '' : v),
    num: v => String(Math.round((+v || 0) * 100) / 100),
    shopById: () => ({ name: 'Main Branch' }),
    shopName: () => 'Main Branch',
    visibleShops: () => [{ id: '1' }],
    operatingShopId: () => '1',
    currentUser: () => ({ name: 'AmarDokan360' }),
    expireLoyaltyPoints: () => {},
    pointsForBill: () => 0,
    today: () => '2027-01-02',
    fmtDate: s => s,
    fmtTime12: (v) => {
      const m = String(v || '').match(/(\d{1,2}):(\d{2}):(\d{2})/);
      if (!m) return '';
      const h = +m[1] % 24;
      return String(h % 12 || 12).padStart(2, '0') + ':' + m[2] + ':' + m[3] + ' ' + (h < 12 ? 'AM' : 'PM');
    },
    customLogo: () => '',
    barsHtml: code => '<svg data-code="' + code + '"></svg>',
  };
  vm.createContext(ctx);
  vm.runInContext(seg1 + '\n' + seg2 +
    '\n;({rcptNormalize, rcptFactoryTemplate, posHtml, invoiceEditSample})', ctx);
  // runInContext returns last expression only via completion value trick:
  return vm.runInContext('({rcptNormalize, rcptFactoryTemplate, posHtml, invoiceEditSample})', ctx);
}

const sampleInvoice = {
  no: 'INV-1089', id: 1089, shopId: '1', customer: 'Walk-in Customer',
  contact: '', address: '', user: 'AmarDokan360',
  date: '2026-12-25', time: '04:28:49 PM', createdAt: '2026-12-25 16:28:49',
  items: [{ name: 'Ace', price: 70, sell: 80, discAmt: 10, qty: 1 }],
  lineTotal: 90, discount: 0, vat: 0, transport: 0, prevDue: 0,
  totalBill: 90, payment: 90, due: 0, totalDue: 0, receive: 90, change: 0,
  pointEarned: 0, totalPoint: 0,
};

test('Invoice Edit customize defaults + clamps survive normalize (save/load)', () => {
  const { rcptNormalize, rcptFactoryTemplate } = loadReceipt();
  const d = rcptFactoryTemplate();
  assert.equal(d.options.layout.border, 100);
  assert.equal(d.options.columnStyles.name.width, 22);
  assert.equal(d.options.rowStyles.totalBill.bold, true);
  assert.equal(d.blocks[0].padding, 100);
  const t = rcptNormalize({ options: {
    layout: { border: 999, cellPadY: -5, rowHeight: 150, lineHeight: 160 },
    columnStyles: { name: { width: 40, size: 130, bold: false, align: 'center', padding: 150 },
                    rate: { width: 1, size: 999, align: 'bogus' } },
    rowStyles: { totalBill: { size: 140, bold: false, align: 'right', height: 160, spacing: 50, padding: 120 } },
  }, blocks: [{ id: 'items', show: true, scale: 120, bold: false, align: 'center',
                padding: 150, spacing: 50, border: 200, rowHeight: 130 }] });
  assert.equal(t.options.layout.border, 300);
  assert.equal(t.options.layout.cellPadY, 0);
  assert.equal(t.options.layout.rowHeight, 150);
  assert.equal(t.options.columnStyles.name.width, 40);
  assert.equal(t.options.columnStyles.name.bold, false);
  assert.equal(t.options.columnStyles.name.align, 'center');
  assert.equal(t.options.columnStyles.rate.width, 3);
  assert.equal(t.options.columnStyles.rate.size, 220);
  assert.equal(t.options.columnStyles.rate.align, 'left');
  assert.equal(t.options.rowStyles.totalBill.size, 140);
  assert.equal(t.options.rowStyles.totalBill.bold, false);
  const items = t.blocks.find(b => b.id === 'items');
  assert.equal(items.border, 200);
  assert.equal(items.rowHeight, 130);
  // JSON round-trip = DB save/load shape
  const again = rcptNormalize(JSON.parse(JSON.stringify(t)));
  assert.equal(again.options.columnStyles.name.width, 40);
  assert.equal(again.options.rowStyles.totalBill.height, 160);
});

test('POS print applies column/row/section/layout styles + saved date/time', () => {
  const { rcptNormalize, posHtml } = loadReceipt();
  const tpl = rcptNormalize({ options: {
    layout: { border: 200, cellPadY: 150, cellPadX: 50, rowHeight: 120, sectionSpacing: 50, lineHeight: 150 },
    columnStyles: { name: { width: 44, size: 130, bold: false, align: 'center', padding: 150 } },
    rowStyles: { totalBill: { size: 140, bold: false, align: 'right', height: 160, spacing: 50, padding: 120 },
                 metaCustomer: { size: 120 } },
  }, blocks: [{ id: 'items', show: true, scale: 100, bold: true, align: 'left',
                padding: 100, spacing: 100, border: 200, rowHeight: 100 }] });
  const out = posHtml(sampleInvoice, tpl, '80mm', 'fluid');
  assert.match(out, /04:28:49 PM/);           // saved time, not current
  assert.match(out, /25\. 12\. 2026/);        // saved date
  assert.match(out, /--rcpt-bw:0\.36vw/);     // border thickness 200%
  assert.match(out, /text-align:center/);     // column align
  assert.match(out, /font-weight:400/);       // thin (bold off)
  // name column widened: normalized width > default share
  const col = out.match(/<col style="width:([\d.]+)%">/);
  assert.ok(col && +col[1] > 30, 'name column width applied: ' + (col && col[1]));
});

test('Invoice Edit UI exposes every customize control', () => {
  for (const p of ['options.layout.border', 'options.layout.cellPadY', 'options.layout.cellPadX',
    'options.layout.rowHeight', 'options.layout.sectionSpacing', 'options.layout.lineHeight',
    'options.columnStyles.', 'options.rowStyles.',
    'Column Style: Width, Text Size, Bold/Thin, Align, Padding',
    'Row Style: Text Size, Height, Bold/Thin, Align, Spacing, Padding',
    'Border Thickness %', 'Row Height %', 'Text Size %', 'Width %', 'Padding %', 'Spacing %'])
    assert.ok(html.includes(p), p);
  assert.match(html, /block\."\+b\.id\+"\.padding/);
  assert.match(html, /block\."\+b\.id\+"\.border/);
  assert.match(html, /block\."\+b\.id\+"\.rowHeight/);
});

test('Saved invoice date/time: api mapping, A4 stamp, edit preserves time', () => {
  assert.match(apiClient, /time: fmtDhakaTime12\(r\.created_at\)/);
  assert.match(html, /r\.time\|\|fmtTime12\(r\.createdAt,true\)/);
  assert.ok(!html.includes("esc(r.time||fmtTime12(new Date(),true))"),
    'POS reprint must not fall back to current time');
  assert.match(html, /bizHead\(\(pur\?"Purchase Invoice — ":"Invoice — "\)\+shopName\(r\.shopId\),null,false,\{date:r\.date,time:savedTime\}\)/);
  assert.match(html, /time:\(d\.editId&&rec\.time\)\?rec\.time:fmtTime12\(new Date\(\),true\)/);
  assert.equal(html, app);
});
