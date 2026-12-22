import test from 'node:test';
import assert from 'node:assert/strict';
import { redis } from '../src/config/redis.js';
import { loginLimit, apiLimit, checkSecretAttempt, failSecretAttempt, clearSecretAttempt } from '../src/middleware/rateLimit.js';

const store = new Map();
redis.incr = async (k) => { store.set(k, (store.get(k) || 0) + 1); return store.get(k); };
redis.get = async (k) => store.has(k) ? String(store.get(k)) : null;
redis.del = async (k) => { store.delete(k); return 1; };
redis.expire = async () => true;

const run = async (mw, req) => { try { await mw(req, {}, () => {}); return 'ok'; } catch (e) { return e.status; } };

test('login limit: per IP+user and per user across many IPs', async () => {
  store.clear();
  for (let i = 0; i < 10; i++) assert.equal(await run(loginLimit, { ip: '1.1.1.1', body: { mobile: '9000000001' } }), 'ok');
  assert.equal(await run(loginLimit, { ip: '1.1.1.1', body: { mobile: '9000000001' } }), 429);
  store.clear();
  let blocked = 0;
  for (let i = 0; i < 40; i++) if ((await run(loginLimit, { ip: `10.0.0.${i}`, body: { username: 'manager1' } })) === 429) blocked++;
  assert.equal(blocked, 10);
});

test('api limit: 300 a minute per IP', async () => {
  store.clear();
  for (let i = 0; i < 300; i++) assert.equal(await run(apiLimit, { ip: '2.2.2.2' }), 'ok');
  assert.equal(await run(apiLimit, { ip: '2.2.2.2' }), 429);
  assert.equal(await run(apiLimit, { ip: '3.3.3.3' }), 'ok');
});

test('secret attempt limit enforces daily cap and resets on success', async () => {
  store.clear();
  for (let i = 0; i < 20; i++) await failSecretAttempt('pin', 'cust1');
  await assert.rejects(checkSecretAttempt('pin', 'cust1'), (e) => e.status === 429);
  await clearSecretAttempt('pin', 'cust1');
  await checkSecretAttempt('pin', 'cust1');
});
