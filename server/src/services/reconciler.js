import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { Payment, JournalEntry, Notification, ReconciliationRun } from '../models/index.js';
import { PAYMENT_STATES } from '../utils/paymentStates.js';
import { now as clockNow, reversalDeadlineFor, calculateLateCompensationPaise } from '../utils/clock.js';
import { istMidnight } from '../utils/schedule.js';
import {
  computeLedgerBalanceReport,
  hasJournalLeg,
  recordPaymentEvent,
  transitionPayment,
} from './ledger.js';
import * as bankService from './bankService.js';
import { isBankOffline, shouldFailReversal } from './simulator.js';

export const MAX_CREDIT_ATTEMPTS = 3;
export const MAX_REVERSAL_ATTEMPTS = 3;
const LOCK_MS = 30_000;

// Pure decision function so reconciliation rules are exhaustively unit-testable without MongoDB
export function nextRecoveryAction({
  state,
  hasCreditLeg = false,
  hasReversalLeg = false,
  creditAttempts = 0,
  reversalAttempts = 0,
  bankOffline = false,
  failReversal = false,
}) {
  if (state === PAYMENT_STATES.DEBITED || state === PAYMENT_STATES.CREDIT_PENDING) {
    if (hasCreditLeg) return 'COMPLETE_FROM_EXISTING_CREDIT';
    if (bankOffline) {
      return creditAttempts + 1 >= MAX_CREDIT_ATTEMPTS ? 'START_REVERSAL' : 'DEFER_CREDIT';
    }
    return 'RETRY_CREDIT';
  }
  if (state === PAYMENT_STATES.REVERSAL_PENDING) {
    // Safety invariant: never reverse if beneficiary credit already posted
    if (hasCreditLeg) return 'ESCALATE_CREDIT_ALREADY_POSTED';
    if (hasReversalLeg) return 'COMPLETE_FROM_EXISTING_REVERSAL';
    if (failReversal) {
      return reversalAttempts + 1 >= MAX_REVERSAL_ATTEMPTS ? 'ESCALATE_REVERSAL' : 'DEFER_REVERSAL';
    }
    return 'RETRY_REVERSAL';
  }
  return 'NOOP';
}

async function applyOverdueCompensation(paymentId, currentTime) {
  let deltaPaid = 0;
  await mongoose.connection.transaction(async (session) => {
    const fresh = await Payment.findById(paymentId).session(session);
    if (!fresh) return;
    const dueAt = fresh.reversalDueAt || reversalDeadlineFor(fresh.createdAt, fresh.isMerchantPayment);
    const { overdueDays, deltaPaise } = calculateLateCompensationPaise(dueAt, currentTime, fresh.compensationPaidPaise || 0);
    if (deltaPaise <= 0) return;

    const compTxnId = `COMP-${fresh.txnId}-D${overdueDays}`;
    await bankService.credit({
      toId: fresh.payerAccount,
      amountPaise: deltaPaise,
      note: `Late reversal compensation (${overdueDays}d overdue)`,
      txnId: compTxnId,
      journalPurpose: 'COMPENSATION',
      counterSystemCode: 'COMPENSATION_POOL',
    }, session);
    await Payment.updateOne(
      { _id: fresh._id },
      { $inc: { compensationPaidPaise: deltaPaise }, $set: { reversalDueAt: dueAt } },
      { session },
    );
    await recordPaymentEvent({
      payment: fresh._id,
      txnId: fresh.txnId,
      fromState: fresh.state,
      toState: fresh.state,
      actorType: 'reconciler',
      reason: `Late compensation credited: ${deltaPaise} paise (${overdueDays} day overdue)`,
      meta: { deltaPaise, overdueDays, compTxnId },
      session,
    });
    await Notification.create([{
      user: fresh.payer,
      actor: fresh.payer,
      type: 'payment',
      title: 'Delay compensation credited',
      body: 'PaySphere credited delay compensation for your pending transaction',
      payment: fresh._id,
    }], { session });
    deltaPaid = deltaPaise;
  });
  return deltaPaid;
}

