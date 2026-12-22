import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAYMENT_STATES,
  PER_PAYMENT_LIMIT,
  canTransition,
  assertTransition,
  statusFromState,
  newTxnId,
  isValidIdempotencyKey,
  sanitizeMeta,
} from '../src/utils/paymentStates.js';
import { validateBalancedLines, computeLedgerBalanceReport } from '../src/services/ledger.js';
import { JournalEntry, PaymentEvent, Ledger, AuditLog } from '../src/models/index.js';

test('payment state machine allows only valid transitions', () => {
  assert.equal(canTransition(PAYMENT_STATES.INITIATED, PAYMENT_STATES.DEBITED), true);
  assert.equal(canTransition(PAYMENT_STATES.INITIATED, PAYMENT_STATES.FAILED), true);
  assert.equal(canTransition(PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDITED), true);
  assert.equal(canTransition(PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING), true);
  assert.equal(canTransition(PAYMENT_STATES.CREDIT_PENDING, PAYMENT_STATES.CREDITED), true);
  assert.equal(canTransition(PAYMENT_STATES.CREDIT_PENDING, PAYMENT_STATES.REVERSAL_PENDING), true);
  assert.equal(canTransition(PAYMENT_STATES.CREDITED, PAYMENT_STATES.SUCCESS), true);
  assert.equal(canTransition(PAYMENT_STATES.REVERSAL_PENDING, PAYMENT_STATES.REVERSED), true);

  for (const [from, to] of [
    [PAYMENT_STATES.INITIATED, PAYMENT_STATES.SUCCESS],
    [PAYMENT_STATES.INITIATED, PAYMENT_STATES.CREDITED],
    [PAYMENT_STATES.INITIATED, PAYMENT_STATES.REVERSED],
    [PAYMENT_STATES.FAILED, PAYMENT_STATES.DEBITED],
    [PAYMENT_STATES.FAILED, PAYMENT_STATES.SUCCESS],
    [PAYMENT_STATES.SUCCESS, PAYMENT_STATES.REVERSED],
    [PAYMENT_STATES.SUCCESS, PAYMENT_STATES.FAILED],
    [PAYMENT_STATES.REVERSED, PAYMENT_STATES.CREDITED],
    [PAYMENT_STATES.DEBITED, PAYMENT_STATES.FAILED],
    [PAYMENT_STATES.DEBITED, PAYMENT_STATES.REVERSED],
  ]) {
    assert.throws(() => assertTransition(from, to), (e) => e.status === 409);
  }
});

test('statusFromState maps every state consistently', () => {
  assert.equal(statusFromState(PAYMENT_STATES.SUCCESS), 'success');
  assert.equal(statusFromState(PAYMENT_STATES.CREDITED), 'success');
  assert.equal(statusFromState(PAYMENT_STATES.FAILED), 'failed');
  assert.equal(statusFromState(PAYMENT_STATES.REVERSED), 'reversed');
  assert.equal(statusFromState(PAYMENT_STATES.INITIATED), 'pending');
  assert.equal(statusFromState(PAYMENT_STATES.DEBITED), 'pending');
  assert.equal(statusFromState(PAYMENT_STATES.CREDIT_PENDING), 'pending');
  assert.equal(statusFromState(PAYMENT_STATES.REVERSAL_PENDING), 'pending');
});

