// Çalıştırma: npm test  (DB_PATH=':memory:' ile, gerçek veritabanına dokunmaz)
process.env.DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('./db');
const { simplifyDebts, getGroupSummary } = require('./balances');

let seq = 0;
const id = (p) => `${p}${++seq}`;

function makeGroup(names) {
  const groupId = id('g');
  db.prepare('INSERT INTO groups (id, name) VALUES (?, ?)').run(groupId, 'Test');
  const members = {};
  for (const n of names) {
    members[n] = id('m');
    db.prepare('INSERT INTO members (id, group_id, name) VALUES (?, ?, ?)').run(members[n], groupId, n);
  }
  return { groupId, members };
}

// shares: { isim: tutar }
function addExpense(groupId, payerId, amount, shares) {
  const expenseId = id('e');
  db.prepare('INSERT INTO expenses (id, group_id, payer_id, amount) VALUES (?, ?, ?, ?)').run(expenseId, groupId, payerId, amount);
  for (const [memberId, share] of Object.entries(shares)) {
    db.prepare('INSERT INTO expense_shares (id, expense_id, member_id, amount) VALUES (?, ?, ?, ?)').run(id('s'), expenseId, memberId, share);
  }
}

const fmt = (txs) => txs.map((t) => `${t.fromName}->${t.toName} ${t.amount}`).sort();

test('simplifyDebts: borçlar alacaklarla en az işlemle eşleşir', () => {
  const txs = simplifyDebts([
    { memberId: 'a', name: 'A', balance: 60 },
    { memberId: 'b', name: 'B', balance: -20 },
    { memberId: 'c', name: 'C', balance: -40 },
  ]);
  assert.deepEqual(fmt(txs), ['B->A 20', 'C->A 40']);
});

test('simplifyDebts: herkes ödeşmişse işlem yok', () => {
  assert.deepEqual(simplifyDebts([
    { memberId: 'a', name: 'A', balance: 0 },
    { memberId: 'b', name: 'B', balance: 0.004 },
  ]), []);
});

test('simplifyDebts: zincir borç tek işleme iner', () => {
  // A, B'ye 10; B, C'ye 10 borçlu -> net: A -10, B 0, C +10
  const txs = simplifyDebts([
    { memberId: 'a', name: 'A', balance: -10 },
    { memberId: 'b', name: 'B', balance: 0 },
    { memberId: 'c', name: 'C', balance: 10 },
  ]);
  assert.deepEqual(fmt(txs), ['A->C 10']);
});

test('getGroupSummary: bakiyeler sıfıra toplanır, kuruş farkı kaybolmaz', () => {
  const { groupId, members: m } = makeGroup(['Ali', 'Ayşe', 'Can']);
  addExpense(groupId, m.Ali, 100, { [m.Ali]: 33.33, [m.Ayşe]: 33.33, [m.Can]: 33.34 });
  addExpense(groupId, m.Ayşe, 30, { [m.Ayşe]: 15, [m.Can]: 15 });

  const { balances, transactions, detailedDebts } = getGroupSummary(groupId);
  const byName = Object.fromEntries(balances.map((b) => [b.name, b.balance]));
  assert.deepEqual(byName, { Ali: 66.67, Ayşe: -18.33, Can: -48.34 });

  const total = balances.reduce((s, b) => s + b.balance, 0);
  assert.ok(Math.abs(total) < 0.005);

  assert.deepEqual(fmt(transactions), ['Ayşe->Ali 18.33', 'Can->Ali 48.34']);
  assert.deepEqual(fmt(detailedDebts), ['Ayşe->Ali 33.33', 'Can->Ali 33.34', 'Can->Ayşe 15']);
});

test('getGroupSummary: karşılıklı borçlar ikili dökümde netleşir', () => {
  const { groupId, members: m } = makeGroup(['A', 'B']);
  addExpense(groupId, m.A, 50, { [m.A]: 25, [m.B]: 25 });
  addExpense(groupId, m.B, 20, { [m.A]: 10, [m.B]: 10 });

  const { transactions, detailedDebts } = getGroupSummary(groupId);
  assert.deepEqual(fmt(detailedDebts), ['B->A 15']);
  assert.deepEqual(fmt(transactions), ['B->A 15']);
});

test('getGroupSummary: harcaması olmayan grup boş döner', () => {
  const { groupId } = makeGroup(['X', 'Y']);
  const { balances, transactions, detailedDebts } = getGroupSummary(groupId);
  assert.equal(balances.length, 2);
  assert.deepEqual(transactions, []);
  assert.deepEqual(detailedDebts, []);
});
