import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import {
  Account,
  AdjustmentRequest,
  AuditLog,
  Customer,
  Dispute,
  JournalEntry,
  Notification,
  Payment,
  PaymentEvent,
  ReconciliationRun,
  Refund,
  ServiceMessageLog,
  SwitchTransaction,
  UnfreezeRequest,
} from '../models/index.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import { isValidPaise } from '../utils/lib.js';
import { advanceClockDays, advanceClockMs, getClockState, now as clockNow, resetClock } from '../utils/clock.js';
import { istMidnight } from '../utils/schedule.js';
import { computeLedgerBalanceReport, computePerBankBalanceReport } from '../services/ledger.js';
import { findSwitchLedgerMismatches, reconcilePendingPayments } from '../services/reconciler.js';
import { computeInterBankSettlementMatrix } from '../services/switch/recovery.js';
import { getSimulatorState, isSimulatorEnabled, resetSimulator, setSimulatorState } from '../services/simulator.js';
import { getBreakerSnapshot, resetBreakers } from '../services/switch/circuitBreaker.js';
import { backgroundQueue } from '../services/jobQueue.js';
import { getBankContainer, getUserContainer, invalidateUserContainer } from '../services/containers.js';
import { getLatencyMetrics } from '../middleware/observability.js';
import { parsePagination, setPaginationHeaders } from '../utils/pagination.js';
import * as bankService from '../services/bankService.js';

export const adminOps = Router();

const makeAdjustmentId = () => `ADJ-${randomBytes(4).toString('hex').toUpperCase()}`;
const ALLOWED_DISPUTE_RESOLUTION = ['UNDER_REVIEW', 'RESOLVED', 'REJECTED'];

async function audit(actor, action, entityType, entityId, summary, details, session) {
  const row = new AuditLog({ actor, action, entityType, entityId: String(entityId), summary, details });
  if (session) await row.save({ session });
  else await row.save();
}

// Escape user input before building a case-insensitive Mongo regex
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- Transaction Search & Full Timeline ----------
adminOps.get('/transactions', allow('employee', 'manager'), async (req, res) => {
  const filter = {};
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ txnId: rx }, { rrn: rx }, { payerName: rx }, { payeeName: rx }, { payerUpi: rx }, { payeeUpi: rx }];
  }
  const state = typeof req.query.state === 'string' ? req.query.state.trim().toUpperCase() : '';
  if (state) filter.state = state;
  if (req.query.escalated === 'true') filter.escalated = true;
  if (req.query.flagged === 'true') filter['riskFlags.0'] = { $exists: true };

  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
  const [total, rows] = await Promise.all([
    Payment.countDocuments(filter),
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
  ]);
  setPaginationHeaders(res, { page, limit, total, count: rows.length });
  res.json(rows.map((p) => ({
    id: p.id,
    txnId: p.txnId || `PS-${p.id.toUpperCase()}`,
    switchRefId: p.switchRefId || null,
    remitterBankCode: p.remitterBankCode || null,
    beneficiaryBankCode: p.beneficiaryBankCode || null,
    rrn: p.rrn || null,
    utr: p.utr || null,
    responseCode: p.responseCode || null,
    payerName: p.payerName,
    payeeName: p.payeeName,
    payerUpi: p.payerUpi || '',
    payeeUpi: p.payeeUpi || '',
    amountPaise: p.amountPaise,
    refundedPaise: p.refundedPaise || 0,
    state: p.state,
    status: p.status,
    reason: p.reason || null,
    isMerchantPayment: Boolean(p.isMerchantPayment),
    mcc: p.mcc || null,
    qrRef: p.qrRef || null,
    riskFlags: p.riskFlags || [],
    riskScore: p.riskScore || 0,
    escalated: Boolean(p.escalated),
    creditAttempts: p.creditAttempts || 0,
    reversalAttempts: p.reversalAttempts || 0,
    reversalDueAt: p.reversalDueAt || null,
    compensationPaidPaise: p.compensationPaidPaise || 0,
    createdAt: p.createdAt,
  })));
});

