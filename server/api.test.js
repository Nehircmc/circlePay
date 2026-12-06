// API uçtan uca testleri: gerçek HTTP sunucusu, bellek içi veritabanı.
process.env.DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./app');

let base;
let server;

test.before(async () => {
  ({ server } = createApp());
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

const PIN = '123456';
const tokens = new Map(); // grupId -> erişim anahtarı (oluşturma/giriş yanıtlarından otomatik)

// /groups/:id yollarında o grubun anahtarını otomatik ekler. opts.token: null = anahtarsız, string = bu anahtar.
async function call(method, path, body, opts = {}) {
  const groupId = path.match(/^\/groups\/([^/]+)/)?.[1];
  const token = opts.token !== undefined ? opts.token : tokens.get(groupId);
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Group-Token'] = token;
  const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (path === '/groups' && method === 'POST' && data.token) tokens.set(data.id, data.token);
  return { status: res.status, data };
}

async function newGroup(names = ['Ali', 'Ayşe', 'Can']) {
  const { status, data } = await call('POST', '/groups', { name: 'Test', memberNames: names, pin: PIN });
  assert.equal(status, 200);
  const ids = Object.fromEntries(data.members.map((m) => [m.name, m.id]));
  return { g: data, ids };
}

const fmt = (txs) => txs.map((t) => `${t.fromName}->${t.toName} ${t.amount}`).sort();

test('grup oluşturma ve okuma', async () => {
  const { g, ids } = await newGroup();
  assert.equal(g.name, 'Test');
  assert.deepEqual(Object.keys(ids), ['Ali', 'Ayşe', 'Can']); // ekleme sırası korunur
  const { status, data } = await call('GET', `/groups/${g.id}`);
  assert.equal(status, 200);
  assert.equal(data.members.length, 3);
  assert.deepEqual(data.settlements, []);
  assert.equal((await call('GET', '/groups/yokyokyok')).status, 404);
  assert.equal((await call('POST', '/groups', { name: '  ', pin: PIN })).status, 400);
});

test('eşit bölüşüm: kuruş kaybolmaz, tutarlar TL döner', async () => {
  const { g, ids } = await newGroup();
  const { status, data } = await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 100, description: 'Yemek' });
  assert.equal(status, 200);
  const exp = data.expenses[0];
  assert.equal(exp.amount, 100);
  assert.deepEqual(exp.shares.map((s) => s.amount), [33.34, 33.33, 33.33]);
  assert.deepEqual(fmt(data.transactions), ['Ayşe->Ali 33.33', 'Can->Ali 33.33']);
});

test('harcama: tekrarlanan veya yabancı katılımcılar ayıklanır', async () => {
  const { g, ids } = await newGroup();
  const { data } = await call('POST', `/groups/${g.id}/expenses`, {
    payerId: ids.Ali, amount: 10, participantIds: [ids.Ali, ids.Ali, 'yabanci', ids.Can],
  });
  assert.deepEqual(data.expenses[0].shares.map((s) => [s.memberId, s.amount]), [[ids.Ali, 5], [ids.Can, 5]]);
});

test('harcama: geçersiz istekler reddedilir', async () => {
  const { g, ids } = await newGroup();
  const bad = [
    { payerId: 'yok', amount: 10 },
    { payerId: ids.Ali, amount: 0 },
    { payerId: ids.Ali, amount: -3 },
    { payerId: ids.Ali, amount: 'abc' },
    { payerId: ids.Ali, amount: 1.234 },
    { payerId: ids.Ali, amount: 10, participantIds: ['yabanci'] },
  ];
  for (const body of bad) {
    const { status } = await call('POST', `/groups/${g.id}/expenses`, body);
    assert.equal(status, 400, JSON.stringify(body));
  }
  assert.equal((await call('GET', `/groups/${g.id}`)).data.expenses.length, 0);
});

test('harcama silme', async () => {
  const { g, ids } = await newGroup();
  const { data } = await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 30 });
  const expId = data.expenses[0].id;
  const other = await newGroup();
  assert.equal((await call('DELETE', `/groups/${other.g.id}/expenses/${expId}`)).status, 404); // başka gruptan silinemez
  const del = await call('DELETE', `/groups/${g.id}/expenses/${expId}`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.data.expenses, []);
  assert.deepEqual(del.data.transactions, []);
});

