const Database = require('better-sqlite3');
const path = require('path');

// DB_PATH=':memory:' testlerde kullanılır
const db = new Database(process.env.DB_PATH || path.join(__dirname, 'data.sqlite'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Tüm para tutarları kuruş cinsinden tam sayı (amount_cents) olarak saklanır.
db.exec(`
  CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    payer_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS expense_shares (
    id TEXT PRIMARY KEY,
    expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL
  );

  -- Borç kapatma: from_id, to_id'ye amount_cents kadar ödeme yaptı
  CREATE TABLE IF NOT EXISTS settlements (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    from_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Sunucu ayarları (ör. token imzalama anahtarı)
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_settlements_group ON settlements(group_id);
  CREATE INDEX IF NOT EXISTS idx_members_group ON members(group_id);
  CREATE INDEX IF NOT EXISTS idx_expenses_group ON expenses(group_id);
  CREATE INDEX IF NOT EXISTS idx_shares_expense ON expense_shares(expense_id);
`);

function columns(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

// Göç 1: eski veritabanlarındaki REAL "amount" (TL) sütunlarını INTEGER "amount_cents" sütununa taşı.
// Yeni oluşturulan veritabanında eski sütun olmadığı için sadece sürüm numarası güncellenir.
const migrations = [
  () => {
    for (const table of ['expenses', 'expense_shares', 'settlements']) {
      const cols = columns(table);
      if (!cols.includes('amount')) continue;
      if (!cols.includes('amount_cents')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN amount_cents INTEGER NOT NULL DEFAULT 0`);
      }
      db.exec(`UPDATE ${table} SET amount_cents = CAST(ROUND(amount * 100) AS INTEGER)`);
      db.exec(`ALTER TABLE ${table} DROP COLUMN amount`);
    }
  },
  // Göç 2: grup PIN'i (scrypt özeti). Eski gruplarda NULL kalır = PIN'siz (açık) grup.
  () => {
    if (!columns('groups').includes('pin_hash')) db.exec('ALTER TABLE groups ADD COLUMN pin_hash TEXT');
  },
];

const currentVersion = db.pragma('user_version', { simple: true });
for (let v = currentVersion; v < migrations.length; v++) {
  db.transaction(() => {
    migrations[v]();
    db.pragma(`user_version = ${v + 1}`);
  })();
}

module.exports = db;
