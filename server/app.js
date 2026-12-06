const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const { nanoid } = require('nanoid');

const db = require('./db');
const { getGroupSummary } = require('./balances');
const { toCents, fromCents, splitEvenly } = require('./money');
const { PIN_RE, hashPin, verifyPin, makeToken, hasAccess, createAttemptLimiter } = require('./auth');

const PIN_ERROR = "PIN 6-12 haneli bir sayı olmalı";

function getFullGroup(groupId) {
  const row = db.prepare('SELECT id, name, created_at, pin_hash FROM groups WHERE id = ?').get(groupId);
  if (!row) return null;
  const { pin_hash: pinHash, ...group } = row; // PIN özeti asla dışarı çıkmaz
  group.hasPin = Boolean(pinHash);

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

  if (description !== undefined && typeof description !== 'string') return { error: 'Geçersiz açıklama' };
  const desc = (description || '').trim().replace(/\s+/g, ' ');
  if (desc.length > MAX_DESCRIPTION) return { error: `Açıklama en fazla ${MAX_DESCRIPTION} karakter olabilir` };

  if (shares !== undefined) {
    if (!Array.isArray(shares) || shares.length === 0) return { error: 'En az bir kişinin payı girilmeli' };
    if (shares.length > validMembers.length) return { error: 'Paylarda geçersiz kişi var' };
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
const MAX_GROUP_NAME = 60;
const MAX_DESCRIPTION = 100;
const MAX_MEMBERS = 50;
const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

// İzin verilen kaynaklar: CORS_ORIGIN (virgülle ayrılmış liste). Tanımlı değilse sadece
// yerel geliştirme adresleri (localhost / 127.0.0.1, her port) kabul edilir.
function makeOriginCheck() {
  const list = (process.env.CORS_ORIGIN || '').split(',').map((o) => o.trim()).filter(Boolean);
  const localDev = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  return (origin, cb) => {
    // Origin başlığı olmayan istekler (curl, sunucudan sunucuya) tarayıcı kaynaklı değildir
    if (!origin) return cb(null, true);
    const ok = list.length > 0 ? list.includes(origin) : localDev.test(origin);
    cb(null, ok);
  };
}
const nameKey = (n) => n.trim().toLocaleLowerCase('tr-TR');

// İsmi kırpar ve doğrular. { name } veya { error } döner.
function cleanName(raw, label = 'İsim', max = MAX_NAME) {
  if (typeof raw !== 'string' || !raw.trim()) return { error: `${label} gerekli` };
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length > max) return { error: `${label} en fazla ${max} karakter olabilir` };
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

function createApp({ limiter = createAttemptLimiter() } = {}) {
  const app = express();
  const server = http.createServer(app);
  const originCheck = makeOriginCheck();
  const io = new Server(server, { cors: { origin: originCheck } });

  app.disable('x-powered-by');
  // Ters proxy arkasında gerçek istemci IP'si için (ör. TRUST_PROXY=1)
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
  app.use(cors({ origin: originCheck }));
  app.use(express.json({ limit: '20kb' }));
  // Gövdesiz veya JSON olmayan isteklerde req.body undefined olur; handler'lar hep nesne görsün
  app.use((req, _res, next) => {
    if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) req.body = {};
    next();
  });
  // Biçimsiz id'ler veritabanına hiç gitmesin
  app.param(['id', 'memberId', 'expenseId', 'settlementId'], (req, res, next, value) => {
    if (!ID_RE.test(value)) return res.status(404).json({ error: 'Bulunamadı' });
    next();
  });

  const getGroupRow = (id) => db.prepare('SELECT id, pin_hash FROM groups WHERE id = ?').get(id);

  // /api/groups/:id altındaki her istek: grup var mı, PIN'liyse geçerli token var mı?
  // (PIN girme isteği hariç.)
  app.use('/api/groups/:id', (req, res, next) => {
    if (!ID_RE.test(req.params.id)) return res.status(404).json({ error: 'Bulunamadı' });
    const group = getGroupRow(req.params.id);
    if (!group) return res.status(404).json({ error: 'Grup bulunamadı' });
    if (req.method === 'POST' && req.path === '/unlock') return next();
    if (!hasAccess(group, req.get('X-Group-Token'))) {
      return res.status(401).json({ error: 'Bu grup PIN ile korunuyor', code: 'PIN_REQUIRED' });
    }
    next();
  });

  function emitGroupUpdate(groupId) {
    const full = getFullGroup(groupId);
    if (full) io.to(groupId).emit('group:update', full);
  }

  function memberIdsOf(groupId) {
    return db.prepare('SELECT id FROM members WHERE group_id = ? ORDER BY created_at, rowid').all(groupId).map((m) => m.id);
  }

  // --- Grup oluştur ---
  app.post('/api/groups', (req, res) => {
    const { name, memberNames, pin } = req.body;
    const groupName = cleanName(name, 'Grup adı', MAX_GROUP_NAME);
    if (groupName.error) return res.status(400).json({ error: groupName.error });
    if (typeof pin !== 'string' || !PIN_RE.test(pin)) return res.status(400).json({ error: PIN_ERROR });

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
    if (names.length > MAX_MEMBERS) return res.status(400).json({ error: `Bir grupta en fazla ${MAX_MEMBERS} kişi olabilir` });

    const id = nanoid(8);
    const pinHash = hashPin(pin);
    db.transaction(() => {
      db.prepare('INSERT INTO groups (id, name, pin_hash) VALUES (?, ?, ?)').run(id, groupName.name, pinHash);
      const insertMember = db.prepare('INSERT INTO members (id, group_id, name) VALUES (?, ?, ?)');
      for (const n of names) insertMember.run(nanoid(8), id, n);
    })();

    res.json({ ...getFullGroup(id), token: makeToken(id, pinHash) });
  });

  // --- PIN ile giriş: doğruysa erişim anahtarı döner ---
  app.post('/api/groups/:id/unlock', (req, res) => {
    const group = getGroupRow(req.params.id);
    if (!group.pin_hash) return res.json({ token: null }); // PIN'siz grup: anahtar gerekmez

    const clientKey = req.ip || 'bilinmiyor';
    const wait = limiter.blockedFor(group.id, clientKey);
    if (wait > 0) {
      res.set('Retry-After', String(wait));
      return res.status(429).json({ error: `Çok fazla yanlış deneme. ${Math.ceil(wait / 60)} dakika sonra tekrar dene.` });
    }

    const { pin } = req.body;
    if (typeof pin !== 'string' || !PIN_RE.test(pin) || !verifyPin(pin, group.pin_hash)) {
      limiter.recordFailure(group.id, clientKey);
      return res.status(401).json({ error: 'PIN yanlış', code: 'PIN_WRONG' });
    }

    limiter.reset(group.id, clientKey);
    res.json({ token: makeToken(group.id, group.pin_hash) });
  });

  // --- PIN belirle / değiştir (erişimi olan herkes). Diğer cihazların anahtarları geçersiz olur. ---
  app.put('/api/groups/:id/pin', async (req, res) => {
    const groupId = req.params.id;
    const { pin } = req.body;
    if (typeof pin !== 'string' || !PIN_RE.test(pin)) return res.status(400).json({ error: PIN_ERROR });

    const pinHash = hashPin(pin);
    db.prepare('UPDATE groups SET pin_hash = ? WHERE id = ?').run(pinHash, groupId);

    // Eski anahtarla bağlı socket'leri odadan çıkar
    const updated = getGroupRow(groupId);
    for (const sock of await io.in(groupId).fetchSockets()) {
      if (!hasAccess(updated, sock.data.tokens?.[groupId])) {
        sock.leave(groupId);
        sock.emit('group:locked', groupId);
      }
    }

    res.json({ ...getFullGroup(groupId), token: makeToken(groupId, pinHash) });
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
    if (memberIdsOf(group.id).length >= MAX_MEMBERS) {
      return res.status(400).json({ error: `Bir grupta en fazla ${MAX_MEMBERS} kişi olabilir` });
    }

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

  // Bilinmeyen API yolları
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Bulunamadı' }));

  // Hata yakalayıcı: istemci her zaman JSON alır, iç ayrıntılar (stack trace) sızmaz
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Geçersiz JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'İstek çok büyük' });
    console.error(err);
    res.status(500).json({ error: 'Sunucu hatası' });
  });

  io.on('connection', (socket) => {
    // payload: { groupId, token } (veya PIN'siz gruplar için düz groupId). ack(true/false) ile sonuç bildirilir.
    socket.on('group:join', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const { groupId, token } = typeof payload === 'string' ? { groupId: payload } : payload || {};
      if (typeof groupId !== 'string' || !ID_RE.test(groupId)) return reply(false);
      const group = getGroupRow(groupId);
      if (!group || !hasAccess(group, token)) return reply(false);
      socket.data.tokens = { ...socket.data.tokens, [groupId]: token };
      socket.join(groupId);
      reply(true);
    });
  });

  return { app, server, io };
}

module.exports = { createApp };
