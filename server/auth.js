// Grup PIN'i: PIN'in kendisi saklanmaz (scrypt + tuz). Doğru PIN girilince cihaza bir
// erişim anahtarı (token) verilir. Token, grubun mevcut PIN özetine bağlıdır; PIN
// değişince eski token'ların hepsi kendiliğinden geçersiz olur.
const crypto = require('crypto');
const db = require('./db');

const PIN_RE = /^\d{6,12}$/;

function getSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // Tanımlı değilse bir kez üretilip veritabanında saklanır (yeniden başlatınca oturumlar düşmesin)
  const row = db.prepare("SELECT value FROM settings WHERE key = 'token_secret'").get();
  if (row) return row.value;
  const secret = crypto.randomBytes(32).toString('hex');
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('token_secret', ?)").run(secret);
  return db.prepare("SELECT value FROM settings WHERE key = 'token_secret'").get().value;
}

const SECRET = getSecret();

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pin, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPin(pin, stored) {
  if (typeof pin !== 'string' || !stored) return false;
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(pin, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function makeToken(groupId, pinHash) {
  return crypto.createHmac('sha256', SECRET).update(`${groupId}:${pinHash}`).digest('base64url');
}

// PIN'siz grupta herkes erişir; PIN'li grupta geçerli token gerekir
function hasAccess(group, token) {
  if (!group.pin_hash) return true;
  if (typeof token !== 'string' || token.length > 100) return false;
  const expected = Buffer.from(makeToken(group.id, group.pin_hash));
  const given = Buffer.from(token);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Yanlış PIN denemelerini sınırlar (bellek içi; tek sunucu süreci için).
// Aynı adres+grup için 15 dakikada 5, bir grup için tüm adreslerden 15 dakikada 50 yanlış deneme.
function createAttemptLimiter({ perClient = 5, perGroup = 50, windowMs = 15 * 60 * 1000, now = Date.now } = {}) {
  const fails = new Map(); // anahtar -> zaman damgaları

  function recent(key) {
    const cutoff = now() - windowMs;
    const list = (fails.get(key) || []).filter((t) => t > cutoff);
    if (list.length) fails.set(key, list);
    else fails.delete(key);
    return list;
  }

  return {
    // Engelliyse kaç saniye sonra tekrar denenebileceğini, değilse 0 döner
    blockedFor(groupId, clientKey) {
      for (const [key, limit] of [[`c:${groupId}:${clientKey}`, perClient], [`g:${groupId}`, perGroup]]) {
        const list = recent(key);
        if (list.length >= limit) return Math.ceil((list[0] + windowMs - now()) / 1000);
      }
      return 0;
    },
    recordFailure(groupId, clientKey) {
      for (const key of [`c:${groupId}:${clientKey}`, `g:${groupId}`]) {
        recent(key);
        fails.set(key, [...(fails.get(key) || []), now()]);
      }
    },
    reset(groupId, clientKey) {
      fails.delete(`c:${groupId}:${clientKey}`);
    },
  };
}

module.exports = { PIN_RE, hashPin, verifyPin, makeToken, hasAccess, createAttemptLimiter };