async function recordCreditFailure(paymentId, dueAt, reason, forceReverse = false) {
  await mongoose.connection.transaction(async (session) => {
    const fresh = await Payment.findById(paymentId).session(session);
    if (!fresh || ![PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING].includes(fresh.state)) return;
    const nextAttempts = (fresh.creditAttempts || 0) + 1;
    if (fresh.state === PAYMENT_STATES.DEBITED) {
      await transitionPayment({
        paymentId: fresh._id,
        txnId: fresh.txnId,
        fromState: PAYMENT_STATES.DEBITED,
        toState: PAYMENT_STATES.CREDIT_PENDING,
        set: { creditAttempts: nextAttempts, reversalDueAt: dueAt },
        actorType: 'reconciler',
        reason,
        session,
      });
    }
    if (forceReverse || nextAttempts >= MAX_CREDIT_ATTEMPTS) {
      await transitionPayment({
        paymentId: fresh._id,
        txnId: fresh.txnId,
        fromState: PAYMENT_STATES.CREDIT_PENDING,
        toState: PAYMENT_STATES.REVERSAL_PENDING,
        set: { creditAttempts: nextAttempts, reversalDueAt: dueAt },
        actorType: 'reconciler',
        reason: `${reason}; initiating reversal`,
        session,
      });
    } else if (fresh.state === PAYMENT_STATES.CREDIT_PENDING) {
      await Payment.updateOne({ _id: fresh._id }, { $set: { creditAttempts: nextAttempts, reversalDueAt: dueAt } }, { session });
      await recordPaymentEvent({
        payment: fresh._id,
        txnId: fresh.txnId,
        fromState: PAYMENT_STATES.CREDIT_PENDING,
        toState: PAYMENT_STATES.CREDIT_PENDING,
        actorType: 'reconciler',
        reason: `${reason} (attempt ${nextAttempts}/${MAX_CREDIT_ATTEMPTS})`,
        session,
      });
    }
  });
}

async function handleCreditRecovery(payment, currentTime) {
  const dueAt = payment.reversalDueAt || reversalDeadlineFor(payment.createdAt, payment.isMerchantPayment);
  const hasCredit = await hasJournalLeg(payment.txnId, 'PAYMENT_CREDIT');
  const decision = nextRecoveryAction({
    state: payment.state,
    hasCreditLeg: hasCredit,
    creditAttempts: payment.creditAttempts || 0,
    bankOffline: isBankOffline(),
  });

  if (decision === 'DEFER_CREDIT' || decision === 'START_REVERSAL') {
    await recordCreditFailure(payment._id, dueAt, 'Beneficiary bank unreachable', decision === 'START_REVERSAL');
    const compensationPaise = await applyOverdueCompensation(payment._id, currentTime);
    return { action: 'pending', compensationPaise, escalated: false };
  }

  if (decision === 'RETRY_CREDIT' || decision === 'COMPLETE_FROM_EXISTING_CREDIT') {
    try {
      await mongoose.connection.transaction(async (session) => {
        const fresh = await Payment.findById(payment._id).session(session);
        if (!fresh || ![PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING].includes(fresh.state)) return;
        const alreadyCredited = await hasJournalLeg(fresh.txnId, 'PAYMENT_CREDIT', session);
        let creditJournalId = fresh.creditJournalId;
        if (!alreadyCredited) {
          const { journal } = await bankService.credit({
            toId: fresh.payeeAccount,
            amountPaise: fresh.amountPaise,
            note: `UPI from ${fresh.payerName}`,
            txnId: fresh.txnId,
            journalPurpose: 'PAYMENT_CREDIT',
            counterSystemCode: 'CLEARING',
          }, session);
          creditJournalId = journal.journalId;
        }
        await transitionPayment({
          paymentId: fresh._id,
          txnId: fresh.txnId,
          fromState: fresh.state,
          toState: PAYMENT_STATES.CREDITED,
          set: { creditJournalId, creditAttempts: (fresh.creditAttempts || 0) + 1 },
          actorType: 'reconciler',
          reason: alreadyCredited ? 'Recovered from existing beneficiary credit entry' : 'Beneficiary credit completed on retry',
          session,
        });
        await transitionPayment({
          paymentId: fresh._id,
          txnId: fresh.txnId,
          fromState: PAYMENT_STATES.CREDITED,
          toState: PAYMENT_STATES.SUCCESS,
          set: { responseCode: '00' },
          actorType: 'reconciler',
          session,
        });
        await Notification.create([{
          user: fresh.payee,
          actor: fresh.payer,
          type: 'payment',
          title: fresh.isMerchantPayment ? 'Payment confirmed' : 'Money received',
          body: `Server confirmed: Rs ${(fresh.amountPaise / 100).toFixed(2)} received from ${fresh.payerName} (${fresh.txnId}${fresh.rrn ? `, RRN ${fresh.rrn}` : ''})`,
          payment: fresh._id,
        }], { session });
      });
      return { action: 'credited', compensationPaise: 0, escalated: false };
    } catch (err) {
      const reason = err.status ? err.message : 'Beneficiary credit failed';
      await recordCreditFailure(payment._id, dueAt, reason, err.status === 409);
      const compensationPaise = await applyOverdueCompensation(payment._id, currentTime);
      return { action: 'pending', compensationPaise, escalated: false };
    }
  }

  return { action: 'skipped', compensationPaise: 0, escalated: false };
}