test('ödeme kaydetme ve geri alma', async () => {
  const { g, ids } = await newGroup(['A', 'B']);
  await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.A, amount: 50 });
  const paid = await call('POST', `/groups/${g.id}/settlements`, { fromId: ids.B, toId: ids.A, amount: 25 });
  assert.equal(paid.status, 200);
  assert.deepEqual(paid.data.transactions, []);
  assert.deepEqual(paid.data.settlements.map((s) => s.amount), [25]);

  const undo = await call('DELETE', `/groups/${g.id}/settlements/${paid.data.settlements[0].id}`);
  assert.deepEqual(fmt(undo.data.transactions), ['B->A 25']);

  assert.equal((await call('POST', `/groups/${g.id}/settlements`, { fromId: ids.A, toId: ids.A, amount: 5 })).status, 400);
  assert.equal((await call('POST', `/groups/${g.id}/settlements`, { fromId: ids.A, toId: 'yok', amount: 5 })).status, 400);
  assert.equal((await call('POST', `/groups/${g.id}/settlements`, { fromId: ids.B, toId: ids.A, amount: 0 })).status, 400);
});

test('özel bölüşüm: paylar tek tek verilir', async () => {
  const { g, ids } = await newGroup();
  const { status, data } = await call('POST', `/groups/${g.id}/expenses`, {
    payerId: ids.Ali, amount: 100, description: 'Market',
    shares: [{ memberId: ids.Ali, amount: 20 }, { memberId: ids.Ayşe, amount: '50,5' }, { memberId: ids.Can, amount: 29.5 }],
  });
  assert.equal(status, 200);
  assert.deepEqual(data.expenses[0].shares.map((s) => s.amount), [20, 50.5, 29.5]);
  assert.deepEqual(fmt(data.transactions), ['Ayşe->Ali 50.5', 'Can->Ali 29.5']);
});

test('özel bölüşüm: geçersiz paylar reddedilir, hiçbir şey kaydedilmez', async () => {
  const { g, ids } = await newGroup();
  const cases = [
    [{ memberId: ids.Ali, amount: 50 }, { memberId: ids.Ayşe, amount: 40 }], // toplam tutmuyor
    [{ memberId: ids.Ali, amount: 50 }, { memberId: ids.Ali, amount: 50 }], // tekrar eden kişi
    [{ memberId: 'yabanci', amount: 100 }],
    [{ memberId: ids.Ali, amount: 0 }, { memberId: ids.Ayşe, amount: 100 }],
    [{ memberId: ids.Ali, amount: 99.999 }, { memberId: ids.Ayşe, amount: 0.001 }],
    [],
    'bozuk',
  ];
  for (const shares of cases) {
    const { status, data } = await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 100, shares });
    assert.equal(status, 400, JSON.stringify(shares));
    assert.ok(data.error);
  }
  const { data } = await call('POST', `/groups/${g.id}/expenses`, {
    payerId: ids.Ali, amount: 100, shares: [{ memberId: ids.Ali, amount: 50 }, { memberId: ids.Ayşe, amount: 40 }],
  });
  assert.match(data.error, /90,00 TL.*100,00 TL/);
  assert.equal((await call('GET', `/groups/${g.id}`)).data.expenses.length, 0);
});

