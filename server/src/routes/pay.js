import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { UpiProfile, Payment, PaymentEvent, Notification, ScheduledPayment, BlockedPayee, Dispute, Refund } from '../models/index.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import { attempt, checkSecretAttempt, failSecretAttempt, clearSecretAttempt } from '../middleware/rateLimit.js';
import { isValidPaise, isPin, isBillRef, BILLERS, demoBill, computeBillReminders } from '../utils/lib.js';
import { awardReferralIfEligible, REFERRAL_MIN_PAYMENT_PAISE } from '../services/referrals.js';
import { istMidnight } from '../utils/schedule.js';
import {
  PAYMENT_STATES,
  PER_PAYMENT_LIMIT,
  DAILY_LIMIT,
  LIMIT_COUNTED_STATES,
  newTxnId,
  isValidIdempotencyKey,
} from '../utils/paymentStates.js';
import { recordPaymentEvent } from '../services/ledger.js';
import { generateRrn, RESPONSE_CODES, responseCodeForState } from '../utils/bankProtocol.js';
import { isFirstTimePayeeFor } from '../services/risk.js';
import { reconcileOnePayment } from '../services/reconciler.js';
import * as bankService from '../services/bankService.js';
import { initiatePay } from '../services/psp/payerPsp.js';
import { resolveVpa } from '../services/switch/npciSwitch.js';

export const pay = Router();
export { DAILY_LIMIT, PER_PAYMENT_LIMIT };
const MAX_PENDING_SCHEDULED = 25;

// Counts committed debits AND in-flight pending debits so parallel requests cannot bypass the daily cap
export async function assertDailyLimit(payerId, amountPaise, session) {
  const [today] = await Payment.aggregate([
    {
      $match: {
        payer: new mongoose.Types.ObjectId(payerId),
        self: { $ne: true },
        createdAt: { $gte: istMidnight() },
        $or: [
          { state: { $in: LIMIT_COUNTED_STATES } },
          { state: { $exists: false }, status: 'success' },
        ],
      },
    },
    { $group: { _id: null, total: { $sum: '$amountPaise' } } },
  ]).session(session);
  if ((today?.total ?? 0) + amountPaise > DAILY_LIMIT) {
    throw new HttpError(409, 'Daily limit of Rs 1,00,000 exceeded');
  }
}

export function readIdempotencyKey(req) {
  const raw = req.get('Idempotency-Key') || req.body.idempotencyKey || req.body.requestId;
  const key = str(raw, 'requestId');
  if (!isValidIdempotencyKey(key)) throw new HttpError(400, 'Invalid idempotency key');
  return key;
}

// "to" is a UPI ID or registered 10-digit mobile number; resolved via Demo NPCI Switch metadata directory
export async function findPayee(to, myId) {
  const { profile, customer, account } = await resolveVpa(to, myId);
  return { profile, name: customer.name, customer, account };
}

pay.post('/lookup', allow('upi'), async (req, res) => {
  await attempt(`lookup:${req.user.id}`, 60);
  const { profile, name, customer, account } = await findPayee(str(req.body.to, 'to'), req.user.id);
  const [isFirstTimePayee, blockedExists] = await Promise.all([
    isFirstTimePayeeFor(req.user.id, profile.customer),
    BlockedPayee.exists({ owner: req.user.id, blockedCustomer: profile.customer }),
  ]);
  const blockedByMe = Boolean(blockedExists);
  res.json({
    name,
    upiId: profile.upiId,
    payeeType: customer.isMerchant ? 'MERCHANT' : 'PERSON',
    mcc: customer.merchantCode || null,
    verifiedMerchant: Boolean(customer.isMerchant && customer.merchantVerified),
    accountType: account?.accountType || 'SAVINGS',
    bankCode: account?.bankCode || null,
    bankName: account?.bankName || null,
    isFirstTimePayee,
    blockedByMe: Boolean(blockedByMe),
  });
});

pay.get('/scheduled-payments', allow('upi'), async (req, res) => {
  const rows = await ScheduledPayment.find({ payer: req.user.id }).sort({ runAt: 1 }).limit(100);
  res.json(rows.map((p) => ({
    id: p.id, payeeName: p.payeeName, payeeUpi: p.payeeUpi, amountPaise: p.amountPaise,
    note: p.note, runAt: p.runAt, status: p.status, reason: p.reason,
  })));
});

