// Preview mode: in-browser demo data, used ONLY when the backend is
// unreachable (e.g. the single-file preview opened without a server).
// When the real API answers, real auth/data are used and this never runs.
const DATA_KEY = 'amardokan360-preview-data-v1';

export const PREVIEW_USER = {
  id: 1, username: 'admin', full_name: 'Owner Admin', role: 'admin', branch_id: null,
};
export const PREVIEW_CREDENTIALS = { username: 'admin', password: 'admin123' };

function seed() {
  const now = new Date();
  const at = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).toISOString();
  return {
    branches: [
      { id: 1, name: 'Branch 1', address: 'Demo Market, Dhaka', mobile: '01XXX-400001', status: 'active' },
      { id: 2, name: 'Branch 2', address: 'Demo Road, Gazipur', mobile: '01XXX-400002', status: 'active' },
      { id: 3, name: 'Branch 3', address: 'Demo Bazar, Kaliakoir', mobile: '01XXX-400003', status: 'active' },
    ],
    users: [
      { id: 1, username: 'admin', full_name: 'Owner Admin', role: 'admin', branch_id: null, branch_name: null, status: 'active' },
      { id: 2, username: 'manager1', full_name: 'Demo Manager', role: 'manager', branch_id: 1, branch_name: 'Branch 1', status: 'active' },
      { id: 3, username: 'staff1', full_name: 'Demo Staff', role: 'staff', branch_id: 2, branch_name: 'Branch 2', status: 'active' },
    ],
    products: [
      { id: 1, name: 'Pran Chips', barcode: '1006', group_name: 'Snacks', buy_price: 7, sell_price: 10 },
      { id: 2, name: 'Rice 5kg', barcode: '1001', group_name: 'Grocery', buy_price: 320, sell_price: 380 },
      { id: 3, name: 'Soybean Oil 1L', barcode: '1002', group_name: 'Grocery', buy_price: 165, sell_price: 190 },
      { id: 4, name: 'Sugar 1kg', barcode: '1003', group_name: 'Grocery', buy_price: 115, sell_price: 135 },
      { id: 5, name: 'Milk Powder 400g', barcode: '1004', group_name: 'Dairy', buy_price: 380, sell_price: 450 },
      { id: 6, name: 'Tea Leaf 200g', barcode: '1005', group_name: 'Grocery', buy_price: 95, sell_price: 120 },
    ],
    stock: [
      [1, 1, 100, 2], [2, 1, 80, 2], [3, 1, 60, 2],
      [1, 2, 40, 0], [2, 2, 35, 10], [3, 2, 20, 0],
      [1, 3, 50, 5], [2, 3, 45, 5], [3, 3, 30, 0],
      [1, 4, 60, 0], [2, 4, 55, 0], [3, 4, 40, 5],
      [1, 5, 25, 20], [2, 5, 20, 20], [3, 5, 15, 0],
      [1, 6, 70, 0], [2, 6, 65, 5], [3, 6, 50, 0],
    ].map(([branch_id, product_id, qty, discount]) => ({ branch_id, product_id, qty, discount })),
    customers: [
      { id: 1, name: 'Walking Customer', mobile: '', address: '', points: 0 },
      { id: 2, name: 'Demo Customer', mobile: '01XXX-500001', address: 'Demo Market, Dhaka', points: 120 },
      { id: 3, name: 'Regular Customer', mobile: '01XXX-500002', address: 'Demo Road, Gazipur', points: 45 },
    ],
    invoices: [
      {
        id: 1, invoice_no: 'INV-1001', branch_id: 1, branch_name: 'Branch 1', status: 'completed',
        customer_id: 2, customer_name: 'Demo Customer', customer_mobile: '01XXX-500001',
        customer_address: 'Demo Market, Dhaka', subtotal: 760, discount: 0, vat: 0, transport: 0,
        total_bill: 760, payment: 760, receive: 800, change_amount: 40, due: 0, previous_due: 0,
        total_due: 0, points_used: 0, points_earned: 7, customer_points: 120,
        account: 'cash', payment_method: 'Cash', created_at: at(10, 15),
        items: [{ product_id: 2, name: 'Rice 5kg', rate: 380, discount: 0, price: 380, qty: 2, description: '' }],
      },
      {
        id: 2, invoice_no: 'INV-1002', branch_id: 2, branch_name: 'Branch 2', status: 'completed',
        customer_id: null, customer_name: 'walking', customer_mobile: '', customer_address: '',
        subtotal: 370, discount: 10, vat: 0, transport: 0, total_bill: 360, payment: 360,
        receive: 360, change_amount: 0, due: 0, previous_due: 0, total_due: 0,
        points_used: 0, points_earned: 3, customer_points: 3,
        account: 'cash', payment_method: 'COD', created_at: at(11, 40),
        items: [
          { product_id: 3, name: 'Soybean Oil 1L', rate: 190, discount: 5, price: 185, qty: 2, description: '' },
        ],
      },
    ],
    nextInvoiceId: 1003,
    nextIds: { branch: 4, user: 4, product: 7, customer: 4 },
  };
}

