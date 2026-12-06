const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const { nanoid } = require('nanoid');

const db = require('./db');
const { getGroupSummary } = require('./balances');
const { toCents, fromCents, splitEvenly } = require('./money');

function getFullGroup(groupId) {
  const group = db.prepare('SELECT id, name, created_at FROM groups WHERE id = ?').get(groupId);
  if (!group) return null;

  const members = db.prepare('SELECT id, name FROM members WHERE group_id = ? ORDER BY created_at, rowid').all(groupId);

  const expenses = db.prepare(`
    SELECT id, payer_id AS payerId, amount_cents AS amountCents, description, created_at AS createdAt
    FROM expenses WHERE group_id = ? ORDER BY created_at DESC, rowid DESC
  `).all(groupId);

  const shareStmt = db.prepare(
    'SELECT member_id AS memberId, amount_cents AS amountCents FROM expense_shares WHERE expense_id = ? ORDER BY rowid'
  );
  const expensesOut = expenses.map(({ amountCents, ...exp }) => ({
    ...exp,
    amount: fromCents(amountCents),
    shares: shareStmt.all(exp.id).map((s) => ({ memberId: s.memberId, amount: fromCents(s.amountCents) })),
  }));

  const settlements = db.prepare(`
    SELECT id, from_id AS fromId, to_id AS toId, amount_cents AS amountCents, created_at AS createdAt
    FROM settlements WHERE group_id = ? ORDER BY created_at DESC, rowid DESC
  `).all(groupId).map(({ amountCents, ...s }) => ({ ...s, amount: fromCents(amountCents) }));

  return { ...group, members, expenses: expensesOut, settlements, ...getGroupSummary(groupId) };
}

const insertExpenseStmt = db.prepare(
  'INSERT INTO expenses (id, group_id, payer_id, amount_cents, description) VALUES (?, ?, ?, ?, ?)'
);
const insertShareStmt = db.prepare(
  'INSERT INTO expense_shares (id, expense_id, member_id, amount_cents) VALUES (?, ?, ?, ?)'
);

// Harcama ve payları tek transaction içinde yaz: yarıda kalırsa hiçbiri kaydedilmez
const insertExpenseWithShares = db.transaction(({ groupId, payerId, amountCents, description, shares }) => {
  const expenseId = nanoid(10);
  insertExpenseStmt.run(expenseId, groupId, payerId, amountCents, description);
  for (const s of shares) insertShareStmt.run(nanoid(10), expenseId, s.memberId, s.amountCents);
  return expenseId;
});

const formatTL = (cents) => (cents / 100).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' TL';

// Harcama isteğini doğrular. İki bölüşüm şekli var:
//  - participantIds: tutar bu kişiler arasında eşit bölünür (boşsa herkes)
//  - shares: [{ memberId, amount }] ile her kişinin payı tek tek verilir; toplam harcamaya eşit olmalı
// Başarılıysa { payerId, amountCents, description, shares: [{ memberId, amountCents }] }, değilse { error }.
function parseExpenseBody(validMembers, body) {
  const { payerId, amount, description, participantIds, shares } = body || {};

  if (!validMembers.includes(payerId)) return { error: 'Geçersiz ödeyen kişi' };

  const amountCents = toCents(amount);
  if (!amountCents) return { error: 'Geçersiz tutar' };

  const desc = typeof description === 'string' ? description.trim() : '';

  if (shares !== undefined) {
    if (!Array.isArray(shares) || shares.length === 0) return { error: 'En az bir kişinin payı girilmeli' };
    const seen = new Set();
    const out = [];
    for (const s of shares) {
      if (!s || !validMembers.includes(s.memberId)) return { error: 'Paylarda geçersiz kişi var' };
      if (seen.has(s.memberId)) return { error: 'Bir kişi paylarda birden fazla kez geçiyor' };
      seen.add(s.memberId);
      const c = toCents(s.amount);
      if (!c) return { error: 'Paylarda geçersiz tutar var' };
      out.push({ memberId: s.memberId, amountCents: c });
    }
    const sum = out.reduce((a, s) => a + s.amountCents, 0);
    if (sum !== amountCents) {
      return { error: `Payların toplamı (${formatTL(sum)}) harcama tutarına (${formatTL(amountCents)}) eşit olmalı` };
    }
    return { payerId, amountCents, description: desc, shares: out };
  }

  let participants = Array.isArray(participantIds) && participantIds.length > 0 ? participantIds : validMembers;
  participants = [...new Set(participants)].filter((p) => validMembers.includes(p));
  if (participants.length === 0) return { error: 'Katılımcı bulunamadı' };

  const split = splitEvenly(amountCents, participants.length);
  return {
    payerId,
    amountCents,
    description: desc,
    shares: participants.map((memberId, i) => ({ memberId, amountCents: split[i] })),
  };
}

