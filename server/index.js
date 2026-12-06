const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const { nanoid } = require('nanoid');

const db = require('./db');
const { getGroupSummary } = require('./balances');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

app.use(cors());
app.use(express.json());

function getFullGroup(groupId) {
  const group = db.prepare('SELECT id, name, created_at FROM groups WHERE id = ?').get(groupId);
  if (!group) return null;

  const members = db.prepare('SELECT id, name FROM members WHERE group_id = ? ORDER BY created_at').all(groupId);

  const expenses = db.prepare(`
    SELECT id, payer_id AS payerId, amount, description, created_at AS createdAt
    FROM expenses WHERE group_id = ? ORDER BY created_at DESC
  `).all(groupId);

  const shareStmt = db.prepare('SELECT member_id AS memberId, amount FROM expense_shares WHERE expense_id = ?');
  for (const exp of expenses) {
    exp.shares = shareStmt.all(exp.id);
  }

  const settlements = db.prepare(`
    SELECT id, from_id AS fromId, to_id AS toId, amount, created_at AS createdAt
    FROM settlements WHERE group_id = ? ORDER BY created_at DESC, rowid DESC
  `).all(groupId);

  const summary = getGroupSummary(groupId);

  return { ...group, members, expenses, settlements, ...summary };
}

const insertExpenseStmt = db.prepare('INSERT INTO expenses (id, group_id, payer_id, amount, description) VALUES (?, ?, ?, ?, ?)');
const insertShareStmt = db.prepare('INSERT INTO expense_shares (id, expense_id, member_id, amount) VALUES (?, ?, ?, ?)');

// Eşit bölüşüm, kuruş farkını son katılımcıya ekle
const insertExpenseWithShares = db.transaction(({ expenseId, groupId, payerId, amount, description, participants }) => {
  insertExpenseStmt.run(expenseId, groupId, payerId, amount, (description || '').trim());

  const base = Math.floor((amount / participants.length) * 100) / 100;
  let distributed = 0;
  participants.forEach((memberId, idx) => {
    let share = base;
    if (idx === participants.length - 1) {
      share = Math.round((amount - distributed) * 100) / 100;
    } else {
      distributed = Math.round((distributed + base) * 100) / 100;
    }
    insertShareStmt.run(nanoid(10), expenseId, memberId, share);
  });
});

function emitGroupUpdate(groupId) {
  const full = getFullGroup(groupId);
  if (full) io.to(groupId).emit('group:update', full);
}

// --- Grup oluştur ---
app.post('/api/groups', (req, res) => {
  const { name, memberNames } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Grup adı gerekli' });
  }

  const id = nanoid(8);
  db.prepare('INSERT INTO groups (id, name) VALUES (?, ?)').run(id, name.trim());

  if (Array.isArray(memberNames)) {
    const insertMember = db.prepare('INSERT INTO members (id, group_id, name) VALUES (?, ?, ?)');
    for (const mn of memberNames) {
      if (mn && mn.trim()) insertMember.run(nanoid(8), id, mn.trim());
    }
  }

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

  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'İsim gerekli' });

  const id = nanoid(8);
  db.prepare('INSERT INTO members (id, group_id, name) VALUES (?, ?, ?)').run(id, group.id, name.trim());

  emitGroupUpdate(group.id);
  res.json(getFullGroup(group.id));
});

// --- Harcama ekle ---
app.post('/api/groups/:id/expenses', (req, res) => {
  const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(req.params.id);
  if (!group) return res.status(404).json({ error: 'Grup bulunamadı' });

  const { payerId, amount, description, participantIds } = req.body;

  const payer = db.prepare('SELECT id FROM members WHERE id = ? AND group_id = ?').get(payerId, group.id);
  if (!payer) return res.status(400).json({ error: 'Geçersiz ödeyen kişi' });

  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) return res.status(400).json({ error: 'Geçersiz tutar' });

  let participants = participantIds;
  if (!Array.isArray(participants) || participants.length === 0) {
    participants = db.prepare('SELECT id FROM members WHERE group_id = ?').all(group.id).map((m) => m.id);
  }

  const validMembers = new Set(
    db.prepare('SELECT id FROM members WHERE group_id = ?').all(group.id).map((m) => m.id)
  );
  participants = participants.filter((p) => validMembers.has(p));
  if (participants.length === 0) return res.status(400).json({ error: 'Katılımcı bulunamadı' });

  // Harcama ve payları tek transaction içinde yaz: yarıda kalırsa hiçbiri kaydedilmez
  const expenseId = nanoid(10);
  insertExpenseWithShares({ expenseId, groupId: group.id, payerId, amount: numAmount, description, participants });

  emitGroupUpdate(group.id);
  res.json(getFullGroup(group.id));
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
  const memberStmt = db.prepare('SELECT id FROM members WHERE id = ? AND group_id = ?');
  if (!memberStmt.get(fromId, group.id) || !memberStmt.get(toId, group.id)) {
    return res.status(400).json({ error: 'Geçersiz kişi' });
  }
  if (fromId === toId) return res.status(400).json({ error: 'Kişi kendine ödeme yapamaz' });

  const numAmount = Math.round(Number(amount) * 100) / 100;
  if (!numAmount || numAmount <= 0) return res.status(400).json({ error: 'Geçersiz tutar' });

  db.prepare('INSERT INTO settlements (id, group_id, from_id, to_id, amount) VALUES (?, ?, ?, ?, ?)')
    .run(nanoid(10), group.id, fromId, toId, numAmount);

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

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda çalışıyor`);
});