function load() {
  try {
    const raw = localStorage.getItem(DATA_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* reseed */ }
  const data = seed();
  save(data);
  return data;
}
function save(data) {
  try { localStorage.setItem(DATA_KEY, JSON.stringify(data)); } catch { /* ignore */ }
}

const num = (v) => Number(v || 0);
const fail = (status, message) => { throw { status, message }; };

function productWithStock(db, p) {
  return {
    ...p,
    stock: db.stock.filter((s) => s.product_id === p.id)
      .map((s) => ({ branch_id: s.branch_id, qty: s.qty, discount: s.discount })),
  };
}
function previousDue(db, customerId) {
  return db.invoices
    .filter((i) => i.customer_id === customerId && i.status === 'completed')
    .reduce((s, i) => s + num(i.due), 0);
}
function customerView(db, c) {
  return { ...c, previous_due: previousDue(db, c.id) };
}

export async function previewApi(path, options = {}) {
  const db = load();
  const [pathname, query] = path.split('?');
  const q = new URLSearchParams(query || '');
  const method = (options.method || 'GET').toUpperCase();
  const body = options.body || {};
  const done = (result) => { save(db); return result; };

  if (pathname === '/api/branches' && method === 'GET') return { branches: db.branches };
  if (pathname === '/api/branches' && method === 'POST') {
    const branch = { id: db.nextIds.branch++, status: 'active', ...body };
    db.branches.push(branch);
    return done({ branch });
  }
  let m = pathname.match(/^\/api\/branches\/(\d+)$/);
  if (m && method === 'DELETE') {
    db.branches = db.branches.filter((b) => b.id !== Number(m[1]));
    return done({ ok: true });
  }

  if (pathname === '/api/dashboard') {
    const branchId = q.get('branch_id') ? Number(q.get('branch_id')) : null;
    const today = new Date().toDateString();
    const doneInvoices = db.invoices.filter((i) => i.status === 'completed'
      && new Date(i.created_at).toDateString() === today
      && (!branchId || i.branch_id === branchId));
    const sales = doneInvoices.reduce((s, i) => s + num(i.total_bill), 0);
    const received = doneInvoices.reduce((s, i) => s + num(i.payment), 0);
    const expenses = 450;
    const stockRows = db.stock.filter((s) => !branchId || s.branch_id === branchId);
    return {
      today: {
        sales, received, expenses, balance: received - expenses,
        invoices: doneInvoices.length,
        due: doneInvoices.reduce((s, i) => s + num(i.due), 0),
      },
      stock: {
        qty: stockRows.reduce((s, r) => s + r.qty, 0),
        value: stockRows.reduce((s, r) => {
          const p = db.products.find((x) => x.id === r.product_id);
          return s + r.qty * num(p?.buy_price);
        }, 0),
      },
      branches: db.branches.map((b) => {
        const rows = db.invoices.filter((i) => i.status === 'completed' && i.branch_id === b.id
          && new Date(i.created_at).toDateString() === today);
        return {
          id: b.id, name: b.name,
          today_sales: rows.reduce((s, i) => s + num(i.total_bill), 0),
          today_invoices: rows.length,
        };
      }),
    };
  }

  if (pathname === '/api/products' && method === 'GET') {
    const search = (q.get('search') || '').toLowerCase();
    const products = db.products
      .filter((p) => !search || p.name.toLowerCase().includes(search) || p.barcode.includes(search))
      .map((p) => productWithStock(db, p));
    return { products };
  }
  if (pathname === '/api/products' && method === 'POST') {
    if (db.products.some((p) => p.barcode === body.barcode)) fail(400, 'This barcode already exists');
    const product = {
      id: db.nextIds.product++, name: body.name, barcode: body.barcode,
      group_name: body.group_name || 'General',
      buy_price: num(body.buy_price), sell_price: num(body.sell_price),
    };
    db.products.push(product);
    for (const s of body.stocks || []) {
      db.stock.push({ branch_id: s.branch_id, product_id: product.id, qty: num(s.qty), discount: num(s.discount) });
    }
    return done({ product: productWithStock(db, product) });
  }
  m = pathname.match(/^\/api\/products\/barcode\/(.+)$/);
  if (m) {
    const code = decodeURIComponent(m[1]);
    const branchId = Number(q.get('branch_id'));
    const p = db.products.find((x) => x.barcode === code);
    if (!p) fail(404, 'Product not found');
    const s = db.stock.find((x) => x.product_id === p.id && x.branch_id === branchId);
    return { product: { ...p, branch_qty: s?.qty || 0, branch_discount: s?.discount || 0 } };
  }

  if (pathname === '/api/customers' && method === 'GET') {
    const search = (q.get('search') || '').toLowerCase();
    return {
      customers: db.customers
        .filter((c) => !search || c.name.toLowerCase().includes(search) || (c.mobile || '').includes(search))
        .map((c) => customerView(db, c)),
    };
  }
  m = pathname.match(/^\/api\/customers\/(\d+)$/);
  if (m) {
    const c = db.customers.find((x) => x.id === Number(m[1]));
    if (!c) fail(404, 'Customer not found');
    return { customer: customerView(db, c) };
  }

  if (pathname === '/api/sales/next-invoice') {
    return { next_invoice_no: `INV-${db.nextInvoiceId}` };
  }

  if (pathname === '/api/sales' && method === 'POST') {
    const branchId = Number(body.branch_id);
    const branch = db.branches.find((b) => b.id === branchId);
    const isDraft = body.status === 'draft';
    const items = (body.items || []).map((line) => {
      const p = db.products.find((x) => x.id === line.product_id);
      if (!p) fail(400, 'Product not found');
      const s = db.stock.find((x) => x.product_id === p.id && x.branch_id === branchId);
      const qty = num(line.qty);
      if (!isDraft && qty > (s?.qty || 0)) fail(400, `Not enough stock for ${p.name}`);
      const discount = num(s?.discount);
      return {
        product_id: p.id, name: p.name, rate: num(p.sell_price), discount,
        price: Math.max(0, num(p.sell_price) - discount), qty,
        description: line.description || '',
      };
    });
    if (!isDraft) {
      for (const line of items) {
        const s = db.stock.find((x) => x.product_id === line.product_id && x.branch_id === branchId);
        if (s) s.qty -= line.qty;
      }
    }
    const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
    const discount = body.discount_unit === '%'
      ? (subtotal * num(body.discount_value)) / 100 : num(body.discount_value);
    const transport = body.transport_unit === '%'
      ? (subtotal * num(body.transport_value)) / 100 : num(body.transport_value);
    const vat = (Math.max(0, subtotal - discount) * num(body.vat_percent)) / 100;
    const customer = body.customer_id
      ? db.customers.find((c) => c.id === Number(body.customer_id)) : null;
    const pointsUsed = isDraft ? 0 : Math.min(num(body.points_used), num(customer?.points));
    const totalBill = Math.max(0, subtotal - discount + transport + vat - pointsUsed);
    const payment = num(body.payment);
    const due = Math.max(0, totalBill - payment);
    const prevDue = customer ? previousDue(db, customer.id) : 0;
    const pointsEarned = isDraft ? 0 : Math.floor(totalBill / 100);
    if (customer && !isDraft) customer.points = num(customer.points) - pointsUsed + pointsEarned;
    const invoice = {
      id: db.invoices.length + 1,
      invoice_no: `INV-${db.nextInvoiceId++}`,
      branch_id: branchId, branch_name: branch?.name || '',
      status: isDraft ? 'draft' : 'completed',
      customer_id: customer?.id || null,
      customer_name: body.customer_name || 'Walking Customer',
      customer_mobile: body.customer_mobile || '',
      customer_address: body.customer_address || '',
      subtotal, discount, vat, transport, total_bill: totalBill, payment,
      receive: num(body.receive), change_amount: Math.max(0, num(body.receive) - payment),
      due, previous_due: prevDue, total_due: prevDue + due,
      points_used: pointsUsed, points_earned: pointsEarned,
      customer_points: customer ? customer.points : pointsEarned,
      account: body.account || 'cash', payment_method: body.payment_method || 'Cash',
      customer_note: body.customer_note || '',
      due_collection_date: body.due_collection_date || null,
      sale_date: body.sale_date || null,
      created_at: new Date().toISOString(),
      items,
    };
    db.invoices.unshift(invoice);
    return done({ invoice });
  }

  if (pathname === '/api/invoices' && method === 'GET') {
    const branchId = q.get('branch_id') ? Number(q.get('branch_id')) : null;
    const status = q.get('status');
    return {
      invoices: db.invoices.filter((i) => (!branchId || i.branch_id === branchId)
        && (!status || i.status === status)),
    };
  }
  m = pathname.match(/^\/api\/invoices\/(\d+)$/);
  if (m) {
    const invoice = db.invoices.find((i) => i.id === Number(m[1]));
    if (!invoice) fail(404, 'Invoice not found');
    return { invoice };
  }

  if (pathname === '/api/users' && method === 'GET') return { users: db.users };
  if (pathname === '/api/users' && method === 'POST') {
    if (db.users.some((u) => u.username === body.username)) fail(400, 'Username already exists');
    const branch = db.branches.find((b) => b.id === Number(body.branch_id));
    const user = {
      id: db.nextIds.user++, username: body.username, full_name: body.full_name,
      role: body.role, branch_id: body.role === 'admin' ? null : Number(body.branch_id),
      branch_name: branch?.name || null, status: 'active',
    };
    db.users.push(user);
    return done({ user });
  }
  m = pathname.match(/^\/api\/users\/(\d+)$/);
  if (m && method === 'DELETE') {
    db.users = db.users.filter((u) => u.id !== Number(m[1]));
    return done({ ok: true });
  }

  fail(404, 'Not available in preview mode');
}