// Harcamayı yerinde güncelle: id ve oluşturulma zamanı korunur, paylar baştan yazılır
const updateExpenseWithShares = db.transaction(({ expenseId, payerId, amountCents, description, shares }) => {
  db.prepare('UPDATE expenses SET payer_id = ?, amount_cents = ?, description = ? WHERE id = ?')
    .run(payerId, amountCents, description, expenseId);
  db.prepare('DELETE FROM expense_shares WHERE expense_id = ?').run(expenseId);
  for (const s of shares) insertShareStmt.run(nanoid(10), expenseId, s.memberId, s.amountCents);
});

const MAX_NAME = 40;
const nameKey = (n) => n.trim().toLocaleLowerCase('tr-TR');

// İsmi kırpar ve doğrular. { name } veya { error } döner.
function cleanName(raw, label = 'İsim') {
  if (typeof raw !== 'string' || !raw.trim()) return { error: `${label} gerekli` };
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length > MAX_NAME) return { error: `${label} en fazla ${MAX_NAME} karakter olabilir` };
  return { name };
}

function isNameTaken(groupId, name, exceptMemberId = null) {
  const key = nameKey(name);
  return db.prepare('SELECT id, name FROM members WHERE group_id = ?').all(groupId)
    .some((m) => m.id !== exceptMemberId && nameKey(m.name) === key);
}

function memberHasRecords(memberId) {
  return Boolean(db.prepare(`
    SELECT 1 FROM expenses WHERE payer_id = @id
    UNION ALL SELECT 1 FROM expense_shares WHERE member_id = @id
    UNION ALL SELECT 1 FROM settlements WHERE from_id = @id OR to_id = @id
    LIMIT 1
  `).get({ id: memberId }));
}

