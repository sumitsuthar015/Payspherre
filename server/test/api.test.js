import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.NODE_ENV ||= 'test';
process.env.BREVO_API_KEY = 'test-key';
process.env.BREVO_SENDER_EMAIL = 'sender@example.test';

const [{ createApp }, { sign }, { redis }, mongooseModule, bcryptModule, modelModule] = await Promise.all([
  import('../src/app.js'), import('../src/middleware/auth.js'), import('../src/config/redis.js'),
  import('mongoose'), import('bcryptjs'), import('../src/models/index.js'),
]);
const mongoose = mongooseModule.default;

function serve(t) {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return new Promise((resolve) => server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api`)));
}

async function request(base, path, { token, body } = {}) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

test('admin endpoints enforce roles before handling requests', async (t) => {
  t.mock.method(modelModule.Staff, 'findById', (id) => {
    const p = Promise.resolve({ id, tokenVersion: 0 });
    p.select = () => p;
    return p;
  });
  const base = await serve(t);
  const employee = sign('employee-test-id', 'employee');
  const anonymous = await request(base, '/admin/audit');
  const denied = await request(base, '/admin/audit', { token: employee });
  const invalid = await request(base, '/admin/staff', { token: sign('manager-test-id', 'manager'), body: { username: 'x', password: 'short', role: 'employee' } });
  assert.equal(anonymous.status, 401);
  assert.equal(denied.status, 403);
  assert.equal(invalid.status, 400);
});

test('bank registration and account routes require the right role', async (t) => {
  const base = await serve(t);
  const noToken = await request(base, '/bank/accounts');
  const staffToken = sign('employee-test-id', 'employee');
  const wrongRole = await request(base, '/bank/accounts', { token: staffToken });
  assert.equal(noToken.status, 401);
  assert.equal(wrongRole.status, 403);
});

const testMongoUri = process.env.TEST_MONGO_URI;
test('API payment debits and credits accounts in a database transaction', { skip: !testMongoUri && 'Set TEST_MONGO_URI to a disposable MongoDB replica set' }, async (t) => {
  const { Customer, Staff, Account, Payment } = modelModule;
  const values = new Map();
  let counts = new Map();
  redis.incr = async (key) => { const n = (counts.get(key) || 0) + 1; counts.set(key, n); return n; };
  redis.expire = async () => 1;
  redis.set = async (key, value) => { values.set(key, value); return 'OK'; };
  redis.get = async (key) => values.get(key) ?? null;
  redis.del = async (key) => { values.delete(key); counts.delete(key); return 1; };

  await mongoose.connect(testMongoUri, { dbName: 'paysphere_api_test' });
  await mongoose.connection.dropDatabase();
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); counts = new Map(); });
  const base = await serve(t);

  const employee = await Staff.create({ username: 'test-employee', role: 'employee', passwordHash: await bcryptModule.default.hash('employee-pass-123', 4) });
  const manager = await Staff.create({ username: 'test-manager', role: 'manager', passwordHash: await bcryptModule.default.hash('manager-pass-123', 4) });
  const openCustomer = async (name, mobile, email) => {
    const registered = await request(base, '/bank/register', { body: { name, mobile, email, dob: '1995-06-15', password: 'customer-pass-123' } });
    assert.equal(registered.status, 201);
    const accountResult = await request(base, '/bank/accounts', { token: registered.data.token, body: { bankCode: 'SAHY' } });
    assert.equal(accountResult.status, 201);
    return { token: registered.data.token, mobile, email, account: accountResult.data };
  };
  const sender = await openCustomer('Test Sender', '9000000701', 'sender@example.test');
  const receiver = await openCustomer('Test Receiver', '9000000702', 'receiver@example.test');

  const deposit = await request(base, '/admin/deposits', { token: sign(employee.id, 'employee'), body: { accountNumber: sender.account.accountNumber, amountPaise: 50000 } });
  assert.equal(deposit.status, 201);
  const approved = await request(base, `/admin/deposits/${deposit.data._id}/approve`, { token: sign(manager.id, 'manager'), body: {} });
  assert.equal(approved.status, 200);

  // Brevo is replaced by a stub that remembers the last email, so the test can read the OTP from it
  const realFetch = globalThis.fetch;
  let lastMail;
  globalThis.fetch = async (url, init) => String(url).startsWith('https://api.brevo.com')
    ? (lastMail = JSON.parse(init.body), { ok: true })
    : realFetch(url, init);
  t.after(() => { globalThis.fetch = realFetch; });

  const loginUpi = async (email, account) => {
    const sent = await request(base, '/upi/otp', { body: { email } });
    assert.equal(sent.status, 200);
    const otp = lastMail.textContent.match(/OTP is (\d{6})/)[1];
    const verified = await request(base, '/upi/verify', { body: { email, otp } });
    const linked = await request(base, '/upi/link', { token: verified.data.token, body: {
      accountId: account.id, last6: account.card.number.slice(-6), expiry: account.card.expiry, pin: '123456',
    } });
    assert.equal(linked.status, 200);
    return { token: verified.data.token, upiId: linked.data.upiId };
  };
  const senderUpi = await loginUpi(sender.email, sender.account);
  const receiverUpi = await loginUpi(receiver.email, receiver.account);
  const paid = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 1250, pin: '123456', requestId: 'api-test-payment-1',
  } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.status, 'success');
  const senderAccounts = await request(base, '/bank/accounts', { token: sender.token });
  const receiverAccounts = await request(base, '/bank/accounts', { token: receiver.token });
  assert.equal(senderAccounts.data[0].balancePaise, 48_750);
  assert.equal(receiverAccounts.data[0].balancePaise, 1_250);
  assert.equal(await Payment.countDocuments({ requestId: 'api-test-payment-1' }), 1);
  assert.ok(await Customer.findOne({ mobile: sender.mobile }));
});
