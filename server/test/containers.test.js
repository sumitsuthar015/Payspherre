import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.NODE_ENV ||= 'test';

const [
  { evaluateRefundLogs, getUserContainer, invalidateUserContainer },
  { redis },
  { createApp },
  { sign },
  models,
] = await Promise.all([
  import('../src/services/containers.js'),
  import('../src/config/redis.js'),
  import('../src/app.js'),
  import('../src/middleware/auth.js'),
  import('../src/models/index.js'),
]);

const validPayment = {
  _id: '507f1f77bcf86cd799439011',
  txnId: 'PS-TEST-RFD-1',
  payer: '507f1f77bcf86cd799439001',
  payee: '507f1f77bcf86cd799439002',
  payerAccount: '507f1f77bcf86cd7994390a1',
  payeeAccount: '507f1f77bcf86cd7994390b1',
  amountPaise: 50_000,
  refundedPaise: 0,
  self: false,
  status: 'success',
  state: 'SUCCESS',
};

const switchJournals = [
  {
    purpose: 'PAYMENT_DEBIT',
    bankCode: 'SAHY',
    lines: [
      { accountKind: 'customer', accountId: validPayment.payerAccount, side: 'debit', amountPaise: 50_000 },
      { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'credit', amountPaise: 50_000 },
    ],
  },
  {
    purpose: 'PAYMENT_CREDIT',
    bankCode: 'KONK',
    lines: [
      { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise: 50_000 },
      { accountKind: 'customer', accountId: validPayment.payeeAccount, side: 'credit', amountPaise: 50_000 },
    ],
  },
];

const successEvents = [{ toState: 'INITIATED' }, { toState: 'DEBITED' }, { toState: 'CREDITED' }, { toState: 'SUCCESS' }];

test('evaluateRefundLogs passes for verified switch debit+credit legs and user SUCCESS event', () => {
  const res = evaluateRefundLogs({
    payment: validPayment,
    merchantId: validPayment.payee,
    customerId: validPayment.payer,
    amountPaise: 20_000,
    events: successEvents,
    existingRefunds: [{ amountPaise: 10_000, status: 'SUCCESS' }],
    journals: switchJournals,
    ledgerRows: [{ type: 'debit', amountPaise: 50_000 }, { type: 'credit', amountPaise: 50_000 }],
  });
  assert.equal(res.ok, true);
  assert.equal(res.checks.userLogOk, true);
  assert.equal(res.checks.bankLogOk, true);
  assert.equal(res.checks.debitLegVerified, true);
  assert.equal(res.checks.creditLegVerified, true);
});

test('evaluateRefundLogs passes for legacy balanced BANK_TRANSFER journal', () => {
  const res = evaluateRefundLogs({
    payment: validPayment,
    merchantId: validPayment.payee,
    customerId: validPayment.payer,
    amountPaise: 50_000,
    events: [],
    existingRefunds: [],
    journals: [{
      purpose: 'BANK_TRANSFER',
      bankCode: 'SAHY',
      lines: [
        { accountKind: 'customer', accountId: validPayment.payerAccount, side: 'debit', amountPaise: 50_000 },
        { accountKind: 'customer', accountId: validPayment.payeeAccount, side: 'credit', amountPaise: 50_000 },
      ],
    }],
    ledgerRows: [],
  });
  assert.equal(res.ok, true);
});

