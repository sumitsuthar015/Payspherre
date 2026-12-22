import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDob, isAdult } from '../src/utils/lib.js';

const now = new Date('2026-12-22T10:00:00Z');
test('date of birth: only real past dates', () => {
  assert.ok(parseDob('2000-02-29', now));
  for (const bad of ['2001-02-29', '2027-01-01', '1800-01-01', '2000-13-01', '01/01/2000', '', null, 5, '2000-1-1']) assert.equal(parseDob(bad, now), null, String(bad));
});
test('18 or older on the birthday itself', () => {
  assert.equal(isAdult(parseDob('2008-12-22', now), now), true);
  assert.equal(isAdult(parseDob('2008-12-23', now), now), false);
  assert.equal(isAdult(parseDob('2010-01-01', now), now), false);
  assert.equal(isAdult(parseDob('1990-05-05', now), now), true);
  assert.equal(isAdult(undefined, now), false);
});
