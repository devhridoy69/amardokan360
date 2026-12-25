'use strict';
/* Due pay selected-invoice + cross-branch block + F9 print permission.
   Selected invoice must clear THAT invoice (not oldest); a branch user
   must not settle another branch's due; F9 without print permission
   saves the sale and only blocks printing with a popup. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

// In-memory DB stub for allocations.js
function loadAllocations(state) {
  const fakeDb = {
    q: async (sql, params) => {
      if (sql.includes('INSERT INTO money_allocations')) {
        state.allocs.push(params); return { insertId: state.allocs.length };
      }
      if (sql.includes('UPDATE invoices SET payment=payment+?')) {
        const inv = state.invoices.find(i => i.id === params[2]);
        inv.payment += params[0]; inv.due -= params[1]; return {};
      }
      if (sql.includes('UPDATE customers SET opening_due=opening_due-?')) {
        state.customer.opening_due -= params[0]; return {};
      }
      if (sql.includes('FROM invoices WHERE customer_id=?')) {
        const branchId = sql.includes('AND branch_id=?') ? params[2] : null;
        return state.invoices.filter(i => i.customer_id === params[0]
          && i.status === 'completed' && i.due > 0 && i.id !== params[1]
          && (!branchId || i.branch_id === branchId))
          .sort((a, b) => a.id - b.id)
          .map(i => ({ id: i.id, due: i.due }));
      }
      throw new Error('unexpected q: ' + sql);
    },
    one: async (sql, params) => {
      if (sql.includes('FROM customers WHERE id=?')) return state.customer;
      if (sql.includes('FROM invoices WHERE id=?'))
        return state.invoices.find(i => i.id === params[0]) || null;
      if (sql.includes('SUM(due)')) {
        const d = state.invoices.filter(i => i.customer_id === params[0]
          && i.branch_id === params[1] && i.status === 'completed')
          .reduce((a, i) => a + i.due, 0);
        return { d };
      }
      throw new Error('unexpected one: ' + sql);
    },
  };
  const origLoad = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === './db' && parent && parent.filename.endsWith('allocations.js'))
      return fakeDb;
    if (request === './helpers' && parent && parent.filename.endsWith('allocations.js'))
      return { bad: m => Object.assign(new Error(m), { status: 400 }) };
    return origLoad.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[require.resolve('../src/allocations')];
    return require('../src/allocations');
  } finally { Module._load = origLoad; }
}
function freshState() {
  return {
    customer: { id: 7, opening_due: 0, branch_id: null },
    invoices: [
      { id: 1, customer_id: 7, branch_id: 1, status: 'completed', payment: 0, due: 500 },
      { id: 2, customer_id: 7, branch_id: 1, status: 'completed', payment: 0, due: 300 },
      { id: 3, customer_id: 7, branch_id: 2, status: 'completed', payment: 0, due: 400 },
    ],
    allocs: [],
  };
}

test('selected invoice pay clears that invoice only, not oldest', async () => {
  const state = freshState();
  const { allocateCustomer } = loadAllocations(state);
  const out = await allocateCustomer({}, { customerId: 7, amountC: 30000,
    selectedInvoiceId: 2, branchId: 1, sourceType: 'collection', sourceId: 9 });
  assert.deepStrictEqual(out, [{ target_type: 'invoice', target_id: 2, amount: 300 }]);
  assert.strictEqual(state.invoices[0].due, 500, 'oldest invoice untouched');
  assert.strictEqual(state.invoices[1].due, 0, 'selected invoice cleared');
  assert.strictEqual(state.invoices[2].due, 400);
});

test('cross-branch selected invoice and unselected allocation are blocked/scoped', async () => {
  const state = freshState();
  const { allocateCustomer, customerBranchDueC } = loadAllocations(state);
  await assert.rejects(
    allocateCustomer({}, { customerId: 7, amountC: 10000,
      selectedInvoiceId: 3, branchId: 1, sourceType: 'collection', sourceId: 9 }),
    /belongs to another branch/);
  assert.strictEqual(await customerBranchDueC({}, 7, 1), 80000,
    'branch cap excludes other branch due');
  const out = await allocateCustomer({}, { customerId: 7, amountC: 80000,
    branchId: 1, sourceType: 'collection', sourceId: 10 });
  assert.deepStrictEqual(out.map(a => a.target_id), [1, 2]);
  assert.strictEqual(state.invoices[2].due, 400, 'other branch due not settled');
});

test('routes enforce party branch + selected branch + branch cap', () => {
  const sales = read('backend/src/routes/sales.js');
  const accounts = read('backend/src/routes/accounts.js');
  assert.match(sales, /assertEntityBranch\(req,cust\.branch_id,'Customer'\)/);
  assert.match(sales, /assertEntityBranch\(req,custRow\.branch_id,'Customer'\)/);
  assert.match(sales, /Selected invoice belongs to another branch/);
  assert.match(sales, /customerBranchDueC\(conn,customerId,branchId\)/);
  assert.match(accounts, /assertEntityBranch\(req,s\.branch_id,'Supplier'\)/);
  assert.match(accounts, /Selected purchase belongs to another branch/);
  assert.match(accounts, /supplierBranchDueC\(conn,supplierId,branchId\)/);
});

test('Customer Due Pay sends selected invoice_id through sync queue', () => {
  const html = read('index.html');
  const api = read('frontend/public/api-client.js');
  assert.match(html, /name="invoice_id"/);
  assert.match(html, /Total Due \(oldest first\)/);
  assert.match(html, /Amount is more than selected invoice due/);
  assert.match(api, /invoice_id: \/\^\\d\+\$\/\.test\(String\(selInv \|\| row\.invoiceId/);
  assert.strictEqual(html, read('frontend/public/app.html'));
});

test('F9 without print permission saves, print blocked popup only', () => {
  const html = read('index.html');
  const api = read('frontend/public/api-client.js');
  assert.doesNotMatch(html,
    /if\(\(mode==="print"\|\|mode==="printpos"\)&&!can\(_lr,"print"\)\)return denyPerm/);
  assert.match(html, /var _printBlocked=_printWanted&&!_canPrint/);
  assert.match(html, /saved — print blocked/);
  assert.match(html, /was saved successfully\. Printing is blocked/);
  assert.match(api, /printBlockedPopup\(printBlocked\.kind/);
});
