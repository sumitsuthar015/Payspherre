import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.BREVO_API_KEY = 'test-key';
process.env.BREVO_SENDER_EMAIL = 'sender@example.test';
process.env.NODE_ENV ||= 'test';

const [
  { createApp },
  { sign },
  { issueOtp, verifyOtp },
] = await Promise.all([
  import('../src/app.js'),
  import('../src/middleware/auth.js'),
  import('../src/services/otp.js'),
]);

function fakeStore() {
  const data = new Map();
  return {
    async set(k, v, o = {}) { if (o.NX && data.has(k)) return null; data.set(k, v); return 'OK'; },
    async get(k) { return data.get(k) ?? null; },
    async del(k) { data.delete(k); return 1; },
    async incr(k) { const n = Number(data.get(k) || 0) + 1; data.set(k, String(n)); return n; },
    async decr(k) { const n = Number(data.get(k) || 0) - 1; data.set(k, String(n)); return n; },
    async expire() { return 1; },
  };
}

test('unfreeze OTPs use isolated purpose namespace and unfreeze subject text', async () => {
  const store = fakeStore();
  const mails = [];
  const mail = async (m) => { mails.push(m); };
  await issueOtp('asha@example.test', { store, mail, purpose: 'unfreeze' });
  assert.match(mails[0].subject, /unfreeze/i);
  const code = mails[0].text.match(/OTP is (\d{6})/)[1];
  assert.equal(await verifyOtp('asha@example.test', code, { store, mail, purpose: 'login' }), false);
  assert.equal(await verifyOtp('asha@example.test', code, { store, mail, purpose: 'unfreeze' }), true);
});

test('unfreeze routes enforce authentication and manager role for approval/rejection', async (t) => {
  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;
  t.after(() => new Promise((r) => server.close(r)));

  const upiToken = sign('507f1f77bcf86cd799439001', 'upi', 0);
  const empToken = sign('507f1f77bcf86cd799439002', 'employee', 0);
  const call = (path, opts = {}) => fetch(`${base}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });

  // Unauthenticated blocked
  assert.equal((await call('/upi/unfreeze-requests')).status, 401);
  assert.equal((await call('/admin/unfreeze-requests')).status, 401);

  // Customer cannot hit staff unfreeze queue
  assert.equal((await call('/admin/unfreeze-requests', { headers: { Authorization: `Bearer ${upiToken}` } })).status, 403);

  // Employee cannot approve or reject unfreeze requests (manager only)
  assert.equal((await call('/admin/unfreeze-requests/507f1f77bcf86cd799439099/approve', {
    method: 'POST',
    headers: { Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({ decisionNote: 'nope' }),
  })).status, 403);
  assert.equal((await call('/admin/unfreeze-requests/507f1f77bcf86cd799439099/reject', {
    method: 'POST',
    headers: { Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({ decisionNote: 'nope' }),
  })).status, 403);
});
