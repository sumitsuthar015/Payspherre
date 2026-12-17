import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.NODE_ENV = 'test';

const { isAppPin, isWeakPin, hashAppPin, checkAppPin } = await import('../src/services/appLock.js');
const { createApp } = await import('../src/app.js');
const { sign, signLock } = await import('../src/middleware/auth.js');
const { redis } = await import('../src/config/redis.js');
const { Customer } = await import('../src/models/index.js');

test('app PIN rules', () => {
  assert.ok(isAppPin('4827'));
  for (const bad of ['123', '12345', 'abcd', '', 4827, null]) assert.equal(isAppPin(bad), false);
  for (const weak of ['0000', '1234', '4321', '7777']) assert.ok(isWeakPin(weak));
  assert.equal(isWeakPin('4827'), false);
});

test('stored PIN is a keyed hash that depends on the person and the server secret', async () => {
  const hash = await hashAppPin('cust1', '4827');
  assert.ok(!hash.includes('4827'));
  assert.ok(await checkAppPin('cust1', '4827', hash));
  assert.equal(await checkAppPin('cust1', '4828', hash), false);
  assert.equal(await checkAppPin('cust2', '4827', hash), false); // same PIN, other person
  assert.equal(await checkAppPin('cust1', '4827', undefined), false);
  const before = process.env.APP_PIN_PEPPER;
  process.env.APP_PIN_PEPPER = 'another-server-secret';
  assert.equal(await checkAppPin('cust1', '4827', hash), false); // a leaked database alone is not enough
  if (before === undefined) delete process.env.APP_PIN_PEPPER; else process.env.APP_PIN_PEPPER = before;
});

// ---- HTTP flow with the database and Redis replaced by small stand-ins ----
const counts = new Map();
redis.incr = async (k) => { const n = (counts.get(k) || 0) + 1; counts.set(k, n); return n; };
redis.expire = async () => 1;
redis.del = async (k) => { counts.delete(k); return 1; };

const doc = { id: 'cust1', appPinHash: undefined, appPinVersion: 0, async save() {} };
Customer.findById = (id) => { const p = Promise.resolve(id === 'cust1' ? doc : null); p.select = () => p; return p; };

async function serve(t) {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise((r) => server.close(r)));
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/upi/app-pin`;
  return async (path, token, body) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
}

test('set, unlock, wrong guesses, change and remove', async (t) => {
  const call = await serve(t);
  const session = sign('cust1', 'upi');

  assert.equal((await call('/set', session, { pin: '1234' })).status, 400);        // too easy
  assert.equal((await call('/set', session, { pin: '12' })).status, 400);          // not 4 digits
  const set = await call('/set', session, { pin: '4827' });
  assert.equal(set.status, 200);
  assert.ok(set.data.lockToken);
  assert.ok(doc.appPinHash && !doc.appPinHash.includes('4827'));
  assert.equal((await call('/set', session, { pin: '5938' })).status, 409);         // already set

  const lock = set.data.lockToken;
  assert.equal((await call('/unlock', session, { pin: '4827' })).status, 403);      // a normal session token cannot unlock
  const ok = await call('/unlock', lock, { pin: '4827' });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);

  for (let i = 0; i < 5; i++) assert.equal((await call('/unlock', lock, { pin: '9999' })).status, 401);
  assert.equal((await call('/unlock', lock, { pin: '9999' })).status, 429);         // locked out after 5 wrong tries
  counts.clear();

  const changed = await call('/change', session, { oldPin: '4827', newPin: '5938' });
  assert.equal(changed.status, 200);
  assert.equal((await call('/unlock', lock, { pin: '5938' })).status, 401);         // old lock token no longer works
  assert.equal((await call('/unlock', changed.data.lockToken, { pin: '5938' })).status, 200);
  assert.equal((await call('/change', session, { oldPin: '0001', newPin: '6049' })).status, 401);

  assert.equal((await call('/remove', session, { pin: '1357' })).status, 401);
  assert.equal((await call('/remove', session, { pin: '5938' })).status, 200);
  assert.equal(doc.appPinHash, undefined);
  assert.equal((await call('/unlock', changed.data.lockToken, { pin: '5938' })).status, 401);
});

test('a lock token cannot be used for anything but unlocking', async (t) => {
  const call = await serve(t);
  assert.equal((await call('/set', signLock('cust1', 1), { pin: '4827' })).status, 403);
  assert.equal((await call('/set', 'garbage', { pin: '4827' })).status, 401);
});