test('evaluateRefundLogs blocks refund when user log shows reversal, bad party, or over-refund drift', () => {
  const reversedEvent = evaluateRefundLogs({
    payment: validPayment,
    merchantId: validPayment.payee,
    customerId: validPayment.payer,
    amountPaise: 10_000,
    events: [...successEvents, { toState: 'REVERSED' }],
    journals: switchJournals,
  });
  assert.equal(reversedEvent.ok, false);
  assert.equal(reversedEvent.checks.noReversalEvent, false);

  const wrongMerchant = evaluateRefundLogs({
    payment: validPayment,
    merchantId: '507f1f77bcf86cd799439999',
    customerId: validPayment.payer,
    amountPaise: 10_000,
    events: successEvents,
    journals: switchJournals,
  });
  assert.equal(wrongMerchant.ok, false);
  assert.equal(wrongMerchant.checks.partiesMatched, false);

  // Even if payment.refundedPaise drifted down to 0, append-only Refund records block over-refunding
  const overRefund = evaluateRefundLogs({
    payment: { ...validPayment, refundedPaise: 0 },
    merchantId: validPayment.payee,
    customerId: validPayment.payer,
    amountPaise: 20_000,
    events: successEvents,
    existingRefunds: [{ amountPaise: 40_000, status: 'SUCCESS' }],
    journals: switchJournals,
  });
  assert.equal(overRefund.ok, false);
  assert.equal(overRefund.checks.refundWithinCap, false);
});

test('evaluateRefundLogs blocks refund when bank log is missing credit leg, mismatched amount, or reversed', () => {
  const missingCredit = evaluateRefundLogs({
    payment: validPayment,
    merchantId: validPayment.payee,
    customerId: validPayment.payer,
    amountPaise: 10_000,
    events: successEvents,
    journals: [switchJournals[0]],
  });
  assert.equal(missingCredit.ok, false);
  assert.equal(missingCredit.checks.creditLegVerified, false);

  const wrongAmount = evaluateRefundLogs({
    payment: validPayment,
    merchantId: validPayment.payee,
    customerId: validPayment.payer,
    amountPaise: 10_000,
    events: successEvents,
    journals: [
      switchJournals[0],
      {
        ...switchJournals[1],
        lines: [
          { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise: 40_000 },
          { accountKind: 'customer', accountId: validPayment.payeeAccount, side: 'credit', amountPaise: 40_000 },
        ],
      },
    ],
  });
  assert.equal(wrongAmount.ok, false);
  assert.equal(wrongAmount.checks.creditLegVerified, false);

  const reversedBank = evaluateRefundLogs({
    payment: validPayment,
    merchantId: validPayment.payee,
    customerId: validPayment.payer,
    amountPaise: 10_000,
    events: successEvents,
    journals: [...switchJournals, { purpose: 'PAYMENT_REVERSAL', bankCode: 'SAHY', lines: [] }],
  });
  assert.equal(reversedBank.ok, false);
  assert.equal(reversedBank.checks.noReversalJournal, false);
});

function chainable(value) {
  const p = Promise.resolve(value);
  p.select = () => p;
  p.sort = () => p;
  p.limit = () => p;
  p.lean = () => p;
  return p;
}

