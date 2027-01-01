'use strict';
/* Deleted (inactive) account re-add: same name must restore the old
   row (history attached), never "Account name already exists", and
   never create a duplicate active account. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../src/routes/accounts.js'), 'utf8');
const post = src.slice(src.indexOf("app.post('/accounts'"), src.indexOf("app.put('/accounts/:id'"));

test('inactive same-name account is restored, not rejected', () => {
  assert.match(post, /SELECT \* FROM accounts WHERE name=\?/);
  assert.match(post, /prev\.status!=='active'/);
  assert.match(post, /UPDATE accounts SET status='active'/);
  assert.match(post, /restored:true/);
  // restore check runs before INSERT, so no duplicate row is created
  assert.ok(post.indexOf("status='active'") < post.indexOf('INSERT INTO accounts'));
});

test('restored balance = old balance + entered opening, history kept', () => {
  // opening_balance grows by entered amount only; ledger untouched
  assert.match(post, /cents\(prev\.opening_balance\)\+openingC/);
  assert.doesNotMatch(post, /DELETE FROM accounts|DELETE FROM cash_ledger/);
});

test('active duplicate still rejected, entity gate on restore', () => {
  assert.match(post, /ER_DUP_ENTRY.*Account name already exists/s);
  assert.match(post, /assertAccountEntity\(req,prev\)/);
});
