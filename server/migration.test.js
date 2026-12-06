// Eski (REAL "amount" sütunlu) veritabanının kuruşa doğru taşındığını doğrular.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

test('göç: REAL TL tutarları INTEGER kuruşa taşınır, veri kaybolmaz', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'circlepay-mig-'));
  const file = path.join(dir, 'old.sqlite');

  // Eski şema (ilk sürümdeki gibi)
  const old = new Database(file);
  old.pragma('foreign_keys = ON');
  old.exec(`
    CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE members (id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE expenses (id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, payer_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, amount REAL NOT NULL, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE expense_shares (id TEXT PRIMARY KEY, expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, amount REAL NOT NULL);
    CREATE TABLE settlements (id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, from_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, to_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, amount REAL NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO groups (id, name) VALUES ('g1', 'Eski grup');
    INSERT INTO members (id, group_id, name) VALUES ('a', 'g1', 'Ali'), ('b', 'g1', 'Ayşe');
    INSERT INTO expenses (id, group_id, payer_id, amount) VALUES ('e1', 'g1', 'a', 100.1);
    INSERT INTO expense_shares (id, expense_id, member_id, amount) VALUES ('s1', 'e1', 'a', 50.05), ('s2', 'e1', 'b', 50.05);
    INSERT INTO settlements (id, group_id, from_id, to_id, amount) VALUES ('p1', 'g1', 'b', 'a', 20.03);
  `);
  old.close();

  process.env.DB_PATH = file;
  const db = require('./db');
  const { getGroupSummary } = require('./balances');

  assert.equal(db.pragma('user_version', { simple: true }), 2);
  for (const t of ['expenses', 'expense_shares', 'settlements']) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    assert.ok(cols.includes('amount_cents') && !cols.includes('amount'), t);
  }
  assert.equal(db.prepare("SELECT amount_cents FROM expenses WHERE id = 'e1'").get().amount_cents, 10010);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expense_shares').get().n, 2); // cascade ile silinmedi
  assert.equal(db.prepare("SELECT amount_cents FROM settlements WHERE id = 'p1'").get().amount_cents, 2003);

  const { balances } = getGroupSummary('g1');
  assert.deepEqual(balances.map((b) => [b.name, b.balance]), [['Ali', 30.02], ['Ayşe', -30.02]]);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
