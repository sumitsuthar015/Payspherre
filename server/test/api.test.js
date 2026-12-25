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

async function request(base, path, { token, body, method } = {}) {
  const response = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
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
    return { token: registered.data.token, name, mobile, email, account: accountResult.data };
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
    assert.equal(linked.status, 200, `UPI link failed: ${JSON.stringify(linked.data)}`);
    return { token: verified.data.token, upiId: linked.data.upiId };
  };
  const senderUpi = await loginUpi(sender.email, sender.account);
  const receiverUpi = await loginUpi(receiver.email, receiver.account);
  const paid = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 1250, pin: '123456', requestId: 'api-test-payment-1',
  } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.status, 'success');
  assert.equal(paid.data.state, 'SUCCESS');
  assert.ok(paid.data.txnId);
  assert.ok(paid.data.switchRefId);
  assert.equal(paid.data.remitterBankCode, 'SAHY');
  assert.equal(paid.data.beneficiaryBankCode, 'SAHY');

  // Switch Phase 1: SwitchTransaction & redacted ServiceMessageLog hop trace recorded
  const switchRow = await modelModule.SwitchTransaction.findOne({ txnId: paid.data.txnId }).lean();
  assert.ok(switchRow);
  assert.equal(switchRow.switchRefId, paid.data.switchRefId);
  assert.equal(switchRow.state, 'SUCCESS');
  const hops = await modelModule.ServiceMessageLog.find({ txnId: paid.data.txnId }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(hops.map((h) => h.msgType), ['ReqPay', 'ReqDebit', 'RespDebit', 'ReqCredit', 'RespCredit', 'RespPay']);
  assert.ok(hops.every((h) => h.verified === true));
  assert.ok(!JSON.stringify(hops).includes('123456'));

  // Wrong PIN returns 400 and does NOT consume idempotencyKey so retrying with the same requestId succeeds
  const badPinPay = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 100, pin: '000000', requestId: 'api-test-pin-retry-1',
  } });
  assert.equal(badPinPay.status, 400);
  const retriedPinPay = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 100, pin: '123456', requestId: 'api-test-pin-retry-1',
  } });
  assert.equal(retriedPinPay.status, 200);
  assert.equal(retriedPinPay.data.state, 'SUCCESS');

  // Idempotent replay: 3 simultaneous calls with the same requestId never debit or credit twice
  const replays = await Promise.all([1, 2, 3].map(() => request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 1250, pin: '123456', requestId: 'api-test-payment-1',
  } })));
  for (const r of replays) assert.equal(r.data.txnId, paid.data.txnId);

  // Status endpoint exposes full append-only state timeline
  const lookedUp = await request(base, `/upi/payments/${paid.data.txnId}`, { token: senderUpi.token });
  assert.equal(lookedUp.status, 200);
  assert.deepEqual(lookedUp.data.events.map((e) => e.toState), ['INITIATED', 'DEBITED', 'CREDITED', 'SUCCESS']);

  // Concurrency / double-spend protection: two simultaneous Rs 300 payments when Rs 487.50 remains
  const [c1, c2] = await Promise.all([
    request(base, '/upi/pay', { token: senderUpi.token, body: {
      to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 30_000, pin: '123456', requestId: 'api-test-race-1',
    } }),
    request(base, '/upi/pay', { token: senderUpi.token, body: {
      to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 30_000, pin: '123456', requestId: 'api-test-race-2',
    } }),
  ]);
  const outcomes = [c1.data.status, c2.data.status].sort();
  assert.deepEqual(outcomes, ['failed', 'success']);

  const senderAccounts = await request(base, '/bank/accounts', { token: sender.token });
  const receiverAccounts = await request(base, '/bank/accounts', { token: receiver.token });
  assert.equal(senderAccounts.data[0].balancePaise, 18_650);
  assert.equal(receiverAccounts.data[0].balancePaise, 31_350);
  assert.equal(await Payment.countDocuments({ requestId: 'api-test-payment-1' }), 1);
  assert.ok(await Customer.findOne({ mobile: sender.mobile }));

  // Every double-entry journal balances to zero (overall and per bank node)
  const journals = await modelModule.JournalEntry.find();
  assert.ok(journals.length >= 4);
  for (const j of journals) {
    const debit = j.lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amountPaise, 0);
    const credit = j.lines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.amountPaise, 0);
    assert.equal(debit, credit);
  }
  const { computePerBankBalanceReport } = await import('../src/services/ledger.js');
  const perBank = computePerBankBalanceReport(journals);
  assert.equal(perBank.allBalanced, true);
  assert.equal(perBank.totalMismatches, 0);
  assert.ok(perBank.banks.SAHY?.balanced);

  // Phase 2: post-debit failure -> CREDIT_PENDING -> reconcile retry -> SUCCESS (no double credit)
  const sim = await import('../src/services/simulator.js');
  const rec = await import('../src/services/reconciler.js');
  const clk = await import('../src/utils/clock.js');
  t.after(() => { sim.resetSimulator(); clk.resetClock(); });

  sim.setSimulatorState({ failAfterDebit: true });
  const pendingPay = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 500, pin: '123456', requestId: 'api-test-pending-1',
  } });
  assert.equal(pendingPay.data.status, 'pending');
  assert.equal(pendingPay.data.state, 'CREDIT_PENDING');
  sim.resetSimulator();
  await rec.reconcilePendingPayments();
  const afterRetry = await request(base, `/upi/payments/${pendingPay.data.txnId}`, { token: senderUpi.token });
  assert.equal(afterRetry.data.state, 'SUCCESS');
  assert.equal(await modelModule.JournalEntry.countDocuments({ txnId: pendingPay.data.txnId, purpose: 'PAYMENT_CREDIT' }), 1);

  // Bank offline across retries -> REVERSAL_PENDING -> REVERSED + T+2 Rs 100/day compensation once
  sim.setSimulatorState({ bankOffline: true });
  const offlinePay = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 400, pin: '123456', requestId: 'api-test-offline-1',
  } });
  assert.equal(offlinePay.data.state, 'CREDIT_PENDING');
  await rec.reconcilePendingPayments();
  await rec.reconcilePendingPayments();
  sim.setSimulatorState({ bankOffline: false });
  clk.advanceClockDays(2);
  await rec.reconcilePendingPayments();
  const reversed = await request(base, `/upi/payments/${offlinePay.data.txnId}`, { token: senderUpi.token });
  assert.equal(reversed.data.state, 'REVERSED');
  // Person deadline is T+1; advancing 2 days puts elapsed time slightly past 1 full overdue day (2 started days = Rs 200)
  assert.equal(reversed.data.compensationPaidPaise, 20_000);
  // Running reconcile twice on the same day must not pay compensation again
  const run2 = await rec.reconcilePendingPayments();
  const stillSame = await request(base, `/upi/payments/${offlinePay.data.txnId}`, { token: senderUpi.token });
  assert.equal(stillSame.data.compensationPaidPaise, 20_000);
  assert.equal(run2.ledgerBalanced, true);
  assert.equal(run2.mismatchCount, 0);
  assert.equal(run2.switchMismatchCount, 0);
  // Switch Phase 2: reconciliation hops logged (ReqChkTxn, ReqReversal, ReqCompensate)
  const recHops = await modelModule.ServiceMessageLog.find({ txnId: offlinePay.data.txnId }).lean();
  const hopTypes = new Set(recHops.map((h) => h.msgType));
  assert.ok(hopTypes.has('ReqChkTxn'));
  assert.ok(hopTypes.has('ReqReversal'));
  assert.ok(hopTypes.has('ReqCompensate'));

  // Phase 3: signed QR generation, server verification, spoof override, CURRENT person account, expiry, tamper, dynamic single-use
  await modelModule.Account.updateOne({ _id: receiver.account.id }, { $set: { accountType: 'CURRENT' } });
  const issuedDyn = await request(base, '/upi/qr', {
    token: receiverUpi.token,
    body: { mode: 'DYNAMIC', amountPaise: 2500, expiresInMinutes: 10 },
  });
  assert.equal(issuedDyn.status, 201);
  assert.equal(issuedDyn.data.accountType, 'CURRENT');
  assert.equal(issuedDyn.data.payeeType, 'PERSON');
  assert.equal(issuedDyn.data.bankCode, 'SAHY');

  // Spoofed pn & mc in QR URI must be overridden by authoritative server values
  const spoofedUrl = new URL(issuedDyn.data.uri);
  spoofedUrl.searchParams.set('pn', 'Fake Cafe');
  spoofedUrl.searchParams.set('mc', '5812');
  const verifiedSpoof = await request(base, '/upi/qr/verify', {
    token: senderUpi.token,
    body: { qrText: spoofedUrl.toString() },
  });
  assert.equal(verifiedSpoof.status, 200);
  assert.equal(verifiedSpoof.data.name, receiver.name);
  assert.equal(verifiedSpoof.data.payeeType, 'PERSON');
  assert.equal(verifiedSpoof.data.mcc, null);
  assert.equal(verifiedSpoof.data.accountType, 'CURRENT');
  assert.equal(verifiedSpoof.data.bankCode, 'SAHY');
  assert.deepEqual(verifiedSpoof.data.spoofedFields, ['name', 'mcc']);

  // Tampered amount must fail verification
  const tamperedUrl = new URL(issuedDyn.data.uri);
  tamperedUrl.searchParams.set('am', '1.00');
  const tamperedRes = await request(base, '/upi/qr/verify', {
    token: senderUpi.token,
    body: { qrText: tamperedUrl.toString() },
  });
  assert.equal(tamperedRes.status, 400);
  assert.equal(tamperedRes.data.code, 'TAMPERED');

  // Paying the dynamic QR concurrently with two different requestIds allows only one debit
  const [dq1, dq2] = await Promise.all([
    request(base, '/upi/pay', { token: senderUpi.token, body: {
      to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 2500, pin: '123456', requestId: 'api-test-dqr-1', qrRef: issuedDyn.data.tr,
    } }),
    request(base, '/upi/pay', { token: senderUpi.token, body: {
      to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 2500, pin: '123456', requestId: 'api-test-dqr-2', qrRef: issuedDyn.data.tr,
    } }),
  ]);
  assert.deepEqual([dq1.data.status, dq2.data.status].sort(), ['failed', 'success']);

  // Re-verifying used dynamic QR fails with REUSED
  const reusedRes = await request(base, '/upi/qr/verify', {
    token: senderUpi.token,
    body: { qrText: issuedDyn.data.uri },
  });
  assert.equal(reusedRes.status, 409);
  assert.equal(reusedRes.data.code, 'REUSED');

  // Expired dynamic QR fails with EXPIRED when clock passes expiry
  const issuedExp = await request(base, '/upi/qr', {
    token: receiverUpi.token,
    body: { mode: 'DYNAMIC', amountPaise: 1000, expiresInMinutes: 5 },
  });
  clk.advanceClockMs(6 * 60_000);
  const expiredRes = await request(base, '/upi/qr/verify', {
    token: senderUpi.token,
    body: { qrText: issuedExp.data.uri },
  });
  assert.equal(expiredRes.status, 410);
  assert.equal(expiredRes.data.code, 'EXPIRED');

  // Phase 4: both friends and verified merchants can send money requests (always labeled "You will PAY"), plus block payee, wrong-recipient consent, capped idempotent merchant refunds, self-freeze
  const friendReq = await request(base, '/upi/requests', {
    token: receiverUpi.token,
    body: { to: senderUpi.upiId, amountPaise: 500, note: 'Lunch share' },
  });
  assert.equal(friendReq.status, 201);
  const friendIncoming = await request(base, '/upi/requests', { token: senderUpi.token });
  const friendItem = friendIncoming.data.find((r) => r.id === friendReq.data.id);
  assert.equal(friendItem.collectWarning, 'You will PAY');
  assert.equal(friendItem.verifiedMerchant, false);

  // Sent money request also appears inside both users' chat threads with direction & status
  const senderChat = await request(base, `/upi/chat/${encodeURIComponent(receiverUpi.upiId)}`, { token: senderUpi.token });
  assert.equal(senderChat.status, 200);
  const incomingChatReq = senderChat.data.find((e) => e.kind === 'request' && e.id === friendReq.data.id);
  assert.ok(incomingChatReq);
  assert.equal(incomingChatReq.mine, false);
  assert.equal(incomingChatReq.status, 'pending');
  assert.equal(incomingChatReq.amountPaise, 500);
  assert.equal(incomingChatReq.note, 'Lunch share');
  const receiverChat = await request(base, `/upi/chat/${encodeURIComponent(senderUpi.upiId)}`, { token: receiverUpi.token });
  const outgoingChatReq = receiverChat.data.find((e) => e.kind === 'request' && e.id === friendReq.data.id);
  assert.ok(outgoingChatReq);
  assert.equal(outgoingChatReq.mine, true);
  assert.equal(outgoingChatReq.status, 'pending');

  // Sender can cancel their outgoing pending request (recipient cannot)
  const wrongCancel = await request(base, `/upi/requests/${friendReq.data.id}/cancel`, { token: senderUpi.token, body: {} });
  assert.equal(wrongCancel.status, 404);
  const cancelled = await request(base, `/upi/requests/${friendReq.data.id}/cancel`, { token: receiverUpi.token, body: {} });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');

  // Promote receiver to verified merchant to test collect + partial/concurrent refunds
  await Customer.updateOne({ mobile: receiver.mobile }, { $set: { isMerchant: true, merchantVerified: true, merchantCode: '5812' } });
  const merchantReq = await request(base, '/upi/requests', {
    token: receiverUpi.token,
    body: { to: senderUpi.upiId, amountPaise: 1000, note: 'Coffee' },
  });
  assert.equal(merchantReq.status, 201);
  const incomingReqs = await request(base, '/upi/requests', { token: senderUpi.token });
  assert.equal(incomingReqs.data.find((r) => r.id === merchantReq.data.id).collectWarning, 'You will PAY');

  // Block & unblock prevents payment
  const blocked = await request(base, '/upi/block', { token: senderUpi.token, body: { upiId: receiverUpi.upiId, reason: 'Spam' } });
  assert.equal(blocked.status, 201);
  const blockedPay = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 100, pin: '123456', requestId: 'api-test-blocked-1',
  } });
  assert.equal(blockedPay.status, 403);
  const unblocked = await request(base, `/upi/block/${encodeURIComponent(receiverUpi.upiId)}`, { token: senderUpi.token, method: 'DELETE' });
  assert.equal(unblocked.status, 200);

  // Wrong-recipient dispute: decline moves zero money; approve returns atomically
  const wrongDispute = await request(base, '/upi/disputes', { token: senderUpi.token, body: {
    txnId: paid.data.txnId, type: 'WRONG_RECIPIENT', reason: 'Sent to wrong account',
  } });
  assert.equal(wrongDispute.status, 201);
  assert.equal(wrongDispute.data.status, 'AWAITING_CONSENT');
  const declined = await request(base, `/upi/disputes/${wrongDispute.data.ticketId}/consent`, {
    token: receiverUpi.token, body: { action: 'decline' },
  });
  assert.equal(declined.data.status, 'REJECTED');

  // Concurrent partial refunds cannot exceed original payment amount (paid.data.amountPaise = 1250)
  const [rf1, rf2] = await Promise.all([
    request(base, `/upi/payments/${paid.data.txnId}/refund`, { token: receiverUpi.token, body: {
      amountPaise: 800, pin: '123456', idempotencyKey: 'rfd-race-1',
    } }),
    request(base, `/upi/payments/${paid.data.txnId}/refund`, { token: receiverUpi.token, body: {
      amountPaise: 800, pin: '123456', idempotencyKey: 'rfd-race-2',
    } }),
  ]);
  assert.deepEqual([rf1.status, rf2.status].sort((a, b) => a - b), [201, 409]);
  // Switch Phase 4: winning refund routed through signed Switch hops with bank codes & zero PIN leakage
  const winningRefund = [rf1, rf2].find((r) => r.status === 201);
  assert.equal(winningRefund.data.fromBankCode, 'SAHY');
  assert.equal(winningRefund.data.toBankCode, 'SAHY');
  const refundHops = await modelModule.ServiceMessageLog.find({ txnId: winningRefund.data.refundId }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(refundHops.map((h) => h.msgType), ['ReqRefund', 'ReqDebit', 'RespDebit', 'ReqCredit', 'RespCredit', 'RespRefund']);
  assert.ok(!JSON.stringify(refundHops).includes('123456'));

  // Self-freeze blocks further outgoing payment
  const frozen = await request(base, `/upi/accounts/${sender.account.id}/freeze`, { token: senderUpi.token, body: { pin: '123456' } });
  assert.equal(frozen.data.status, 'frozen');
  const afterFreeze = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 100, pin: '123456', requestId: 'api-test-after-freeze',
  } });
  assert.equal(afterFreeze.data.status, 'failed');

  // Phase 5: staff txn lookup timeline, maker-checker adjustment requiring 2nd manager, balanced reconciliation report
  const manager2 = await Staff.create({ username: 'test-manager-2', role: 'manager', passwordHash: await bcryptModule.default.hash('manager2-pass-123', 4) });
  const mgr1Token = sign(manager.id, 'manager');
  const mgr2Token = sign(manager2.id, 'manager');

  const txnDetail = await request(base, `/admin/transactions/${paid.data.txnId}`, { token: mgr1Token });
  assert.equal(txnDetail.status, 200);
  assert.ok(txnDetail.data.events.length >= 4);
  assert.ok(txnDetail.data.journals.length >= 2);
  assert.ok(txnDetail.data.messages.length >= 6);
  assert.ok(txnDetail.data.messages.every((m) => m.verified === true));

  const settlementReport = await request(base, '/admin/reports/settlement', { token: mgr1Token });
  assert.equal(settlementReport.status, 200);
  assert.equal(settlementReport.data.perBank.allBalanced, true);
  assert.equal(settlementReport.data.switchMismatches.length, 0);
  assert.ok(settlementReport.data.breakers?.SAHY);

  const adjReq = await request(base, '/admin/adjustments', {
    token: mgr1Token,
    body: { accountNumber: receiver.account.accountNumber, direction: 'credit', amountPaise: 1000, reason: 'Fee waiver correction' },
  });
  assert.equal(adjReq.status, 201);
  assert.equal((await request(base, `/admin/adjustments/${adjReq.data.id}/approve`, { token: mgr1Token, body: {} })).status, 403);
  const adjApproved = await request(base, `/admin/adjustments/${adjReq.data.id}/approve`, { token: mgr2Token, body: { decisionNote: 'Verified' } });
  assert.equal(adjApproved.status, 200);
  assert.ok(adjApproved.data.journalId);

  const recReport = await request(base, '/admin/reports/reconciliation', { token: mgr1Token });
  assert.equal(recReport.status, 200);
  assert.equal(recReport.data.overall.balanced, true);
  assert.equal(recReport.data.overall.mismatches.length, 0);

  // Phase 6: RRN / responseCode + signed async bank webhook settles CREDIT_PENDING idempotently
  assert.match(paid.data.rrn, /^\d{12}$/);
  assert.equal(paid.data.responseCode, '00');
  const { signBankWebhook } = await import('../src/utils/bankProtocol.js');
  await modelModule.Account.updateOne({ _id: sender.account.id }, { $set: { status: 'active' } });
  sim.setSimulatorState({ delayCredit: true });
  const hookPending = await request(base, '/upi/pay', { token: senderUpi.token, body: {
    to: receiverUpi.upiId, accountId: sender.account.id, amountPaise: 300, pin: '123456', requestId: 'api-test-webhook-1',
  } });
  sim.resetSimulator();
  assert.equal(hookPending.data.state, 'CREDIT_PENDING');
  assert.equal(hookPending.data.responseCode, '91');
  const hookPayload = JSON.stringify({
    eventId: 'evt-api-test-1',
    eventType: 'CREDIT_CONFIRMED',
    txnId: hookPending.data.txnId,
    rrn: hookPending.data.rrn,
    bankRefId: 'EXT-CB-1',
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const hookSig = signBankWebhook(hookPayload, ts, process.env.BANK_WEBHOOK_SECRET || process.env.SESSION_SECRET);
  const hook1 = await fetch(`${base}/upi/webhooks/bank`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': ts, 'X-Bank-Signature': hookSig },
    body: hookPayload,
  });
  assert.equal(hook1.status, 200);
  assert.equal((await hook1.json()).outcome, 'SUCCESS');
  // Replayed signed webhook must be idempotent
  const hook2 = await fetch(`${base}/upi/webhooks/bank`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': ts, 'X-Bank-Signature': hookSig },
    body: hookPayload,
  });
  assert.equal((await hook2.json()).duplicate, true);
  assert.equal(await modelModule.JournalEntry.countDocuments({ txnId: hookPending.data.txnId, purpose: 'PAYMENT_CREDIT' }), 1);
});