pay.post('/scheduled-payments', allow('upi'), async (req, res) => {
  await attempt(`schedule:${req.user.id}`, 30);
  const accountId = str(req.body.accountId, 'accountId');
  const to = str(req.body.to, 'to');
  const runAt = new Date(req.body.runAt);
  if (!Number.isFinite(runAt.getTime()) || runAt.getTime() < Date.now() + 60_000 || runAt.getTime() > Date.now() + 366 * 86_400_000) {
    throw new HttpError(400, 'Choose a date at least one minute from now and within one year');
  }
  if (!isValidPaise(req.body.amountPaise) || req.body.amountPaise > PER_PAYMENT_LIMIT) {
    throw new HttpError(400, 'Invalid amount');
  }
  await checkPin(req.user.id, accountId, req.body.pin);
  const { profile, name } = await findPayee(to, req.user.id);
  const pendingCount = await ScheduledPayment.countDocuments({ payer: req.user.id, status: 'pending' });
  if (pendingCount >= MAX_PENDING_SCHEDULED) {
    throw new HttpError(409, `You can have at most ${MAX_PENDING_SCHEDULED} pending scheduled payments`);
  }
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 80) : '';
  const scheduled = await ScheduledPayment.create({
    payer: req.user.id, account: accountId, payee: profile.customer, payeeName: name,
    payeeUpi: profile.upiId, amountPaise: req.body.amountPaise, note, runAt,
  });
  res.status(201).json({ id: scheduled.id, runAt: scheduled.runAt });
});

pay.post('/scheduled-payments/:id/cancel', allow('upi'), async (req, res) => {
  const scheduled = await ScheduledPayment.findOneAndUpdate(
    { _id: req.params.id, payer: req.user.id, status: 'pending', runAt: { $gt: new Date() } },
    { $set: { status: 'cancelled' } },
    { returnDocument: 'after' },
  );
  if (!scheduled) throw new HttpError(409, 'This payment is no longer pending');
  res.json({ status: scheduled.status });
});

export async function checkPin(customerId, accountId, pin) {
  const mine = await UpiProfile.findOne({ customer: customerId });
  const link = mine?.links.find((l) => String(l.account) === accountId);
  if (!link) throw new HttpError(404, 'Account is not linked');
  await checkSecretAttempt('pin', customerId);
  if (!isPin(pin) || !(await bcrypt.compare(pin, link.pinHash))) {
    await failSecretAttempt('pin', customerId);
    throw new HttpError(400, 'Wrong UPI PIN');
  }
  await clearSecretAttempt('pin', customerId);
  return mine;
}

export const formatPaymentReply = (p) => ({
  id: p.id,
  txnId: p.txnId || `PS-${p.id.toUpperCase()}`,
  switchRefId: p.switchRefId || null,
  remitterBankCode: p.remitterBankCode || null,
  beneficiaryBankCode: p.beneficiaryBankCode || null,
  rrn: p.rrn || null,
  utr: p.utr || null,
  bankRefId: p.bankRefId || null,
  responseCode: p.responseCode || responseCodeForState(p.state || (p.status === 'success' ? PAYMENT_STATES.SUCCESS : PAYMENT_STATES.FAILED), p.reason),
  idempotencyKey: p.idempotencyKey || p.requestId,
  state: p.state || (p.status === 'success' ? PAYMENT_STATES.SUCCESS : PAYMENT_STATES.FAILED),
  status: p.status,
  reason: p.reason,
  amountPaise: p.amountPaise,
  payeeName: p.payeeName,
  riskFlags: p.riskFlags || [],
  riskScore: p.riskScore || 0,
  escalated: Boolean(p.escalated),
  createdAt: p.createdAt,
});

export const send = (res, p) => res.json(formatPaymentReply(p));

async function recordFailedBeforeDebit(record, reason) {
  const key = { payer: record.payer, requestId: record.requestId };
  try {
    let created;
    await mongoose.connection.transaction(async (session) => {
      [created] = await Payment.create([{
        ...record,
        state: PAYMENT_STATES.FAILED,
        status: 'failed',
        responseCode: responseCodeForState(PAYMENT_STATES.FAILED, reason),
        reason,
      }], { session });
      await recordPaymentEvent({
        payment: created._id, txnId: record.txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'customer', actorId: record.payer, session,
      });
      await recordPaymentEvent({
        payment: created._id, txnId: record.txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.FAILED, actorType: 'system', reason, session,
      });
    });
    return created;
  } catch (e) {
    if (e.code === 11000) return Payment.findOne(key);
    throw e;
  }
}

