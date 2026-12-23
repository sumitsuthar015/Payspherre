import { randomBytes } from 'node:crypto';
import { Payment, JournalEntry, ReconciliationRun, SwitchTransaction } from '../models/index.js';
import { PAYMENT_STATES } from '../utils/paymentStates.js';
import { now as clockNow } from '../utils/clock.js';
import { istMidnight } from '../utils/schedule.js';
import { computeLedgerBalanceReport, computePerBankBalanceReport } from './ledger.js';
import { reconcileOne } from './switch/npciSwitch.js';
import {
  MAX_CREDIT_ATTEMPTS,
  MAX_REVERSAL_ATTEMPTS,
  nextRecoveryAction,
  findSwitchLedgerMismatches,
} from './switch/recovery.js';

export { MAX_CREDIT_ATTEMPTS, MAX_REVERSAL_ATTEMPTS, nextRecoveryAction, findSwitchLedgerMismatches };

// Delegate single-payment verification & recovery to the Demo NPCI Switch (signed ReqChkTxn/ReqCredit/ReqReversal/ReqCompensate)
export async function reconcileOnePayment(paymentId, { currentTime = clockNow() } = {}) {
  return reconcileOne(paymentId, { currentTime });
}

export async function runDailyLedgerCheck(currentTime = clockNow()) {
  const start = istMidnight(currentTime);
  const [entries, switchTxns] = await Promise.all([
    JournalEntry.find({ createdAt: { $gte: start } }).select('journalId txnId bankCode purpose lines').lean(),
    SwitchTransaction.find().sort({ createdAt: -1 }).limit(500).select('switchRefId txnId state').lean(),
  ]);
  const balanceReport = computeLedgerBalanceReport(entries);
  const perBank = computePerBankBalanceReport(entries);

  let switchMismatches = [];
  if (switchTxns.length > 0) {
    const txnIds = switchTxns.map((s) => s.txnId);
    const [payments, switchJournals] = await Promise.all([
      Payment.find({ txnId: { $in: txnIds } }).select('txnId state').lean(),
      JournalEntry.find({ txnId: { $in: txnIds } }).select('txnId purpose').lean(),
    ]);
    const paymentsByTxnId = new Map(payments.map((p) => [p.txnId, p]));
    const journalsByTxnId = new Map();
    for (const j of switchJournals) {
      if (!journalsByTxnId.has(j.txnId)) journalsByTxnId.set(j.txnId, []);
      journalsByTxnId.get(j.txnId).push(j);
    }
    switchMismatches = findSwitchLedgerMismatches(switchTxns, paymentsByTxnId, journalsByTxnId);
  }

  return {
    ...balanceReport,
    perBank,
    switchMismatches,
    balanced: balanceReport.balanced && perBank.allBalanced && switchMismatches.length === 0,
    mismatchCount: balanceReport.mismatches.length + switchMismatches.length,
  };
}

// Main idempotent reconciliation job — safe to run concurrently or repeatedly
export async function reconcilePendingPayments({ currentTime = clockNow(), limit = 200 } = {}) {
  const started = Date.now();
  // Risk-flagged payments remain visible in staff Escalated/Flagged queues, but DEBITED / CREDIT_PENDING
  // must still be recovered so customer funds are never stranded. Only escalated REVERSAL_PENDING stops auto-retry.
  const pending = await Payment.find({
    $or: [
      { state: { $in: [PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING] } },
      { state: PAYMENT_STATES.REVERSAL_PENDING, escalated: { $ne: true } },
    ],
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
    mismatchCount: balanceReport.mismatchCount,
    switchMismatchCount: balanceReport.switchMismatches.length,
    mismatches: [...balanceReport.mismatches, ...balanceReport.switchMismatches],
    perBank: balanceReport.perBank,
    durationMs: Date.now() - started,
  });
}