test('newTxnId generates unique IDs and idempotency key validation works', () => {
  const seen = new Set(Array.from({ length: 100 }, () => newTxnId()));
  assert.equal(seen.size, 100);
  for (const id of seen) assert.match(id, /^PS[A-Z0-9]+$/);
  assert.equal(PER_PAYMENT_LIMIT, 10_000_000);
  assert.equal(isValidIdempotencyKey('api-test-payment-1'), true);
  assert.equal(isValidIdempotencyKey('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isValidIdempotencyKey('ab'), false);
  assert.equal(isValidIdempotencyKey('bad key with spaces'), false);
  assert.equal(isValidIdempotencyKey('{"$ne":1}'), false);
});

test('sanitizeMeta removes PINs, passwords, CVVs, card numbers, OTPs, and tokens recursively', () => {
  const clean = sanitizeMeta({
    amountPaise: 50000,
    pin: '123456',
    nested: { password: 'secret', cardNumber: '9999123456789012', cvv: '123', otp: '654321', ok: true },
    token: 'jwt-value',
    reason: 'timeout',
  });
  assert.deepEqual(clean, { amountPaise: 50000, nested: { ok: true }, reason: 'timeout' });
});

test('double-entry validator enforces balanced integer lines', () => {
  const balanced = validateBalancedLines([
    { accountKind: 'customer', accountId: 'acct1', side: 'debit', amountPaise: 2500 },
    { accountKind: 'system', systemCode: 'CLEARING', side: 'credit', amountPaise: 2500 },
  ]);
  assert.deepEqual(balanced, { debits: 2500, credits: 2500 });

  assert.throws(() => validateBalancedLines([
    { accountKind: 'customer', accountId: 'acct1', side: 'debit', amountPaise: 2500 },
  ]));
  assert.throws(() => validateBalancedLines([
    { accountKind: 'customer', accountId: 'acct1', side: 'debit', amountPaise: 2500 },
    { accountKind: 'system', systemCode: 'CLEARING', side: 'credit', amountPaise: 2400 },
  ]));
  assert.throws(() => validateBalancedLines([
    { accountKind: 'customer', accountId: 'acct1', side: 'debit', amountPaise: 12.5 },
    { accountKind: 'system', systemCode: 'CLEARING', side: 'credit', amountPaise: 12.5 },
  ]));
  assert.throws(() => validateBalancedLines([
    { accountKind: 'customer', side: 'debit', amountPaise: 100 },
    { accountKind: 'system', systemCode: 'CLEARING', side: 'credit', amountPaise: 100 },
  ]));
  assert.throws(() => validateBalancedLines([
    { accountKind: 'system', systemCode: 'INVALID_POOL', side: 'debit', amountPaise: 100 },
    { accountKind: 'system', systemCode: 'CLEARING', side: 'credit', amountPaise: 100 },
  ]));
});

test('computeLedgerBalanceReport verifies balanced and flags mismatched journals', () => {
  const ok = computeLedgerBalanceReport([
    { journalId: 'J1', txnId: 'T1', purpose: 'PAYMENT_DEBIT', lines: [{ side: 'debit', amountPaise: 1000 }, { side: 'credit', amountPaise: 1000 }] },
    { journalId: 'J2', txnId: 'T1', purpose: 'PAYMENT_CREDIT', lines: [{ side: 'debit', amountPaise: 1000 }, { side: 'credit', amountPaise: 1000 }] },
  ]);
  assert.equal(ok.balanced, true);
  assert.equal(ok.totalDebitPaise, 2000);
  assert.equal(ok.totalCreditPaise, 2000);
  assert.equal(ok.mismatches.length, 0);

  const bad = computeLedgerBalanceReport([
    { journalId: 'J3', txnId: 'T2', purpose: 'PAYMENT_DEBIT', lines: [{ side: 'debit', amountPaise: 1000 }, { side: 'credit', amountPaise: 900 }] },
  ]);
  assert.equal(bad.balanced, false);
  assert.equal(bad.mismatches.length, 1);
  assert.equal(bad.mismatches[0].diff, 100);
});

test('append-only models block in-place updates and deletes', async () => {
  for (const Model of [JournalEntry, PaymentEvent, Ledger, AuditLog]) {
    await assert.rejects(Model.updateOne({}, { $set: {} }), /append-only/);
    await assert.rejects(Model.deleteOne({}), /append-only/);
    await assert.rejects(Model.findOneAndUpdate({}, { $set: {} }), /append-only/);
    await assert.rejects(Model.findOneAndDelete({}), /append-only/);
  }
});
