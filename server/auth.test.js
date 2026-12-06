// Grup PIN'i ve erişim anahtarı testleri (HTTP + socket), bellek içi veritabanı.
process.env.DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioc } = require('socket.io-client');
const db = require('./db');
const { createApp } = require('./app');
const { createAttemptLimiter, hashPin, verifyPin } = require('./auth');

let base;
let origin;
let server;

test.before(async () => {
  ({ server } = createApp());
  await new Promise((resolve) => server.listen(0, resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  base = `${origin}/api`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Group-Token'] = token;
  const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, headers: res.headers, data: await res.json() };
}

async function newGroup(pin = '123456') {
  const { status, data } = await call('POST', '/groups', { name: 'Gizli', memberNames: ['Ali', 'Ayşe'], pin });
  assert.equal(status, 200);
  return { id: data.id, token: data.token, ids: data.members.map((m) => m.id) };
}

test('pin özeti: doğru PIN doğrulanır, aynı PIN farklı özet üretir', () => {
  const h1 = hashPin('123456');
  assert.notEqual(h1, hashPin('123456')); // tuz
  assert.equal(verifyPin('123456', h1), true);
  assert.equal(verifyPin('123457', h1), false);
  assert.ok(!h1.includes('123456'));
});

test('grup oluşturma PIN ister; yanıt anahtar içerir, PIN özeti sızmaz', async () => {
  for (const pin of [undefined, '', '12345', 'abcdef', '1234567890123', 123456, '12 3456']) {
    const { status } = await call('POST', '/groups', { name: 'X', pin });
    assert.equal(status, 400, `pin: ${pin}`);
  }
  const { data } = await call('POST', '/groups', { name: 'X', pin: '654321' });
  assert.equal(data.hasPin, true);
  assert.equal(typeof data.token, 'string');
  assert.ok(!JSON.stringify(data).includes('pin_hash'));
});

test('PIN\'li grup: anahtarsız/yanlış anahtarla hiçbir şey okunamaz veya değiştirilemez', async () => {
  const g = await newGroup();
  const attempts = [
    ['GET', `/groups/${g.id}`],
    ['POST', `/groups/${g.id}/members`, { name: 'Sızan' }],
    ['POST', `/groups/${g.id}/expenses`, { payerId: g.ids[0], amount: 10 }],
    ['PATCH', `/groups/${g.id}/members/${g.ids[0]}`, { name: 'X' }],
    ['DELETE', `/groups/${g.id}/members/${g.ids[0]}`],
    ['POST', `/groups/${g.id}/settlements`, { fromId: g.ids[0], toId: g.ids[1], amount: 1 }],
    ['PUT', `/groups/${g.id}/pin`, { pin: '999999' }],
  ];
  for (const token of [undefined, 'yanlis', 'x'.repeat(500)]) {
    for (const [method, path, body] of attempts) {
      const r = await call(method, path, body, token);
      assert.equal(r.status, 401, `${method} ${path} token=${String(token).slice(0, 10)}`);
      assert.equal(r.data.code, 'PIN_REQUIRED');
      assert.equal(r.data.name, undefined); // grup adı sızmaz
    }
  }
  const after = await call('GET', `/groups/${g.id}`, undefined, g.token);
  assert.equal(after.status, 200);
  assert.deepEqual(after.data.members.map((m) => m.name), ['Ali', 'Ayşe']);
  assert.equal(after.data.expenses.length, 0);
  assert.equal((await call('GET', '/groups/yokyok', undefined, g.token)).status, 404);
});

test('başka grubun anahtarı geçmez', async () => {
  const a = await newGroup();
  const b = await newGroup();
  assert.equal((await call('GET', `/groups/${b.id}`, undefined, a.token)).status, 401);
});

test('unlock: doğru PIN anahtar verir, yanlış PIN reddedilir', async () => {
  const g = await newGroup('246810');
  const wrong = await call('POST', `/groups/${g.id}/unlock`, { pin: '111111' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.code, 'PIN_WRONG');
  const ok = await call('POST', `/groups/${g.id}/unlock`, { pin: '246810' });
  assert.equal(ok.status, 200);
  assert.equal((await call('GET', `/groups/${g.id}`, undefined, ok.data.token)).status, 200);
  assert.equal((await call('POST', '/groups/yokyok/unlock', { pin: '246810' })).status, 404);
});

test('unlock: 5 yanlış denemeden sonra doğru PIN de 429 alır', async () => {
  const g = await newGroup('135790');
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', `/groups/${g.id}/unlock`, { pin: '000000' })).status, 401);
  const blocked = await call('POST', `/groups/${g.id}/unlock`, { pin: '135790' });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  // Engel sadece o grup için
  const other = await newGroup('135790');
  assert.equal((await call('POST', `/groups/${other.id}/unlock`, { pin: '135790' })).status, 200);
});

test('deneme sınırlayıcı: süre dolunca açılır, grup geneli sınır çalışır', () => {
  let t = 0;
  const lim = createAttemptLimiter({ perClient: 2, perGroup: 3, windowMs: 1000, now: () => t });
  lim.recordFailure('g', 'ip1');
  assert.equal(lim.blockedFor('g', 'ip1'), 0);
  lim.recordFailure('g', 'ip1');
  assert.equal(lim.blockedFor('g', 'ip1'), 1);
  assert.equal(lim.blockedFor('g', 'ip2'), 0); // başka adres etkilenmez
  lim.recordFailure('g', 'ip2');
  assert.ok(lim.blockedFor('g', 'ip3') > 0); // grup geneli 3'e ulaştı
  t = 1001;
  assert.equal(lim.blockedFor('g', 'ip1'), 0);
  assert.equal(lim.blockedFor('g', 'ip3'), 0);
  lim.recordFailure('g', 'ip1');
  lim.reset('g', 'ip1');
  assert.equal(lim.blockedFor('g', 'ip1'), 0);
});

test('PIN değiştirme: eski anahtar ve eski PIN geçersiz olur', async () => {
  const g = await newGroup('111222');
  const second = (await call('POST', `/groups/${g.id}/unlock`, { pin: '111222' })).data.token; // başka cihaz
  assert.equal((await call('PUT', `/groups/${g.id}/pin`, { pin: '12' }, g.token)).status, 400);

  const changed = await call('PUT', `/groups/${g.id}/pin`, { pin: '333444' }, g.token);
  assert.equal(changed.status, 200);
  const fresh = changed.data.token;
  assert.notEqual(fresh, g.token);

  assert.equal((await call('GET', `/groups/${g.id}`, undefined, g.token)).status, 401);
  assert.equal((await call('GET', `/groups/${g.id}`, undefined, second)).status, 401);
  assert.equal((await call('GET', `/groups/${g.id}`, undefined, fresh)).status, 200);
  assert.equal((await call('POST', `/groups/${g.id}/unlock`, { pin: '111222' })).status, 401);
  assert.equal((await call('POST', `/groups/${g.id}/unlock`, { pin: '333444' })).status, 200);
});

test('eski PIN\'siz grup: açık kalır, PIN belirlenince kilitlenir', async () => {
  db.prepare("INSERT INTO groups (id, name) VALUES ('eskigrup', 'Eski')").run();
  const open = await call('GET', '/groups/eskigrup');
  assert.equal(open.status, 200);
  assert.equal(open.data.hasPin, false);
  assert.deepEqual((await call('POST', '/groups/eskigrup/unlock', { pin: '123456' })).data, { token: null });

  const set = await call('PUT', '/groups/eskigrup/pin', { pin: '777888' });
  assert.equal(set.status, 200);
  assert.equal(set.data.hasPin, true);
  assert.equal((await call('GET', '/groups/eskigrup')).status, 401);
  assert.equal((await call('GET', '/groups/eskigrup', undefined, set.data.token)).status, 200);
});

// --- Socket ---

function connect() {
  return new Promise((resolve, reject) => {
    const s = ioc(origin, { transports: ['websocket'], forceNew: true, reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}

const join = (s, payload) => new Promise((resolve) => s.emit('group:join', payload, resolve));

// Belirtilen süre içinde olay gelirse değerini, gelmezse null döner
const nextEvent = (s, event, ms = 300) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      s.off(event, on);
      resolve(null);
    }, ms);
    function on(v) {
      clearTimeout(timer);
      resolve(v);
    }
    s.once(event, on);
  });

test('socket: anahtarsız katılma reddedilir ve güncelleme dinlenemez', async () => {
  const g = await newGroup();
  const spy = await connect();
  try {
    assert.equal(await join(spy, g.id), false);
    assert.equal(await join(spy, { groupId: g.id, token: 'yanlis' }), false);
    const pending = nextEvent(spy, 'group:update');
    await call('POST', `/groups/${g.id}/expenses`, { payerId: g.ids[0], amount: 10 }, g.token);
    assert.equal(await pending, null);
  } finally {
    spy.close();
  }
});

test('socket: doğru anahtarla güncelleme gelir; PIN değişince oturum kilitlenir', async () => {
  const g = await newGroup('101010');
  const member = await connect();
  try {
    assert.equal(await join(member, { groupId: g.id, token: g.token }), true);

    const upd = nextEvent(member, 'group:update');
    await call('POST', `/groups/${g.id}/expenses`, { payerId: g.ids[0], amount: 10 }, g.token);
    assert.equal((await upd).expenses.length, 1);

    // Başka bir cihaz PIN'i değiştirir
    const other = (await call('POST', `/groups/${g.id}/unlock`, { pin: '101010' })).data.token;
    const locked = nextEvent(member, 'group:locked');
    const newToken = (await call('PUT', `/groups/${g.id}/pin`, { pin: '202020' }, other)).data.token;
    assert.equal(await locked, g.id);

    const after = nextEvent(member, 'group:update');
    await call('POST', `/groups/${g.id}/expenses`, { payerId: g.ids[0], amount: 5 }, newToken);
    assert.equal(await after, null);
  } finally {
    member.close();
  }
});
