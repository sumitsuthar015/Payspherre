import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS,
  advanceClockDays,
  advanceClockMs,
  calculateLateCompensationPaise,
  getClockState,
  resetClock,
  reversalDeadlineFor,
} from '../src/utils/clock.js';
import {
  getSimulatorState,
  isBankOffline,
  isSimulatorEnabled,
  resetSimulator,
  setSimulatorState,
  shouldDelayCredit,
  shouldFailAfterDebit,
  shouldFailReversal,
} from '../src/services/simulator.js';
import {
  MAX_CREDIT_ATTEMPTS,
  MAX_REVERSAL_ATTEMPTS,
  findSwitchLedgerMismatches,
  nextRecoveryAction,
} from '../src/services/reconciler.js';
import { PAYMENT_STATES } from '../src/utils/paymentStates.js';

test('test clock advances days cleanly and resets', () => {
  resetClock();
  const base = getClockState();
  assert.equal(base.simulated, false);
  assert.equal(base.offsetMs, 0);

  const t0 = Date.now();
  advanceClockDays(2);
  const after = getClockState();
  assert.equal(after.simulated, true);
  assert.equal(after.offsetMs, 2 * DAY_MS);
  assert.ok(new Date(after.currentTime).getTime() >= t0 + 2 * DAY_MS - 100);

  advanceClockMs(60_000);
  assert.equal(getClockState().offsetMs, 2 * DAY_MS + 60_000);

  resetClock();
  assert.equal(getClockState().offsetMs, 0);
  assert.equal(getClockState().simulated, false);
});

test('reversal deadlines enforce T+1 for person and T+5 for merchant', () => {
  const created = new Date('2026-12-01T10:00:00.000Z');
  assert.equal(reversalDeadlineFor(created, false).toISOString(), '2026-12-02T10:00:00.000Z');
  assert.equal(reversalDeadlineFor(created, true).toISOString(), '2026-12-06T10:00:00.000Z');
});

test('late compensation pays Rs 100/day idempotently after T+1 / T+5 deadline', () => {
  const due = reversalDeadlineFor(new Date('2026-12-01T10:00:00.000Z'), false);
  assert.deepEqual(calculateLateCompensationPaise(due, due, 0), { overdueDays: 0, totalDuePaise: 0, deltaPaise: 0 });
  assert.deepEqual(
    calculateLateCompensationPaise(due, new Date(due.getTime() + 60_000), 0),
    { overdueDays: 1, totalDuePaise: 10_000, deltaPaise: 10_000 },
  );
  // Running reconciliation twice on the same day must pay zero additional delta
  assert.deepEqual(
    calculateLateCompensationPaise(due, new Date(due.getTime() + 3_600_000), 10_000),
    { overdueDays: 1, totalDuePaise: 10_000, deltaPaise: 0 },
  );
  // Next day overdue owes strictly the incremental Rs 100 delta
  assert.deepEqual(
    calculateLateCompensationPaise(due, new Date(due.getTime() + DAY_MS + 60_000), 10_000),
    { overdueDays: 2, totalDuePaise: 20_000, deltaPaise: 10_000 },
  );
});

test('nextRecoveryAction checks credit leg first and follows retry/reversal/escalation limits', () => {
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.CREDIT_PENDING, hasCreditLeg: true, bankOffline: true }), 'COMPLETE_FROM_EXISTING_CREDIT');
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.DEBITED, hasCreditLeg: false, bankOffline: false }), 'RETRY_CREDIT');
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.CREDIT_PENDING, hasCreditLeg: false, bankOffline: true, creditAttempts: 0 }), 'DEFER_CREDIT');
  assert.equal(
    nextRecoveryAction({ state: PAYMENT_STATES.CREDIT_PENDING, hasCreditLeg: false, bankOffline: true, creditAttempts: MAX_CREDIT_ATTEMPTS - 1 }),
    'START_REVERSAL',
  );
  // Never reverse if beneficiary credit already exists!
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.REVERSAL_PENDING, hasCreditLeg: true }), 'ESCALATE_CREDIT_ALREADY_POSTED');
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.REVERSAL_PENDING, hasReversalLeg: true }), 'COMPLETE_FROM_EXISTING_REVERSAL');
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.REVERSAL_PENDING, failReversal: false }), 'RETRY_REVERSAL');
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.REVERSAL_PENDING, failReversal: true, reversalAttempts: 0 }), 'DEFER_REVERSAL');
  assert.equal(
    nextRecoveryAction({ state: PAYMENT_STATES.REVERSAL_PENDING, failReversal: true, reversalAttempts: MAX_REVERSAL_ATTEMPTS - 1 }),
    'ESCALATE_REVERSAL',
  );
  assert.equal(nextRecoveryAction({ state: PAYMENT_STATES.SUCCESS }), 'NOOP');
});