adminOps.get('/transactions/:txnId', allow('employee', 'manager'), async (req, res) => {
  const ref = str(req.params.txnId, 'txnId');
  const payment = (await Payment.findOne({ txnId: ref }))
    || (mongoose.isValidObjectId(ref) ? await Payment.findById(ref) : null);
  if (!payment) throw new HttpError(404, 'Transaction not found');
  const canonicalTxn = payment.txnId || `PS-${payment.id.toUpperCase()}`;
  const compPrefix = new RegExp(`^COMP-${escapeRegex(canonicalTxn)}-`);
  const [events, journals, disputes, refunds] = await Promise.all([
    PaymentEvent.find({ txnId: canonicalTxn }).sort({ createdAt: 1 }),
    JournalEntry.find({ $or: [{ txnId: canonicalTxn }, { txnId: compPrefix }] }).sort({ createdAt: 1 }),
    Dispute.find({ txnId: canonicalTxn }).sort({ createdAt: -1 }),
    Refund.find({ txnId: canonicalTxn }).sort({ createdAt: -1 }),
  ]);
  const traceTxnIds = [
    canonicalTxn,
    ...refunds.map((r) => r.refundId),
    ...disputes.map((d) => d.returnTxnId).filter(Boolean),
  ];
  const messages = await ServiceMessageLog.find({ txnId: { $in: traceTxnIds } }).sort({ createdAt: 1 }).lean();
  res.json({
    payment: {
      id: payment.id,
      txnId: canonicalTxn,
      switchRefId: payment.switchRefId || null,
      remitterBankCode: payment.remitterBankCode || null,
      beneficiaryBankCode: payment.beneficiaryBankCode || null,
      rrn: payment.rrn || null,
      utr: payment.utr || null,
      bankRefId: payment.bankRefId || null,
      responseCode: payment.responseCode || null,
      idempotencyKey: payment.idempotencyKey || payment.requestId,
      payerName: payment.payerName,
      payeeName: payment.payeeName,
      payerUpi: payment.payerUpi || '',
      payeeUpi: payment.payeeUpi || '',
      amountPaise: payment.amountPaise,
      refundedPaise: payment.refundedPaise || 0,
      state: payment.state,
      status: payment.status,
      reason: payment.reason || null,
      isMerchantPayment: Boolean(payment.isMerchantPayment),
      mcc: payment.mcc || null,
      qrRef: payment.qrRef || null,
      riskFlags: payment.riskFlags || [],
      riskScore: payment.riskScore || 0,
      escalated: Boolean(payment.escalated),
      creditAttempts: payment.creditAttempts || 0,
      reversalAttempts: payment.reversalAttempts || 0,
      reversalDueAt: payment.reversalDueAt || null,
      compensationPaidPaise: payment.compensationPaidPaise || 0,
      createdAt: payment.createdAt,
    },
    events: events.map((ev) => ({
      fromState: ev.fromState,
      toState: ev.toState,
      actorType: ev.actorType,
      actorId: ev.actorId || null,
      reason: ev.reason || null,
      at: ev.createdAt,
    })),
    journals: journals.map((j) => ({
      journalId: j.journalId,
      txnId: j.txnId,
      bankCode: j.bankCode || 'LEGACY',
      purpose: j.purpose,
      note: j.note || '',
      lines: j.lines,
      at: j.createdAt,
    })),
    messages: messages.map((m) => ({
      msgId: m.msgId,
      msgType: m.msgType,
      source: m.source,
      target: m.target,
      txnId: m.txnId,
      responseCode: m.responseCode || null,
      status: m.status || null,
      verified: Boolean(m.verified),
      latencyMs: m.latencyMs || 0,
      summary: m.summary || '',
      at: m.createdAt,
    })),
    disputes: disputes.map((d) => ({
      ticketId: d.ticketId,
      type: d.type,
      status: d.status,
      recipientConsent: d.recipientConsent,
      amountPaise: d.amountPaise,
      reason: d.reason,
      returnTxnId: d.returnTxnId || null,
      resolutionNote: d.resolutionNote || null,
      createdAt: d.createdAt,
    })),
    refunds: refunds.map((r) => ({
      refundId: r.refundId,
      amountPaise: r.amountPaise,
      reason: r.reason,
      status: r.status,
      journalId: r.journalId,
      at: r.createdAt,
    })),
  });
});