// Single-transaction settlement for bills, self transfers, and bank transfers (with double-entry + events)
export async function settle(res, record, moveMoney) {
  const key = { payer: record.payer, requestId: record.requestId };
  const txnId = record.txnId || newTxnId();
  const fullRecord = {
    ...record,
    txnId,
    rrn: record.rrn || generateRrn(),
    idempotencyKey: record.idempotencyKey || record.requestId,
  };
  let settledPayment = null;
  try {
    await mongoose.connection.transaction(async (session) => {
      if (!fullRecord.self) await assertDailyLimit(fullRecord.payer, fullRecord.amountPaise, session);
      const result = await moveMoney(session, txnId);
      const [payment] = await Payment.create([{
        ...fullRecord,
        state: PAYMENT_STATES.SUCCESS,
        status: 'success',
        responseCode: RESPONSE_CODES.SUCCESS,
        ...(result?.bankRefId && { bankRefId: result.bankRefId }),
        ...(result?.utr && { utr: result.utr }),
        ...(result?.journal && { debitJournalId: result.journal.journalId, creditJournalId: result.journal.journalId }),
      }], { session });
      settledPayment = payment;
      await recordPaymentEvent({
        payment: payment._id, txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'customer', actorId: fullRecord.payer, session,
      });
      await recordPaymentEvent({
        payment: payment._id, txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.DEBITED, actorType: 'system', session,
      });
      await recordPaymentEvent({
        payment: payment._id, txnId, fromState: PAYMENT_STATES.DEBITED, toState: PAYMENT_STATES.CREDITED, actorType: 'system', session,
      });
      await recordPaymentEvent({
        payment: payment._id, txnId, fromState: PAYMENT_STATES.CREDITED, toState: PAYMENT_STATES.SUCCESS, actorType: 'system', session,
      });
      if (fullRecord.payee && !fullRecord.self) {
        await Notification.create([{
          user: fullRecord.payee,
          actor: fullRecord.payer,
          type: 'payment',
          title: 'Money received',
          body: `${fullRecord.payerName} sent you money`,
          payment: payment.id,
        }], { session });
      }
    });
  } catch (e) {
    if (e.code === 11000) return send(res, await Payment.findOne(key));
    if (!e.status) throw e;
    return send(res, await recordFailedBeforeDebit(fullRecord, e.message));
  }
  const latest = settledPayment || await Payment.findOne(key);
  if (latest && !fullRecord.self && fullRecord.amountPaise >= REFERRAL_MIN_PAYMENT_PAISE) {
    setImmediate(() => {
      awardReferralIfEligible(fullRecord.payer, latest._id, fullRecord.amountPaise).catch(() => {});
    });
  }
  send(res, latest);
}

// UPI P2P payment routed through Payer PSP -> Demo NPCI Switch -> Remitter Bank / Beneficiary Bank.
// PIN verification and balance mutations execute strictly inside the bank nodes over signed envelopes.
pay.post('/pay', allow('upi'), async (req, res) => {
  const to = str(req.body.to, 'to');
  const accountId = str(req.body.accountId, 'accountId');
  const idempotencyKey = readIdempotencyKey(req);
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 60) : '';
  const qrRef = typeof req.body.qrRef === 'string' && req.body.qrRef.trim() ? req.body.qrRef.trim().slice(0, 64) : undefined;
  const { amountPaise, pin } = req.body;
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid amount');
  if (amountPaise > PER_PAYMENT_LIMIT) throw new HttpError(400, 'Per-payment limit of Rs 1,00,000 exceeded');

  const result = await initiatePay({
    payerId: req.user.id,
    accountId,
    to,
    amountPaise,
    note,
    qrRef,
    pin,
    idempotencyKey,
  });
  if (result.httpStatus) {
    return res.status(result.httpStatus).json({
      error: result.reason,
      responseCode: result.responseCode,
      txnId: result.txnId,
    });
  }
  return res.json(formatPaymentReply(result));
});