function createApp() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: '*' } });

  app.use(cors());
  app.use(express.json());

  function emitGroupUpdate(groupId) {
    const full = getFullGroup(groupId);
    if (full) io.to(groupId).emit('group:update', full);
  }

  function memberIdsOf(groupId) {
    return db.prepare('SELECT id FROM members WHERE group_id = ? ORDER BY created_at, rowid').all(groupId).map((m) => m.id);
  }

  // --- Grup oluştur ---
  app.post('/api/groups', (req, res) => {
    const { name, memberNames } = req.body;
    const groupName = cleanName(name, 'Grup adı');
    if (groupName.error) return res.status(400).json({ error: groupName.error });

    const names = [];
    if (Array.isArray(memberNames)) {
      for (const raw of memberNames) {
        if (typeof raw !== 'string' || !raw.trim()) continue; // boş alanlar yok sayılır
        const c = cleanName(raw);
        if (c.error) return res.status(400).json({ error: c.error });
        if (names.some((n) => nameKey(n) === nameKey(c.name))) {
          return res.status(400).json({ error: `"${c.name}" listede birden fazla kez var` });
        }
        names.push(c.name);
      }
    }

    const id = nanoid(8);
    db.transaction(() => {
      db.prepare('INSERT INTO groups (id, name) VALUES (?, ?)').run(id, groupName.name);
      const insertMember = db.prepare('INSERT INTO members (id, group_id, name) VALUES (?, ?, ?)');
      for (const n of names) insertMember.run(nanoid(8), id, n);
    })();

    res.json(getFullGroup(id));
  });

  // --- Grup bilgisi ---
  app.get('/api/groups/:id', (req, res) => {
    const full = getFullGroup(req.params.id);
    if (!full) return res.status(404).json({ error: 'Grup bulunamadı' });
    res.json(full);
  });

  // --- Gruba üye ekle ---
  app.post('/api/groups/:id/members', (req, res) => {
    const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(req.params.id);
    if (!group) return res.status(404).json({ error: 'Grup bulunamadı' });

    const c = cleanName(req.body.name);
    if (c.error) return res.status(400).json({ error: c.error });
    if (isNameTaken(group.id, c.name)) return res.status(409).json({ error: `Grupta "${c.name}" isimli biri zaten var` });

    db.prepare('INSERT INTO members (id, group_id, name) VALUES (?, ?, ?)').run(nanoid(8), group.id, c.name);

    emitGroupUpdate(group.id);
    res.json(getFullGroup(group.id));
  });

  // --- Üye adını değiştir ---
  app.patch('/api/groups/:id/members/:memberId', (req, res) => {
    const { id: groupId, memberId } = req.params;
    const member = db.prepare('SELECT id FROM members WHERE id = ? AND group_id = ?').get(memberId, groupId);
    if (!member) return res.status(404).json({ error: 'Kişi bulunamadı' });

    const c = cleanName(req.body.name);
    if (c.error) return res.status(400).json({ error: c.error });
    if (isNameTaken(groupId, c.name, memberId)) return res.status(409).json({ error: `Grupta "${c.name}" isimli biri zaten var` });

    db.prepare('UPDATE members SET name = ? WHERE id = ?').run(c.name, memberId);

    emitGroupUpdate(groupId);
    res.json(getFullGroup(groupId));
  });

  // --- Üyeyi sil (sadece hiç kaydı yoksa; aksi halde bakiyeler bozulurdu) ---
  app.delete('/api/groups/:id/members/:memberId', (req, res) => {
    const { id: groupId, memberId } = req.params;
    const member = db.prepare('SELECT id, name FROM members WHERE id = ? AND group_id = ?').get(memberId, groupId);
    if (!member) return res.status(404).json({ error: 'Kişi bulunamadı' });

    if (memberHasRecords(memberId)) {
      return res.status(409).json({
        error: `${member.name} bir harcamada veya ödemede geçiyor. Silmek için önce o kayıtları silin ya da düzenleyin.`,
      });
    }

    db.prepare('DELETE FROM members WHERE id = ?').run(memberId);

    emitGroupUpdate(groupId);
    res.json(getFullGroup(groupId));
  });

  // --- Harcama ekle ---
  app.post('/api/groups/:id/expenses', (req, res) => {
    const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(req.params.id);
    if (!group) return res.status(404).json({ error: 'Grup bulunamadı' });

    const parsed = parseExpenseBody(memberIdsOf(group.id), req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    insertExpenseWithShares({ groupId: group.id, ...parsed });

    emitGroupUpdate(group.id);
    res.json(getFullGroup(group.id));
  });

  // --- Harcama düzenle ---
  app.put('/api/groups/:id/expenses/:expenseId', (req, res) => {
    const { id: groupId, expenseId } = req.params;
    const expense = db.prepare('SELECT id FROM expenses WHERE id = ? AND group_id = ?').get(expenseId, groupId);
    if (!expense) return res.status(404).json({ error: 'Harcama bulunamadı' });

    const parsed = parseExpenseBody(memberIdsOf(groupId), req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    updateExpenseWithShares({ expenseId, ...parsed });

    emitGroupUpdate(groupId);
    res.json(getFullGroup(groupId));
  });

  // --- Harcama sil ---
  app.delete('/api/groups/:id/expenses/:expenseId', (req, res) => {
    const { id: groupId, expenseId } = req.params;
    const expense = db.prepare('SELECT id FROM expenses WHERE id = ? AND group_id = ?').get(expenseId, groupId);
    if (!expense) return res.status(404).json({ error: 'Harcama bulunamadı' });

    db.prepare('DELETE FROM expenses WHERE id = ?').run(expenseId);

    emitGroupUpdate(groupId);
    res.json(getFullGroup(groupId));
  });

  // --- Borç kapat (ödeme kaydet) ---
  app.post('/api/groups/:id/settlements', (req, res) => {
    const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(req.params.id);
    if (!group) return res.status(404).json({ error: 'Grup bulunamadı' });

    const { fromId, toId, amount } = req.body;
    const validMembers = memberIdsOf(group.id);
    if (!validMembers.includes(fromId) || !validMembers.includes(toId)) {
      return res.status(400).json({ error: 'Geçersiz kişi' });
    }
    if (fromId === toId) return res.status(400).json({ error: 'Kişi kendine ödeme yapamaz' });

    const amountCents = toCents(amount);
    if (!amountCents) return res.status(400).json({ error: 'Geçersiz tutar' });

    db.prepare('INSERT INTO settlements (id, group_id, from_id, to_id, amount_cents) VALUES (?, ?, ?, ?, ?)')
      .run(nanoid(10), group.id, fromId, toId, amountCents);

    emitGroupUpdate(group.id);
    res.json(getFullGroup(group.id));
  });

  // --- Ödemeyi geri al ---
  app.delete('/api/groups/:id/settlements/:settlementId', (req, res) => {
    const { id: groupId, settlementId } = req.params;
    const settlement = db.prepare('SELECT id FROM settlements WHERE id = ? AND group_id = ?').get(settlementId, groupId);
    if (!settlement) return res.status(404).json({ error: 'Ödeme bulunamadı' });

    db.prepare('DELETE FROM settlements WHERE id = ?').run(settlementId);

    emitGroupUpdate(groupId);
    res.json(getFullGroup(groupId));
  });

  io.on('connection', (socket) => {
    socket.on('group:join', (groupId) => {
      socket.join(groupId);
    });
  });

  return { app, server, io };
}

module.exports = { createApp };