async function recordReversalFailure(paymentId, dueAt, reason, forceEscalate = false) {
  let escalated = false;
  await mongoose.connection.transaction(async (session) => {
    const fresh = await Payment.findById(paymentId).session(session);
    if (!fresh || fresh.state !== PAYMENT_STATES.REVERSAL_PENDING) return;
    const nextAttempts = (fresh.reversalAttempts || 0) + 1;
    escalated = forceEscalate || nextAttempts >= MAX_REVERSAL_ATTEMPTS;
    await Payment.updateOne(
      { _id: fresh._id },
      { $set: { reversalAttempts: nextAttempts, escalated: escalated || fresh.escalated, reversalDueAt: dueAt } },
      { session },
    );
    await recordPaymentEvent({
      payment: fresh._id,
      txnId: fresh.txnId,
      fromState: PAYMENT_STATES.REVERSAL_PENDING,
      toState: PAYMENT_STATES.REVERSAL_PENDING,
      actorType: 'reconciler',
      reason: escalated ? `${reason}; escalated to staff` : `${reason} (attempt ${nextAttempts}/${MAX_REVERSAL_ATTEMPTS})`,
      session,
    });
  });
  return escalated;
}

async function handleReversalRecovery(payment, currentTime) {
  const dueAt = payment.reversalDueAt || reversalDeadlineFor(payment.createdAt, payment.isMerchantPayment);
  const [hasCredit, hasReversal] = await Promise.all([
    hasJournalLeg(payment.txnId, 'PAYMENT_CREDIT'),
    hasJournalLeg(payment.txnId, 'PAYMENT_REVERSAL'),
  ]);
  const decision = nextRecoveryAction({
    state: payment.state,
    hasCreditLeg: hasCredit,
    hasReversalLeg: hasReversal,
    reversalAttempts: payment.reversalAttempts || 0,
    failReversal: shouldFailReversal(),
  });

  if (decision === 'ESCALATE_CREDIT_ALREADY_POSTED') {
    await recordReversalFailure(payment._id, dueAt, 'Beneficiary credit already posted; manual review required', true);
    return { action: 'pending', compensationPaise: 0, escalated: true };
  }

  if (decision === 'DEFER_REVERSAL' || decision === 'ESCALATE_REVERSAL') {
    const escalated = await recordReversalFailure(payment._id, dueAt, 'Reversal failed', decision === 'ESCALATE_REVERSAL');
    const compensationPaise = await applyOverdueCompensation(payment._id, currentTime);
    return { action: 'pending', compensationPaise, escalated };
  }

  try {
    await mongoose.connection.transaction(async (session) => {
      const fresh = await Payment.findById(payment._id).session(session);
      if (!fresh || fresh.state !== PAYMENT_STATES.REVERSAL_PENDING) return;
      if (await hasJournalLeg(fresh.txnId, 'PAYMENT_CREDIT', session)) {
        const err = new Error('Beneficiary credit already posted');
        err.code = 'CREDIT_EXISTS';
        throw err;
      }
      const alreadyReversed = await hasJournalLeg(fresh.txnId, 'PAYMENT_REVERSAL', session);
      let reversalJournalId = fresh.reversalJournalId;
      if (!alreadyReversed) {
        const { journal } = await bankService.credit({
          toId: fresh.payerAccount,
          amountPaise: fresh.amountPaise,
          note: `Reversal: ${fresh.txnId}`,
          txnId: fresh.txnId,
          journalPurpose: 'PAYMENT_REVERSAL',
          counterSystemCode: 'CLEARING',
        }, session);
        reversalJournalId = journal.journalId;
      }
      await transitionPayment({
        paymentId: fresh._id,
        txnId: fresh.txnId,
        fromState: PAYMENT_STATES.REVERSAL_PENDING,
        toState: PAYMENT_STATES.REVERSED,
        set: { reversalJournalId, reversalAttempts: (fresh.reversalAttempts || 0) + 1, escalated: false, reversalDueAt: dueAt, responseCode: 'RB' },
        actorType: 'reconciler',
        reason: alreadyReversed ? 'Recovered from existing reversal entry' : 'Reversed to payer account',
        session,
      });
      await Notification.create([{
        user: fresh.payer,
        actor: fresh.payer,
        type: 'payment',
        title: 'Payment reversed',
        body: 'Your pending payment was reversed back to your account',
        payment: fresh._id,
      }], { session });
    });
    const compensationPaise = await applyOverdueCompensation(payment._id, currentTime);
    return { action: 'reversed', compensationPaise, escalated: false };
  } catch (err) {
    if (err.code === 'CREDIT_EXISTS') {
      await recordReversalFailure(payment._id, dueAt, 'Beneficiary credit already posted; manual review required', true);
      return { action: 'pending', compensationPaise: 0, escalated: true };
    }
    const reason = err.status ? err.message : 'Reversal failed';
    const escalated = await recordReversalFailure(payment._id, dueAt, reason, false);
    const compensationPaise = await applyOverdueCompensation(payment._id, currentTime);
    return { action: 'pending', compensationPaise, escalated };
  }
}

