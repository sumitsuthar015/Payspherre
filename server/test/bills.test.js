import test from 'node:test';
import assert from 'node:assert/strict';
import { isBillRef, demoBill } from '../src/utils/lib.js';

test('bill reference numbers are checked per biller', () => {
  assert.ok(isBillRef('mobile', '9000000000'));
  assert.ok(isBillRef('electricity', '12345678'));
  assert.ok(isBillRef('fastag', 'MH01AB1234'));
  assert.ok(isBillRef('broadband', 'ABC123'));
  assert.ok(!isBillRef('mobile', '12345'));
  assert.ok(!isBillRef('fastag', 'hello'));
  assert.ok(!isBillRef('toString', '123456'));
});

test('demo bill is stable within a month and has a positive amount', () => {
  const a = demoBill('Metro Demo Energy', '12345678', new Date('2026-12-05'));
  assert.deepEqual(a, demoBill('Metro Demo Energy', '12345678', new Date('2026-12-20')));
  assert.ok(Number.isSafeInteger(a.amountPaise) && a.amountPaise > 0);
});