test('getUserContainer hashes email/mobile Redis keys, excludes secrets, caches, invalidates, and falls back when Redis fails', async (t) => {
  const store = new Map();
  const prevReady = Object.getOwnPropertyDescriptor(redis, 'isReady');
  const prevGet = redis.get;
  const prevSet = redis.set;
  const prevDel = redis.del;
  Object.defineProperty(redis, 'isReady', { configurable: true, get: () => true });
  redis.get = async (k) => store.get(k) ?? null;
  redis.set = async (k, v) => { store.set(k, v); return 'OK'; };
  redis.del = async (keys) => {
    for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    return 1;
  };
  t.after(() => {
    if (prevReady) Object.defineProperty(redis, 'isReady', prevReady);
    else delete redis.isReady;
    redis.get = prevGet;
    redis.set = prevSet;
    redis.del = prevDel;
  });

  const userId = '507f1f77bcf86cd799439055';
  const email = 'alice.secret@example.test';
  const mobile = '9876543210';

  t.mock.method(models.Customer, 'findOne', (q) => chainable(q.email === email || q.mobile === mobile ? { _id: userId } : null));
  t.mock.method(models.Customer, 'findById', () => chainable({
    _id: userId,
    name: 'Alice',
    mobile,
    email,
    passwordHash: 'SHOULD_NEVER_APPEAR',
    appPinHash: 'SHOULD_NEVER_APPEAR',
    isMerchant: false,
    merchantVerified: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  }));
  t.mock.method(models.UpiProfile, 'findOne', () => chainable({ upiId: 'alice@paysphere', links: [{ account: '507f1f77bcf86cd7994390c1', pinHash: 'NEVER' }] }));
  t.mock.method(models.Account, 'find', () => chainable([{
    _id: '507f1f77bcf86cd7994390c1',
    bankCode: 'SAHY',
    accountType: 'SAVINGS',
    status: 'active',
    accountNumber: '1111222233339663',
    ifsc: 'SAHY0000001',
    balancePaise: 100_000,
    card: { number: '4111111111119663', cvvHash: 'NEVER' },
  }]));
  t.mock.method(models.Payment, 'find', () => chainable([]));
  t.mock.method(models.Refund, 'find', () => chainable([]));
  t.mock.method(models.Dispute, 'find', () => chainable([]));

  const first = await getUserContainer(email);
  assert.equal(first.matchedBy, 'email');
  assert.equal(first.source, 'db');
  assert.equal(first.profile.name, 'Alice');
  assert.equal(first.accounts[0].last4, '9663');

  // Verify raw email/mobile never appear in Redis key names and secrets are excluded from cached value
  for (const [k, v] of store.entries()) {
    assert.ok(!k.includes(email), 'raw email must not appear in Redis key');
    assert.ok(!k.includes(mobile), 'raw mobile must not appear in Redis key');
    assert.ok(!v.includes('SHOULD_NEVER_APPEAR'), 'secret hash must not be cached');
    assert.ok(!v.includes('4111111111119663'), 'full card number must not be cached');
    assert.ok(!v.includes('NEVER'), 'pin/cvv hash must not be cached');
  }

  // Second lookup by mobile hits Redis snapshot + hashed mobile index
  const second = await getUserContainer(mobile);
  assert.equal(second.matchedBy, 'mobile');
  assert.equal(second.source, 'redis-cache+db');
  assert.equal(second.indexHit, true);

  // Invalidate clears snapshot and hashed index keys
  await invalidateUserContainer(userId, { email, mobile });
  assert.equal(store.size, 0);

  // UPI ID and raw ObjectId must NOT resolve user containers
  assert.equal(await getUserContainer('alice@paysphere'), null);
  assert.equal(await getUserContainer(userId), null);

  // Redis failure gracefully falls back to DB instead of crashing
  redis.get = async () => { throw new Error('Redis down'); };
  redis.set = async () => { throw new Error('Redis down'); };
  const fallback = await getUserContainer(email);
  assert.equal(fallback.source, 'db');
  assert.equal(fallback.profile.email, email);
});

test('staff container endpoints enforce RBAC and validate inputs', async (t) => {
  t.mock.method(models.Staff, 'findById', (id) => chainable({ id, tokenVersion: 0 }));
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = await new Promise((resolve) => server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api`)));

  const customerToken = sign('507f1f77bcf86cd799439001', 'upi');
  const employeeToken = sign('507f1f77bcf86cd799439009', 'employee');

  const anon = await fetch(`${base}/admin/containers/user?q=9876543210`);
  const asCustomer = await fetch(`${base}/admin/containers/user?q=9876543210`, { headers: { Authorization: `Bearer ${customerToken}` } });
  const missingQuery = await fetch(`${base}/admin/containers/user`, { headers: { Authorization: `Bearer ${employeeToken}` } });
  const upiRejected = await fetch(`${base}/admin/containers/user?q=alice@paysphere`, { headers: { Authorization: `Bearer ${employeeToken}` } });
  const idRejected = await fetch(`${base}/admin/containers/user?q=507f1f77bcf86cd799439001`, { headers: { Authorization: `Bearer ${employeeToken}` } });
  const badBank = await fetch(`${base}/admin/containers/bank/FAKE`, { headers: { Authorization: `Bearer ${employeeToken}` } });

  assert.equal(anon.status, 401);
  assert.equal(asCustomer.status, 403);
  assert.equal(missingQuery.status, 400);
  assert.equal(upiRejected.status, 400);
  assert.equal(idRejected.status, 400);
  assert.equal(badBank.status, 404);
});