// ---------- Dispute & Fraud Review Queue ----------
adminOps.get('/disputes', allow('employee', 'manager'), async (req, res) => {
  const filter = {};
  if (typeof req.query.status === 'string' && req.query.status.trim()) {
    filter.status = req.query.status.trim().toUpperCase();
  }
  const rows = await Dispute.find(filter).sort({ createdAt: -1 }).limit(100);
  const userIds = [...new Set(rows.flatMap((d) => [String(d.raisedBy), d.counterparty ? String(d.counterparty) : null]).filter(Boolean))];
  const customers = userIds.length ? await Customer.find({ _id: { $in: userIds } }).select('name mobile') : [];
  const byId = new Map(customers.map((c) => [c.id, c]));
  res.json(rows.map((d) => ({
    ticketId: d.ticketId,
    txnId: d.txnId,
    type: d.type,
    status: d.status,
    recipientConsent: d.recipientConsent,
    amountPaise: d.amountPaise,
    reason: d.reason,
    raisedByName: byId.get(String(d.raisedBy))?.name || 'Customer',
    counterpartyName: d.counterparty ? (byId.get(String(d.counterparty))?.name || 'Counterparty') : null,
    returnTxnId: d.returnTxnId || null,
    resolutionNote: d.resolutionNote || null,
    createdAt: d.createdAt,
    resolvedAt: d.resolvedAt || null,
  })));
});

