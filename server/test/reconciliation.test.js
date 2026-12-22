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
import { MAX_CREDIT_ATTEMPTS, MAX_REVERSAL_ATTEMPTS, nextRecoveryAction } from '../src/services/reconciler.js';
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