test('simulator toggles flags cleanly and obeys ENABLE_SIMULATOR=false kill switch', () => {
  const prev = process.env.ENABLE_SIMULATOR;
  try {
    delete process.env.ENABLE_SIMULATOR;
    resetSimulator();
    assert.equal(isSimulatorEnabled(), true);
    assert.equal(shouldFailAfterDebit(), false);
    setSimulatorState({ failAfterDebit: true, delayCredit: true, bankOffline: true, failReversal: true });
    assert.equal(shouldFailAfterDebit(), true);
    assert.equal(shouldDelayCredit(), true);
    assert.equal(isBankOffline(), true);
    assert.equal(shouldFailReversal(), true);
    resetSimulator();
    assert.equal(getSimulatorState().failAfterDebit, false);

    process.env.ENABLE_SIMULATOR = 'false';
    assert.equal(isSimulatorEnabled(), false);
    assert.throws(() => setSimulatorState({ failAfterDebit: true }), (e) => e.status === 403);
    assert.equal(isBankOffline(), false);
  } finally {
    if (prev === undefined) delete process.env.ENABLE_SIMULATOR;
    else process.env.ENABLE_SIMULATOR = prev;
    resetSimulator();
  }
});

test('per-bank simulator flags isolate offlineBanks and slowBanks without affecting other banks', () => {
  const prev = process.env.ENABLE_SIMULATOR;
  try {
    delete process.env.ENABLE_SIMULATOR;
    resetSimulator();
    const updated = setSimulatorState({ offlineBanks: ['konk', 'KONK', 'FAKE'], slowBanks: ['nila', 'BAD'] });
    assert.deepEqual(updated.offlineBanks, ['KONK']);
    assert.deepEqual(updated.slowBanks, ['NILA']);

    assert.equal(isBankOffline('KONK'), true);
    assert.equal(isBankOffline('SAHY'), false);
    assert.equal(isBankOffline('NILA'), false);

    assert.equal(shouldDelayCredit('NILA'), true);
    assert.equal(shouldDelayCredit('SAHY'), false);

    // Global bankOffline still overrides individual bank lists
    setSimulatorState({ bankOffline: true });
    assert.equal(isBankOffline('SAHY'), true);

    const cleared = resetSimulator();
    assert.deepEqual(cleared.offlineBanks, []);
    assert.deepEqual(cleared.slowBanks, []);
    assert.equal(isBankOffline('KONK'), false);
  } finally {
    if (prev === undefined) delete process.env.ENABLE_SIMULATOR;
    else process.env.ENABLE_SIMULATOR = prev;
    resetSimulator();
  }
});

test('findSwitchLedgerMismatches detects drift, missing legs, and double settlement hazards', () => {
  const cleanSwitch = [
    { switchRefId: 'SW1', txnId: 'T1', state: PAYMENT_STATES.SUCCESS },
    { switchRefId: 'SW2', txnId: 'T2', state: PAYMENT_STATES.REVERSED },
  ];
  const cleanPayments = new Map([
    ['T1', { txnId: 'T1', state: PAYMENT_STATES.SUCCESS }],
    ['T2', { txnId: 'T2', state: PAYMENT_STATES.REVERSED }],
  ]);
  const cleanJournals = new Map([
    ['T1', [{ purpose: 'PAYMENT_DEBIT' }, { purpose: 'PAYMENT_CREDIT' }]],
    ['T2', [{ purpose: 'PAYMENT_DEBIT' }, { purpose: 'PAYMENT_REVERSAL' }]],
  ]);
  assert.deepEqual(findSwitchLedgerMismatches(cleanSwitch, cleanPayments, cleanJournals), []);

  const badSwitch = [
    { switchRefId: 'SW1', txnId: 'MISSING', state: PAYMENT_STATES.SUCCESS },
    { switchRefId: 'SW2', txnId: 'DRIFT', state: PAYMENT_STATES.SUCCESS },
    { switchRefId: 'SW3', txnId: 'NOCREDIT', state: PAYMENT_STATES.SUCCESS },
    { switchRefId: 'SW4', txnId: 'NOREV', state: PAYMENT_STATES.REVERSED },
    { switchRefId: 'SW5', txnId: 'DOUBLE', state: PAYMENT_STATES.REVERSED },
  ];
  const badPayments = new Map([
    ['DRIFT', { txnId: 'DRIFT', state: PAYMENT_STATES.CREDIT_PENDING }],
    ['NOCREDIT', { txnId: 'NOCREDIT', state: PAYMENT_STATES.SUCCESS }],
    ['NOREV', { txnId: 'NOREV', state: PAYMENT_STATES.REVERSED }],
    ['DOUBLE', { txnId: 'DOUBLE', state: PAYMENT_STATES.REVERSED }],
  ]);
  const badJournals = new Map([
    ['DRIFT', [{ purpose: 'PAYMENT_DEBIT' }, { purpose: 'PAYMENT_CREDIT' }]],
    ['NOCREDIT', [{ purpose: 'PAYMENT_DEBIT' }]],
    ['NOREV', [{ purpose: 'PAYMENT_DEBIT' }]],
    ['DOUBLE', [{ purpose: 'PAYMENT_DEBIT' }, { purpose: 'PAYMENT_CREDIT' }, { purpose: 'PAYMENT_REVERSAL' }]],
  ]);
  const found = findSwitchLedgerMismatches(badSwitch, badPayments, badJournals);
  const types = found.map((m) => `${m.txnId}:${m.type}`).sort();
  assert.deepEqual(types, [
    'DOUBLE:DOUBLE_SETTLEMENT',
    'DRIFT:STATE_DRIFT',
    'MISSING:MISSING_PAYMENT',
    'NOCREDIT:SUCCESS_WITHOUT_CREDIT',
    'NOREV:REVERSED_WITHOUT_ENTRY',
  ]);
});