adminOps.post('/disputes/:ticketId/resolve', allow('manager'), async (req, res) => {
  const ticketId = str(req.params.ticketId, 'ticketId');
  const status = str(req.body.status, 'status').toUpperCase();
  const resolutionNote = typeof req.body.resolutionNote === 'string' ? req.body.resolutionNote.trim().slice(0, 300) : '';
  if (!ALLOWED_DISPUTE_RESOLUTION.includes(status)) {
    throw new HttpError(400, 'Choose UNDER_REVIEW, RESOLVED, or REJECTED');
  }
  const updated = await Dispute.findOneAndUpdate(
    { ticketId, status: { $in: ['OPEN', 'UNDER_REVIEW', 'AWAITING_CONSENT'] } },
    {
      $set: {
        status,
        resolutionNote: resolutionNote || `Marked ${status} by manager`,
        resolvedBy: req.user.id,
        ...(status !== 'UNDER_REVIEW' && { resolvedAt: clockNow() }),
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated) throw new HttpError(404, 'Open dispute ticket not found');
  await audit(req.user.id, 'dispute.resolve', 'dispute', ticketId, `Set dispute ${ticketId} to ${status}`, { status, resolutionNote });
  res.json({ ticketId: updated.ticketId, status: updated.status, resolutionNote: updated.resolutionNote });
});

// ---------- Maker-Checker Manual Adjustments ----------
adminOps.get('/adjustments', allow('employee', 'manager'), async (_req, res) => {
  const rows = await AdjustmentRequest.find()
    .sort({ createdAt: -1 })
    .limit(100)
    .populate('account', 'accountNumber bankCode')
    .populate('requestedBy', 'username role')
    .populate('decidedBy', 'username role');
  res.json(rows.map((a) => ({
    id: a.id,
    adjustmentId: a.adjustmentId,
    accountNumber: a.account?.accountNumber || '',
    bankCode: a.account?.bankCode || '',
    direction: a.direction,
    amountPaise: a.amountPaise,
    reason: a.reason,
    status: a.status,
    journalId: a.journalId || null,
    decisionNote: a.decisionNote || null,
    requestedBy: a.requestedBy ? { id: String(a.requestedBy._id), username: a.requestedBy.username, role: a.requestedBy.role } : null,
    decidedBy: a.decidedBy ? { id: String(a.decidedBy._id), username: a.decidedBy.username, role: a.decidedBy.role } : null,
    createdAt: a.createdAt,
    decidedAt: a.decidedAt || null,
  })));
});

adminOps.post('/adjustments', allow('employee', 'manager'), async (req, res) => {
  const accountNumber = str(req.body.accountNumber, 'accountNumber');
  const direction = str(req.body.direction, 'direction').toLowerCase();
  const reason = str(req.body.reason, 'reason').slice(0, 300);
  const { amountPaise } = req.body;
  if (!['credit', 'debit'].includes(direction)) throw new HttpError(400, 'Direction must be credit or debit');
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid amount');
  if (reason.length < 5) throw new HttpError(400, 'Provide a clear reason (at least 5 characters)');

  const account = await Account.findOne({ accountNumber });
  if (!account) throw new HttpError(404, 'Account not found');

  const adjustmentId = makeAdjustmentId();
  let created;
  await mongoose.connection.transaction(async (session) => {
    [created] = await AdjustmentRequest.create([{
      adjustmentId,
      account: account._id,
      direction,
      amountPaise,
      reason,
      requestedBy: req.user.id,
      status: 'pending',
    }], { session });
    await audit(
      req.user.id,
      'adjustment.request',
      'adjustment',
      adjustmentId,
      `Requested manual ${direction} of ${amountPaise} paise on ${accountNumber}`,
      { accountNumber, direction, amountPaise, reason },
      session,
    );
  });
  res.status(201).json({ id: created.id, adjustmentId: created.adjustmentId, status: created.status });
});

adminOps.post('/adjustments/:id/approve', allow('manager'), async (req, res) => {
  const decisionNote = typeof req.body.decisionNote === 'string' ? req.body.decisionNote.trim().slice(0, 300) : '';
  const target = await AdjustmentRequest.findById(req.params.id);
  if (!target) throw new HttpError(404, 'Adjustment request not found');
  if (target.status !== 'pending') throw new HttpError(409, 'Adjustment request is no longer pending');
  // Strict maker-checker invariant: requester can NEVER approve their own adjustment
  if (String(target.requestedBy) === req.user.id) {
    throw new HttpError(403, 'A second approver (different manager) must approve this manual adjustment');
  }

  let journalId;
  await mongoose.connection.transaction(async (session) => {
    const locked = await AdjustmentRequest.findOneAndUpdate(
      { _id: target._id, status: 'pending', requestedBy: { $ne: req.user.id } },
      { $set: { status: 'approved', decidedBy: req.user.id, decidedAt: clockNow(), decisionNote } },
      { session, returnDocument: 'after' },
    );
    if (!locked) throw new HttpError(409, 'Adjustment request is no longer pending or requires a different approver');

    const move = locked.direction === 'credit'
      ? bankService.credit({
        toId: locked.account,
        amountPaise: locked.amountPaise,
        note: `Manual adj ${locked.adjustmentId}: ${locked.reason}`,
        txnId: locked.adjustmentId,
        journalPurpose: 'ADJUSTMENT',
        counterSystemCode: 'ADJUSTMENT_POOL',
      }, session)
      : bankService.debit({
        fromId: locked.account,
        amountPaise: locked.amountPaise,
        note: `Manual adj ${locked.adjustmentId}: ${locked.reason}`,
        txnId: locked.adjustmentId,
        journalPurpose: 'ADJUSTMENT',
        counterSystemCode: 'ADJUSTMENT_POOL',
      }, session);

    const { journal } = await move;
    journalId = journal.journalId;
    await AdjustmentRequest.updateOne({ _id: locked._id }, { $set: { journalId } }, { session });
    await audit(
      req.user.id,
      'adjustment.approve',
      'adjustment',
      locked.adjustmentId,
      `Approved manual ${locked.direction} of ${locked.amountPaise} paise`,
      { journalId, requestedBy: String(locked.requestedBy), decisionNote },
      session,
    );
  });
  res.json({ ok: true, adjustmentId: target.adjustmentId, status: 'approved', journalId });
});

adminOps.post('/adjustments/:id/reject', allow('manager'), async (req, res) => {
  const decisionNote = typeof req.body.decisionNote === 'string' ? req.body.decisionNote.trim().slice(0, 300) : '';
  const updated = await AdjustmentRequest.findOneAndUpdate(
    { _id: req.params.id, status: 'pending' },
    { $set: { status: 'rejected', decidedBy: req.user.id, decidedAt: clockNow(), decisionNote } },
    { returnDocument: 'after' },
  );
  if (!updated) throw new HttpError(409, 'Adjustment request is no longer pending');
  await audit(
    req.user.id,
    'adjustment.reject',
    'adjustment',
    updated.adjustmentId,
    `Rejected manual adjustment ${updated.adjustmentId}`,
    { decisionNote },
  );
  res.json({ ok: true, adjustmentId: updated.adjustmentId, status: 'rejected' });
});

// ---------- Reconciliation & Daily Ledger Balance Report ----------
adminOps.get('/reports/reconciliation', allow('employee', 'manager'), async (_req, res) => {
  const realToday = istMidnight(new Date());
  // Single JournalEntry query replaces scanning the full collection twice (today vs overall)
  const [runs, allEntries, switchTxns] = await Promise.all([
    ReconciliationRun.find().sort({ createdAt: -1 }).limit(20).lean(),
    JournalEntry.find().select('journalId txnId bankCode purpose lines createdAt').lean(),
    SwitchTransaction.find().sort({ createdAt: -1 }).limit(500).select('switchRefId txnId state').lean(),
  ]);
  const todayEntries = allEntries.filter((e) => e.createdAt && new Date(e.createdAt) >= realToday);
  let switchMismatches = [];
  if (switchTxns.length > 0) {
    const txnIds = switchTxns.map((s) => s.txnId);
    const payments = await Payment.find({ txnId: { $in: txnIds } }).select('txnId state').lean();
    const paymentsByTxnId = new Map(payments.map((p) => [p.txnId, p]));
    const journalsByTxnId = new Map();
    for (const j of allEntries) {
      if (!journalsByTxnId.has(j.txnId)) journalsByTxnId.set(j.txnId, []);
      journalsByTxnId.get(j.txnId).push(j);
    }
    switchMismatches = findSwitchLedgerMismatches(switchTxns, paymentsByTxnId, journalsByTxnId);
  }
  res.json({
    today: computeLedgerBalanceReport(todayEntries),
    todayPerBank: computePerBankBalanceReport(todayEntries),
    overall: computeLedgerBalanceReport(allEntries),
    perBank: computePerBankBalanceReport(allEntries),
    switchMismatches,
    runs,
  });
});

// Per-bank ledger totals, inter-bank bilateral settlement matrix, Switch-vs-Bank mismatches, breakers & queue
adminOps.get('/reports/settlement', allow('employee', 'manager'), async (_req, res) => {
  const [allEntries, switchTxns] = await Promise.all([
    JournalEntry.find().select('journalId txnId bankCode purpose lines createdAt').lean(),
    SwitchTransaction.find().sort({ createdAt: -1 }).limit(1000).select('switchRefId txnId remitterBankCode beneficiaryBankCode amountPaise state').lean(),
  ]);
  let switchMismatches = [];
  if (switchTxns.length > 0) {
    const txnIds = switchTxns.map((s) => s.txnId);
    const payments = await Payment.find({ txnId: { $in: txnIds } }).select('txnId state').lean();
    const paymentsByTxnId = new Map(payments.map((p) => [p.txnId, p]));
    const journalsByTxnId = new Map();
    for (const j of allEntries) {
      if (!journalsByTxnId.has(j.txnId)) journalsByTxnId.set(j.txnId, []);
      journalsByTxnId.get(j.txnId).push(j);
    }
    switchMismatches = findSwitchLedgerMismatches(switchTxns, paymentsByTxnId, journalsByTxnId);
  }
  res.json({
    perBank: computePerBankBalanceReport(allEntries),
    settlement: computeInterBankSettlementMatrix(switchTxns),
    switchMismatches,
    breakers: getBreakerSnapshot(),
    queue: backgroundQueue.getStats(),
  });
});

adminOps.post('/reconcile/run', allow('manager'), async (req, res) => {
  if (req.body.async === true) {
    const queued = backgroundQueue.enqueue(
      'reconcile-run',
      () => reconcilePendingPayments(),
      { dedupeKey: 'reconcile-run' },
    );
    await audit(req.user.id, 'reconcile.enqueue', 'reconciliation', 'queue', 'Queued async reconciliation job', queued);
    return res.status(202).json({ ...queued, queue: backgroundQueue.getStats() });
  }
  const run = await reconcilePendingPayments();
  await audit(
    req.user.id,
    'reconcile.run',
    'reconciliation',
    run.runId,
    `Manual reconciliation checked ${run.checkedCount} pending payment(s)`,
    { creditedCount: run.creditedCount, reversedCount: run.reversedCount, escalatedCount: run.escalatedCount, mismatchCount: run.mismatchCount },
  );
  res.json(run);
});

// ---------- Demo Failure Simulator & Test Clock (staff-protected, gated by ENABLE_SIMULATOR) ----------
adminOps.get('/simulator', allow('employee', 'manager'), (_req, res) => {
  res.json({
    enabled: isSimulatorEnabled(),
    state: getSimulatorState(),
    clock: getClockState(),
    breakers: getBreakerSnapshot(),
    queue: backgroundQueue.getStats(),
  });
});

adminOps.post('/simulator', allow('manager'), async (req, res) => {
  const next = req.body.reset === true ? (resetBreakers(), resetSimulator()) : setSimulatorState(req.body);
  if (req.body.resetBreakers === true) {
    resetBreakers(req.body.bankCode);
  }
  await audit(req.user.id, 'simulator.update', 'simulator', 'global', 'Updated demo failure simulator flags', next);
  res.json({
    enabled: isSimulatorEnabled(),
    state: next,
    clock: getClockState(),
    breakers: getBreakerSnapshot(),
    queue: backgroundQueue.getStats(),
  });
});

adminOps.post('/clock', allow('manager'), async (req, res) => {
  if (!isSimulatorEnabled()) {
    throw new HttpError(403, 'Test clock is disabled (ENABLE_SIMULATOR=false)');
  }
  const action = str(req.body.action, 'action').toLowerCase();
  if (action === 'reset') {
    resetClock();
  } else if (action === 'advance') {
    const days = Number(req.body.days || 0);
    const minutes = Number(req.body.minutes || 0);
    if (!Number.isFinite(days) || !Number.isFinite(minutes) || (days === 0 && minutes === 0) || Math.abs(days) > 365 || Math.abs(minutes) > 10_080) {
      throw new HttpError(400, 'Specify valid days (-365..365) or minutes (-10080..10080)');
    }
    if (days !== 0) advanceClockDays(days);
    if (minutes !== 0) advanceClockMs(minutes * 60_000);
  } else {
    throw new HttpError(400, 'Clock action must be advance or reset');
  }
  const clock = getClockState();
  await audit(req.user.id, 'clock.update', 'clock', 'global', `Test clock ${action}`, clock);
  res.json({ enabled: isSimulatorEnabled(), clock });
});

// Safe duplicate-request replay verifier: checks idempotency key uniqueness and single-shot journal legs
adminOps.post('/simulator/duplicate', allow('manager'), async (req, res) => {
  if (!isSimulatorEnabled()) {
    throw new HttpError(403, 'Simulator is disabled (ENABLE_SIMULATOR=false)');
  }
  const ref = typeof req.body.txnId === 'string' && req.body.txnId.trim() ? req.body.txnId.trim() : null;
  const payment = ref
    ? await Payment.findOne({ txnId: ref })
    : await Payment.findOne({ self: { $ne: true }, txnId: { $exists: true } }).sort({ createdAt: -1 });
  if (!payment) throw new HttpError(404, 'No payment found to run duplicate-request check');

  const key = payment.idempotencyKey || payment.requestId;
  // Simulate 3 concurrent duplicate lookups against the unique (payer, requestId) key
  const [hits, debitEntries, creditEntries, reversalEntries] = await Promise.all([
    Promise.all([1, 2, 3].map(() => Payment.find({ payer: payment.payer, requestId: key }).select('txnId').lean())),
    JournalEntry.countDocuments({ txnId: payment.txnId, purpose: 'PAYMENT_DEBIT' }),
    JournalEntry.countDocuments({ txnId: payment.txnId, purpose: 'PAYMENT_CREDIT' }),
    JournalEntry.countDocuments({ txnId: payment.txnId, purpose: 'PAYMENT_REVERSAL' }),
  ]);
  const counts = hits.map((list) => list.length);
  const safe = counts.every((c) => c === 1) && debitEntries <= 1 && creditEntries <= 1 && reversalEntries <= 1;

  await audit(
    req.user.id,
    'simulator.duplicate',
    'payment',
    payment.txnId,
    `Simulated 3x duplicate-request check on ${payment.txnId}`,
    { idempotencyKey: key, paymentRecordCounts: counts, debitEntries, creditEntries, reversalEntries, safe },
  );
  res.json({
    txnId: payment.txnId,
    idempotencyKey: key,
    replays: 3,
    paymentRecords: Math.max(...counts),
    debitEntries,
    creditEntries,
    reversalEntries,
    safe,
  });
});

// ---------- DB-First User & Bank Containers (Redis-cached snapshots, durable DB logs) ----------
const isContainerLookupId = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || /^\d{10}$/.test(value);

adminOps.get('/containers/user', allow('employee', 'manager'), async (req, res) => {
  const q = str(req.query.q, 'q');
  if (q.length > 120) throw new HttpError(400, 'Query is too long');
  if (!isContainerLookupId(q)) {
    throw new HttpError(400, 'User container can only be accessed by email or 10-digit mobile number');
  }
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const container = await getUserContainer(q, { limit });
  if (!container) throw new HttpError(404, 'User container not found');
  res.json(container);
});

adminOps.get('/containers/bank/:bankCode', allow('employee', 'manager'), async (req, res) => {
  const bankCode = str(req.params.bankCode, 'bankCode').toUpperCase();
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const txnId = typeof req.query.txnId === 'string' && req.query.txnId.trim() ? req.query.txnId.trim().slice(0, 64) : undefined;
  const container = await getBankContainer(bankCode, { txnId, limit });
  if (!container) throw new HttpError(404, 'Unknown bank code');
  res.json(container);
});

// ---------- Latency & Error Metrics (Manager only, sliding window per route) ----------
adminOps.get('/metrics', allow('manager'), (_req, res) => {
  res.json(getLatencyMetrics());
});

// ---------- Self-Service Account Unfreeze Queue (manager approves/rejects) ----------
adminOps.get('/unfreeze-requests', allow('employee', 'manager'), async (req, res) => {
  const filter = {};
  if (typeof req.query.status === 'string' && req.query.status.trim()) {
    filter.status = req.query.status.trim().toLowerCase();
  }
  const rows = await UnfreezeRequest.find(filter)
    .sort({ createdAt: -1 })
    .limit(100)
    .populate('customer', 'name mobile email')
    .populate('account', 'bankCode accountNumber status')
    .populate('decidedBy', 'username role')
    .lean();

  // Auto-resolve orphaned pending requests whose account is already active (e.g. unfrozen before this sync fix)
  const stale = rows.filter((r) => r.status === 'pending' && r.account?.status === 'active');
  if (stale.length) {
    const now = clockNow();
    await UnfreezeRequest.updateMany(
      { _id: { $in: stale.map((r) => r._id) }, status: 'pending' },
      { $set: { status: 'approved', decidedAt: now, decisionNote: 'Account already active' } },
    );
    for (const r of stale) {
      r.status = 'approved';
      r.decidedAt = now;
      r.decisionNote = 'Account already active';
    }
  }

  res.json(rows.map((r) => ({
    id: String(r._id),
    requestId: r.requestId,
    customerName: r.customer?.name || 'Customer',
    customerMobile: r.customer?.mobile || '',
    accountId: r.account ? String(r.account._id) : '',
    bankCode: r.account?.bankCode || '',
    accountNumber: r.account?.accountNumber || '',
    last4: r.account?.accountNumber ? r.account.accountNumber.slice(-4) : '',
    accountStatus: r.account?.status || '',
    reason: r.reason,
    status: r.status,
    decisionNote: r.decisionNote || null,
    decidedBy: r.decidedBy ? { id: String(r.decidedBy._id), username: r.decidedBy.username, role: r.decidedBy.role } : null,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt || null,
  })));
});

adminOps.post('/unfreeze-requests/:id/approve', allow('manager'), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid request id');
  const decisionNote = typeof req.body.decisionNote === 'string' ? req.body.decisionNote.trim().slice(0, 300) : '';
  let ownerId = null;
  let last4 = '';
  let requestId = '';
  await mongoose.connection.transaction(async (session) => {
    const locked = await UnfreezeRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { $set: { status: 'approved', decidedBy: req.user.id, decidedAt: clockNow(), decisionNote: decisionNote || 'Approved by manager' } },
      { session, returnDocument: 'after' },
    );
    if (!locked) throw new HttpError(409, 'Unfreeze request is no longer pending');
    const account = await Account.findById(locked.account).session(session);
    if (!account) throw new HttpError(404, 'Account not found');
    const previous = account.status;
    account.status = 'active';
    await account.save({ session });
    ownerId = String(locked.customer);
    last4 = account.accountNumber.slice(-4);
    requestId = locked.requestId;
    await audit(
      req.user.id,
      'account.unfreeze.approve',
      'unfreeze',
      locked.requestId,
      `Approved unfreeze request ${locked.requestId} for account ending ${last4}`,
      { account: String(account._id), previous, next: 'active', decisionNote },
      session,
    );
    await Notification.create([{
      user: locked.customer,
      actor: locked.customer,
      type: 'security',
      title: 'Account unfrozen',
      body: `Your unfreeze request ${locked.requestId} for account ending ${last4} was approved.`,
    }], { session });
  });
  await invalidateUserContainer(ownerId);
  res.json({ ok: true, requestId, status: 'approved', accountStatus: 'active' });
});

adminOps.post('/unfreeze-requests/:id/reject', allow('manager'), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid request id');
  const decisionNote = typeof req.body.decisionNote === 'string' ? req.body.decisionNote.trim().slice(0, 300) : '';
  const updated = await UnfreezeRequest.findOneAndUpdate(
    { _id: req.params.id, status: 'pending' },
    { $set: { status: 'rejected', decidedBy: req.user.id, decidedAt: clockNow(), decisionNote: decisionNote || 'Rejected by manager' } },
    { returnDocument: 'after' },
  );
  if (!updated) throw new HttpError(409, 'Unfreeze request is no longer pending');
  await audit(
    req.user.id,
    'account.unfreeze.reject',
    'unfreeze',
    updated.requestId,
    `Rejected unfreeze request ${updated.requestId}`,
    { decisionNote },
  );
  await Notification.create({
    user: updated.customer,
    actor: updated.customer,
    type: 'security',
    title: 'Unfreeze request declined',
    body: `Request ${updated.requestId} was declined by bank staff${decisionNote ? `: ${decisionNote}` : '.'}`,
  });
  res.json({ ok: true, requestId: updated.requestId, status: 'rejected' });
});