// Reconcile a single payment safely using an atomic claim lock (prevents concurrent double processing)
export async function reconcileOnePayment(paymentId, { currentTime = clockNow() } = {}) {
  const lockUntil = new Date(Date.now() + LOCK_MS);
  const claimed = await Payment.findOneAndUpdate(
    {
      _id: paymentId,
      state: { $in: [PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING, PAYMENT_STATES.REVERSAL_PENDING] },
      $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: null }, { lockedUntil: { $lt: new Date() } }],
    },
    { $set: { lockedUntil: lockUntil } },
    { new: true },
  );
  if (!claimed) return { action: 'skipped', compensationPaise: 0, escalated: false };

  try {
    if (claimed.state === PAYMENT_STATES.REVERSAL_PENDING) {
      return await handleReversalRecovery(claimed, currentTime);
    }
    return await handleCreditRecovery(claimed, currentTime);
  } finally {
    await Payment.updateOne({ _id: paymentId }, { $unset: { lockedUntil: 1 } }).catch(() => {});
  }
}

export async function runDailyLedgerCheck(currentTime = clockNow()) {
  const start = istMidnight(currentTime);
  const entries = await JournalEntry.find({ createdAt: { $gte: start } }).select('journalId txnId purpose lines').lean();
  return computeLedgerBalanceReport(entries);
}

// Main idempotent reconciliation job — safe to run concurrently or repeatedly
export async function reconcilePendingPayments({ currentTime = clockNow(), limit = 200 } = {}) {
  const started = Date.now();
  const pending = await Payment.find({
    state: { $in: [PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING, PAYMENT_STATES.REVERSAL_PENDING] },
    escalated: { $ne: true },
  }).sort({ createdAt: 1 }).select('_id').limit(limit);

  let creditedCount = 0;
  let pendingCount = 0;
  let reversedCount = 0;
  let escalatedCount = 0;
  let compensationCount = 0;
  let compensationPaise = 0;

  for (const item of pending) {
    try {
      const result = await reconcileOnePayment(item._id, { currentTime });
      if (result.action === 'credited') creditedCount += 1;
      else if (result.action === 'reversed') reversedCount += 1;
      else if (result.action === 'pending') pendingCount += 1;
      if (result.escalated) escalatedCount += 1;
      if (result.compensationPaise > 0) {
        compensationCount += 1;
        compensationPaise += result.compensationPaise;
      }
    } catch (error) {
      console.error(`Reconcile failed for ${item._id}:`, error.message);
      pendingCount += 1;
    }
  }

  const balanceReport = await runDailyLedgerCheck(currentTime);
  const runId = `REC-${currentTime.getTime().toString(36).toUpperCase()}-${randomBytes(4).toString('hex').toUpperCase()}`;
  return ReconciliationRun.create({
    runId,
    runAt: currentTime,
    checkedCount: pending.length,
    creditedCount,
    pendingCount,
    reversedCount,
    escalatedCount,
    compensationCount,
    compensationPaise,
    ledgerBalanced: balanceReport.balanced,
    totalDebitPaise: balanceReport.totalDebitPaise,
    totalCreditPaise: balanceReport.totalCreditPaise,
    mismatchCount: balanceReport.mismatches.length,
    mismatches: balanceReport.mismatches,
    durationMs: Date.now() - started,
  });
}