test('harcama düzenleme: tutar, ödeyen, açıklama ve bölüşüm güncellenir', async () => {
  const { g, ids } = await newGroup();
  const created = await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 90, description: 'Yemek' });
  const exp = created.data.expenses[0];

  // eşit -> özel bölüşüm, ödeyen değişiyor
  const upd = await call('PUT', `/groups/${g.id}/expenses/${exp.id}`, {
    payerId: ids.Can, amount: 40, description: 'Kahvaltı',
    shares: [{ memberId: ids.Ali, amount: 30 }, { memberId: ids.Can, amount: 10 }],
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.expenses.length, 1);
  const e = upd.data.expenses[0];
  assert.equal(e.id, exp.id);
  assert.equal(e.createdAt, exp.createdAt);
  assert.deepEqual([e.payerId, e.amount, e.description], [ids.Can, 40, 'Kahvaltı']);
  assert.deepEqual(e.shares.map((s) => [s.memberId, s.amount]), [[ids.Ali, 30], [ids.Can, 10]]);
  assert.deepEqual(fmt(upd.data.transactions), ['Ali->Can 30']);

  // özel -> eşit bölüşüm
  const back = await call('PUT', `/groups/${g.id}/expenses/${exp.id}`, { payerId: ids.Can, amount: 40, participantIds: [ids.Ali, ids.Ayşe] });
  assert.deepEqual(back.data.expenses[0].shares.map((s) => s.amount), [20, 20]);
  assert.deepEqual(fmt(back.data.transactions), ['Ali->Can 20', 'Ayşe->Can 20']);
});

test('harcama düzenleme: geçersiz istek eski kaydı bozmaz', async () => {
  const { g, ids } = await newGroup();
  const created = await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 30 });
  const expId = created.data.expenses[0].id;

  const bad = await call('PUT', `/groups/${g.id}/expenses/${expId}`, {
    payerId: ids.Ali, amount: 30, shares: [{ memberId: ids.Ali, amount: 10 }],
  });
  assert.equal(bad.status, 400);
  const after = (await call('GET', `/groups/${g.id}`)).data;
  assert.deepEqual(after.expenses[0].shares.map((s) => s.amount), [10, 10, 10]);

  assert.equal((await call('PUT', `/groups/${g.id}/expenses/yok`, { payerId: ids.Ali, amount: 5 })).status, 404);
  const other = await newGroup();
  assert.equal((await call('PUT', `/groups/${other.g.id}/expenses/${expId}`, { payerId: other.ids.Ali, amount: 5 })).status, 404);
});

test('üye ekleme: isim doğrulama ve tekrar kontrolü', async () => {
  const { g } = await newGroup(['Ali']);
  assert.equal((await call('POST', `/groups/${g.id}/members`, { name: '  ali ' })).status, 409); // büyük/küçük harf duyarsız
  assert.equal((await call('POST', `/groups/${g.id}/members`, { name: '' })).status, 400);
  assert.equal((await call('POST', `/groups/${g.id}/members`, { name: 'x'.repeat(41) })).status, 400);
  assert.equal((await call('POST', `/groups/${g.id}/members`, { name: 42 })).status, 400);
  const ok = await call('POST', `/groups/${g.id}/members`, { name: '  İpek   Su ' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.members.at(-1).name, 'İpek Su');
  assert.equal((await call('POST', `/groups/${g.id}/members`, { name: 'ipek su' })).status, 409); // Türkçe İ/i
});

test('grup oluşturma: listede tekrar eden isim reddedilir, boşlar atlanır', async () => {
  assert.equal((await call('POST', '/groups', { name: 'T', memberNames: ['Ali', 'ALİ'], pin: PIN })).status, 400);
  const { status, data } = await call('POST', '/groups', { name: 'T', memberNames: ['Ali', '', '  ', 'Can'], pin: PIN });
  assert.equal(status, 200);
  assert.deepEqual(data.members.map((m) => m.name), ['Ali', 'Can']);
});

test('üye adını değiştirme', async () => {
  const { g, ids } = await newGroup();
  await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 30 });
  const r = await call('PATCH', `/groups/${g.id}/members/${ids.Ali}`, { name: 'Ali Veli' });
  assert.equal(r.status, 200);
  assert.equal(r.data.members[0].name, 'Ali Veli');
  assert.ok(r.data.transactions.every((t) => t.toName === 'Ali Veli')); // borç listesine yansır
  assert.equal((await call('PATCH', `/groups/${g.id}/members/${ids.Ali}`, { name: 'ali veli' })).status, 200); // kendi adı serbest
  assert.equal((await call('PATCH', `/groups/${g.id}/members/${ids.Ali}`, { name: 'Can' })).status, 409);
  assert.equal((await call('PATCH', `/groups/${g.id}/members/${ids.Ali}`, { name: ' ' })).status, 400);
  assert.equal((await call('PATCH', `/groups/${g.id}/members/yok`, { name: 'X' })).status, 404);
});

