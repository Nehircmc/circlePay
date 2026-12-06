import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCents, isEvenSplit } from '../src/lib/money.ts';

test('parseCents', () => {
  assert.equal(parseCents('12,5'), 1250);
  assert.equal(parseCents(' 12.50 '), 1250);
  assert.equal(parseCents('0.01'), 1);
  for (const v of ['', '0', '-3', 'abc', '1.234', '1,2,3', '1e3']) assert.equal(parseCents(v), null, v);
});

test('isEvenSplit', () => {
  assert.equal(isEvenSplit([33.34, 33.33, 33.33]), true);
  assert.equal(isEvenSplit([20, 50.5, 29.5]), false);
  assert.equal(isEvenSplit([]), true);
});
