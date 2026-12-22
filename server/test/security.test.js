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

import jwt from 'jsonwebtoken';
import { sign, allow } from '../src/middleware/auth.js';
import { Customer } from '../src/models/index.js';

test('login tokens: only HS256 signed with our secret and current tokenVersion are accepted', async (t) => {
  process.env.SESSION_SECRET = 'x'.repeat(40);
  let version = 0;
  t.mock.method(Customer, 'findById', (id) => {
    const promise = id === 'bad-id'
      ? Promise.reject(Object.assign(new Error('Cast failed'), { name: 'CastError' }))
      : Promise.resolve({ id, tokenVersion: version });
    promise.select = () => promise;
    return promise;
  });
  const check = async (token, roles = ['upi']) => {
    let out = 'next';
    const res = { status: (c) => ({ json: () => { out = c; } }) };
    await allow(...roles)({ headers: { authorization: `Bearer ${token}` } }, res, () => { out = 'next'; });
    return out;
  };
  const validToken = sign('1', 'upi', 0);
  assert.equal(await check(validToken), 'next');
  assert.equal(await check(validToken, ['manager']), 403);
  assert.equal(await check(jwt.sign({ id: '1', role: 'upi' }, 'x'.repeat(40), { algorithm: 'HS512' })), 401);
  assert.equal(await check(jwt.sign({ id: '1', role: 'upi' }, 'wrong')), 401);
  assert.equal(await check(jwt.sign({ id: '1', role: 'upi' }, '', { algorithm: 'none' })), 401);
  assert.equal(await check(sign('bad-id', 'upi', 0)), 401);
  // Bumping tokenVersion immediately revokes earlier JWTs
  version = 1;
  assert.equal(await check(validToken), 401);
  assert.equal(await check(sign('1', 'upi', 1)), 'next');
});
