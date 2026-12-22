import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.BREVO_API_KEY = 'test-key';
process.env.BREVO_SENDER_EMAIL = 'sender@example.test';
process.env.NODE_ENV = 'test';

const { issueOtp, verifyOtp, MAX_TRIES } = await import('../src/services/otp.js');
const { sendEmail, sendSecurityAlert } = await import('../src/services/email.js');

// Tiny in-memory stand-in for Redis
function fakeStore() {
  const data = new Map();
  return {
    data,
    async set(k, v, o = {}) { if (o.NX && data.has(k)) return null; data.set(k, v); return 'OK'; },
    async get(k) { return data.get(k) ?? null; },
    async del(k) { data.delete(k); return 1; },
    async incr(k) { const n = Number(data.get(k) || 0) + 1; data.set(k, String(n)); return n; },
    async decr(k) { const n = Number(data.get(k) || 0) - 1; data.set(k, String(n)); return n; },
    async expire() { return 1; },
  };
}
const setup = () => {
  const store = fakeStore();
  const mails = [];
  const mail = async (m) => { mails.push(m); };
  const code = () => mails.at(-1).text.match(/OTP is (\d{6})/)[1];
  return { store, mails, mail, code, deps: { store, mail } };
};

test('a code is emailed, works once, and is not stored in plain', async () => {
  const { store, mails, code, deps } = setup();
  await issueOtp('asha@example.test', deps);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'asha@example.test');
  assert.ok(![...store.data.values()].some((v) => v === code()));
  assert.equal(await verifyOtp('asha@example.test', code(), deps), true);
  assert.equal(await verifyOtp('asha@example.test', code(), deps), false);
});

test('wrong codes are limited and then the code is thrown away', async () => {
  const { code, deps } = setup();
  await issueOtp('a@example.test', deps);
  const wrong = code() === '000000' ? '111111' : '000000';
  for (let i = 0; i < MAX_TRIES; i++) assert.equal(await verifyOtp('a@example.test', wrong, deps), false);
  assert.equal(await verifyOtp('a@example.test', code(), deps), false);
});

test('asking again too fast is refused', async () => {
  const { deps } = setup();
  await issueOtp('a@example.test', deps);
  await assert.rejects(issueOtp('a@example.test', deps), (e) => e.status === 429);
});

test('a failed email leaves nothing behind and allows a retry', async () => {
  const { store, deps } = setup();
  const failing = { store, mail: async () => { const e = new Error('down'); e.status = 503; throw e; } };
  await assert.rejects(issueOtp('a@example.test', failing), (e) => e.status === 503);
  assert.equal(await store.get('otp:a@example.test'), null);
  await issueOtp('a@example.test', deps);
});

test('Brevo request carries the key and the right fields', async (t) => {
  let seen;
  t.mock.method(globalThis, 'fetch', async (url, init) => { seen = { url, init }; return { ok: true }; });
  await sendEmail({ to: 'x@example.test', subject: 'Hi', text: 'Body' });
  assert.equal(seen.url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(seen.init.headers['api-key'], 'test-key');
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.to, [{ email: 'x@example.test' }]);
  assert.equal(body.sender.email, 'sender@example.test');
});

test('a Brevo error becomes a safe 503 without leaking provider details', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 401, json: async () => ({ message: 'Key not found' }) }));
  await assert.rejects(
    sendEmail({ to: 'x@example.test', subject: 'Hi', text: 'Body' }),
    (e) => e.status === 503 && !e.message.includes('Key not found') && !e.message.includes('Brevo'),
  );
});

test('email-change OTPs are isolated from login OTPs', async () => {
  const { code, deps } = setup();
  await issueOtp('asha@example.test', { ...deps, purpose: 'email-change' });
  const emailCode = code();
  assert.equal(await verifyOtp('asha@example.test', emailCode, deps), false);
  assert.equal(await verifyOtp('asha@example.test', emailCode, { ...deps, purpose: 'email-change' }), true);
});

test('sendSecurityAlert does not throw when mail delivery fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  await sendSecurityAlert({
    to: 'asha@example.test',
    subject: 'Alert',
    text: 'Test',
    mail: async () => { throw new Error('mail down'); },
  });
});