// Authoritative server-side status lookup (safe to call after closing the app or losing network)
pay.get('/payments/:txnId', allow('upi'), async (req, res) => {
  const ref = str(req.params.txnId, 'txnId');
  const scope = { $or: [{ payer: req.user.id }, { payee: req.user.id }] };
  const byTxn = await Payment.findOne({ ...scope, txnId: ref });
  const payment = byTxn || (mongoose.isValidObjectId(ref) ? await Payment.findOne({ ...scope, _id: ref }) : null);
  if (!payment) throw new HttpError(404, 'Transaction not found');
  const canonicalTxn = payment.txnId || `PS-${payment.id.toUpperCase()}`;
  const [events, disputes, refunds] = await Promise.all([
    payment.txnId
      ? PaymentEvent.find({ txnId: payment.txnId }).sort({ createdAt: 1 }).select('fromState toState actorType reason createdAt')
      : [],
    Dispute.find({ txnId: canonicalTxn, $or: [{ raisedBy: req.user.id }, { counterparty: req.user.id }] }).sort({ createdAt: -1 }),
    Refund.find({ txnId: canonicalTxn }).sort({ createdAt: -1 }),
  ]);
  const sent = String(payment.payer) === req.user.id;
  res.json({
    ...formatPaymentReply(payment),
    sent,
    self: Boolean(payment.self),
    name: sent ? payment.payeeName : payment.payerName,
    upiId: sent ? payment.payeeUpi : payment.payerUpi,
    note: payment.note,
    isMerchantPayment: Boolean(payment.isMerchantPayment),
    mcc: payment.mcc || null,
    qrRef: payment.qrRef || null,
    refundedPaise: payment.refundedPaise || 0,
    reversalDueAt: payment.reversalDueAt || null,
    compensationPaidPaise: payment.compensationPaidPaise || 0,
    escalated: Boolean(payment.escalated),
    creditAttempts: payment.creditAttempts || 0,
    reversalAttempts: payment.reversalAttempts || 0,
    disputes: disputes.map((d) => ({
      ticketId: d.ticketId,
      type: d.type,
      reason: d.reason,
      amountPaise: d.amountPaise,
      status: d.status,
      recipientConsent: d.recipientConsent,
      returnTxnId: d.returnTxnId || null,
      createdAt: d.createdAt,
    })),
    refunds: refunds.map((r) => ({
      refundId: r.refundId,
      amountPaise: r.amountPaise,
      reason: r.reason,
      status: r.status,
      at: r.createdAt,
    })),
    events: events.map((ev) => ({
      fromState: ev.fromState,
      toState: ev.toState,
      actorType: ev.actorType,
      reason: ev.reason || null,
      at: ev.createdAt,
    })),
  });
});

// Safe single-transaction verification trigger (used when reopening or tapping "Check status")
pay.post('/payments/:txnId/verify', allow('upi'), async (req, res) => {
  await attempt(`verify-txn:${req.user.id}`, 30);
  const ref = str(req.params.txnId, 'txnId');
  const scope = { $or: [{ payer: req.user.id }, { payee: req.user.id }] };
  const payment = (await Payment.findOne({ ...scope, txnId: ref }))
    || (mongoose.isValidObjectId(ref) ? await Payment.findOne({ ...scope, _id: ref }) : null);
  if (!payment) throw new HttpError(404, 'Transaction not found');
  if ([PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING, PAYMENT_STATES.REVERSAL_PENDING].includes(payment.state)) {
    await reconcileOnePayment(payment._id);
  }
  const latest = await Payment.findById(payment._id);
  res.json({
    ...formatPaymentReply(latest),
    reversalDueAt: latest.reversalDueAt || null,
    compensationPaidPaise: latest.compensationPaidPaise || 0,
    escalated: Boolean(latest.escalated),
  });
});

pay.get('/billers', allow('upi'), (_req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.json(BILLERS);
});

function billInput(body) {
  const type = str(body.type, 'type');
  const provider = str(body.provider, 'provider');
  const reference = str(body.reference, 'reference').toUpperCase();
  if (!isBillRef(type, reference)) throw new HttpError(400, 'Check the number you entered');
  if (!BILLERS[type].providers.includes(provider)) throw new HttpError(400, 'Choose a provider');
  return { type, provider, reference };
}

const istMonthStart = (now = new Date()) => {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000);
};

const paidThisMonth = (payer, provider, reference) => Payment.exists({
  payer,
  payeeName: provider,
  note: reference,
  status: 'success',
  createdAt: { $gte: istMonthStart() },
});

