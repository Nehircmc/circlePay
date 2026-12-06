const test = require('node:test');
const assert = require('node:assert/strict');
const { toCents, fromCents, splitEvenly } = require('./money');

test('toCents: geçerli tutarlar', () => {
  assert.equal(toCents(12.5), 1250);
  assert.equal(toCents('12,50'), 1250);
  assert.equal(toCents(' 7 '), 700);
  assert.equal(toCents(0.1 + 0.2), 30); // float hatası yutulur
  assert.equal(toCents(19.99), 1999);
});

test('toCents: geçersiz tutarlar null döner', () => {
  for (const v of [0, -5, '', '  ', 'abc', null, undefined, NaN, Infinity, true, 12.345, 1e12, {}, []]) {
    assert.equal(toCents(v), null, `değer: ${String(v)}`);
  }
});

test('fromCents', () => {
  assert.equal(fromCents(1250), 12.5);
  assert.equal(fromCents(1), 0.01);
});

test('splitEvenly: toplam korunur, fark en fazla 1 kuruş', () => {
  assert.deepEqual(splitEvenly(10000, 3), [3334, 3333, 3333]);
  assert.deepEqual(splitEvenly(1, 3), [1, 0, 0]);
  for (const [total, n] of [[9999, 7], [1, 1], [123457, 13]]) {
    const parts = splitEvenly(total, n);
    assert.equal(parts.reduce((a, b) => a + b, 0), total);
    assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
  }
});
