import test from 'node:test';
import assert from 'node:assert/strict';
import { originCheck } from '../src/middleware/security.js';

const run = (method, origin, allowed) => {
  process.env.ALLOWED_ORIGIN = allowed;
  let status = 200;
  const res = { status(c) { status = c; return this; }, json() {} };
  originCheck({ method, get: () => origin }, res, () => {});
  return status;
};

test('origin check blocks other sites only when configured', () => {
  assert.equal(run('POST', 'https://evil.test', ''), 200);
  assert.equal(run('POST', 'https://evil.test', 'https://pay.test'), 403);
  assert.equal(run('POST', 'https://pay.test', 'https://pay.test'), 200);
  assert.equal(run('GET', 'https://evil.test', 'https://pay.test'), 200);
  assert.equal(run('POST', undefined, 'https://pay.test'), 200);
});