pay.get('/bills/reminders', allow('upi'), async (req, res) => {
  const start = istMonthStart();
  const pastBills = await Payment.find({
    payer: req.user.id,
    payee: { $exists: false },
    status: 'success',
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .select('payeeName note amountPaise createdAt')
    .lean();
  const paidThisMonthKeys = new Set(
    pastBills
      .filter((b) => b.createdAt >= start && b.payeeName && b.note)
      .map((b) => `${b.payeeName}|${b.note}`),
  );
  res.json(computeBillReminders(pastBills, paidThisMonthKeys));
});

pay.post('/bill-fetch', allow('upi'), async (req, res) => {
  const { type, provider, reference } = billInput(req.body);
  if (BILLERS[type].mode !== 'bill') throw new HttpError(400, 'No bill to fetch for this service');
  const { name } = await bankService.getCustomer(req.user.id);
  res.json({ ...demoBill(provider, reference), name, paid: Boolean(await paidThisMonth(req.user.id, provider, reference)) });
});

pay.post('/bill', allow('upi'), async (req, res) => {
  const { type, provider, reference } = billInput(req.body);
  const accountId = str(req.body.accountId, 'accountId');
  const idempotencyKey = readIdempotencyKey(req);
  const { amountPaise, pin } = req.body;
  if (!isValidPaise(amountPaise) || amountPaise > PER_PAYMENT_LIMIT) throw new HttpError(400, 'Invalid amount');
  const { mode, plans } = BILLERS[type];
  if (mode === 'plan' && !plans.some((p) => p.amountPaise === amountPaise)) throw new HttpError(400, 'Choose a plan');
  if (mode === 'bill' && demoBill(provider, reference).amountPaise !== amountPaise) throw new HttpError(400, 'Amount does not match the bill');
  const mine = await checkPin(req.user.id, accountId, pin);

  const key = { payer: req.user.id, requestId: idempotencyKey };
  const earlier = await Payment.findOne(key);
  if (earlier) return send(res, earlier);
  if (mode === 'bill' && (await paidThisMonth(req.user.id, provider, reference))) throw new HttpError(409, 'This bill is already paid');

  const { name: payerName } = await bankService.getCustomer(req.user.id);
  const record = {
    ...key,
    idempotencyKey,
    payerAccount: accountId,
    payerName,
    payerUpi: mine.upiId,
    payeeName: provider,
    payeeUpi: '',
    amountPaise,
    note: reference,
  };
  await settle(res, record, (session, txnId) =>
    bankService.debit({
      fromId: accountId,
      customerId: req.user.id,
      amountPaise,
      note: `Bill: ${provider} ${reference}`,
      txnId,
      journalPurpose: 'BILL_PAYMENT',
      counterSystemCode: 'BILLER_POOL',
    }, session));
});

import { parsePagination, setPaginationHeaders } from '../utils/pagination.js';

export async function loadHistory(userId, { limit = 100, skip = 0 } = {}) {
  const rows = await Payment.find({
    $or: [{ payer: userId }, { payee: userId, status: { $in: ['success', 'reversed'] } }],
  }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean();
  return rows.map((p) => {
    const sent = String(p.payer) === userId;
    const id = String(p._id);
    return {
      id,
      txnId: p.txnId || `PS-${id.toUpperCase()}`,
      switchRefId: p.switchRefId || null,
      remitterBankCode: p.remitterBankCode || null,
      beneficiaryBankCode: p.beneficiaryBankCode || null,
      rrn: p.rrn || null,
      responseCode: p.responseCode || null,
      state: p.state || (p.status === 'success' ? PAYMENT_STATES.SUCCESS : PAYMENT_STATES.FAILED),
      sent,
      self: Boolean(p.self),
      status: p.status,
      reason: p.reason,
      amountPaise: p.amountPaise,
      refundedPaise: p.refundedPaise || 0,
      isMerchantPayment: Boolean(p.isMerchantPayment),
      riskFlags: p.riskFlags || [],
      escalated: Boolean(p.escalated),
      note: p.note,
      at: p.createdAt,
      name: sent ? p.payeeName : p.payerName,
      upiId: sent ? p.payeeUpi : p.payerUpi,
    };
  });
}

pay.get('/history', allow('upi'), async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
  const filter = {
    $or: [{ payer: req.user.id }, { payee: req.user.id, status: { $in: ['success', 'reversed'] } }],
  };
  const [total, rows] = await Promise.all([
    Payment.countDocuments(filter),
    loadHistory(req.user.id, { limit, skip }),
  ]);
  setPaginationHeaders(res, { page, limit, total, count: rows.length });
  res.json(rows);
});