test('üye silme: kaydı olan silinemez, olmayan silinir', async () => {
  const { g, ids } = await newGroup(['A', 'B', 'C', 'D']);
  await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.A, amount: 20, participantIds: [ids.A, ids.B] });
  await call('POST', `/groups/${g.id}/settlements`, { fromId: ids.C, toId: ids.A, amount: 1 });

  for (const who of ['A', 'B', 'C']) {
    const r = await call('DELETE', `/groups/${g.id}/members/${ids[who]}`);
    assert.equal(r.status, 409, who); // ödeyen, paydaş, ödeme yapan
  }
  const before = (await call('GET', `/groups/${g.id}`)).data;

  const del = await call('DELETE', `/groups/${g.id}/members/${ids.D}`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.data.members.map((m) => m.name), ['A', 'B', 'C']);
  assert.deepEqual(del.data.balances.map((b) => b.balance), before.balances.slice(0, 3).map((b) => b.balance));

  const other = await newGroup();
  assert.equal((await call('DELETE', `/groups/${other.g.id}/members/${ids.A}`)).status, 404);
});

test('hata yönetimi: her zaman JSON döner, stack trace sızmaz', async () => {
  const raw = async (method, path, init = {}) => {
    const res = await fetch(base + path, { method, ...init });
    const text = await res.text();
    return { status: res.status, type: res.headers.get('content-type') || '', text };
  };
  const cases = [
    [await raw('POST', '/groups', { headers: { 'Content-Type': 'application/json' }, body: '{bozuk' }), 400],
    [await raw('POST', '/groups'), 400], // gövdesiz
    [await raw('POST', '/groups', { headers: { 'Content-Type': 'application/json' }, body: '[1,2]' }), 400], // dizi gövde
    [await raw('GET', '/yok'), 404],
    [await raw('GET', '/groups/' + 'x'.repeat(200)), 404],
    [await raw('GET', '/groups/a%27%20OR%201=1'), 404],
    [await raw('POST', '/groups', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(30000) }) }), 413],
  ];
  for (const [r, status] of cases) {
    assert.equal(r.status, status, r.text);
    assert.match(r.type, /application\/json/);
    assert.doesNotMatch(r.text, /at .*\.js:\d+/); // stack trace yok
    assert.ok(JSON.parse(r.text).error);
  }
});

test('girdi limitleri', async () => {
  assert.equal((await call('POST', '/groups', { name: 'x'.repeat(61), pin: PIN })).status, 400);
  assert.equal((await call('POST', '/groups', { name: 'x'.repeat(60), pin: PIN })).status, 200);
  const many = Array.from({ length: 51 }, (_, i) => `Kişi ${i}`);
  assert.equal((await call('POST', '/groups', { name: 'T', memberNames: many, pin: PIN })).status, 400);

  const { g, ids } = await newGroup();
  assert.equal((await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 5, description: 'x'.repeat(101) })).status, 400);
  assert.equal((await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 5, description: { a: 1 } })).status, 400);
  const ok = await call('POST', `/groups/${g.id}/expenses`, { payerId: ids.Ali, amount: 5, description: '  Çok   boşluklu  ' });
  assert.equal(ok.data.expenses[0].description, 'Çok boşluklu');
});

test('grup başına üye sınırı', async () => {
  const names = Array.from({ length: 50 }, (_, i) => `K${i}`);
  const { data } = await call('POST', '/groups', { name: 'Büyük', memberNames: names, pin: PIN });
  assert.equal(data.members.length, 50);
  assert.equal((await call('POST', `/groups/${data.id}/members`, { name: 'Fazla' })).status, 400);
});

test('CORS: sadece izin verilen kaynaklar', async () => {
  const origin = async (o) => (await fetch(base + '/yok', { headers: { Origin: o } })).headers.get('access-control-allow-origin');
  assert.equal(await origin('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(await origin('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
  assert.equal(await origin('https://evil.example'), null);
  assert.equal(await origin('http://localhost.evil.example'), null);
});
