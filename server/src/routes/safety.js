import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { Account, BlockedPayee, Customer, Dispute, Notification, Payment, Refund, UnfreezeRequest, UpiProfile } from '../models/index.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import { attempt } from '../middleware/rateLimit.js';
import { isValidPaise } from '../utils/lib.js';
import { isValidIdempotencyKey, newTxnId } from '../utils/paymentStates.js';
import { now as clockNow } from '../utils/clock.js';
import { checkPin } from './pay.js';
import * as bankService from '../services/bankService.js';
import { initiateReturnOrRefund } from '../services/psp/payerPsp.js';
import { invalidateUserContainer, verifyRefundAgainstLogs } from '../services/containers.js';
import { issueOtp, otpDeliveryReady, verifyOtp } from '../services/otp.js';

export const safety = Router();

const formatRupees = (paise) => `Rs ${(paise / 100).toFixed(2)}`;
const makeTicketId = () => `DSP-${randomBytes(4).toString('hex').toUpperCase()}`;
const makeRefundId = () => `RFD-${randomBytes(5).toString('hex').toUpperCase()}`;

// ---------- Blocked Payees ----------
safety.get('/blocked', allow('upi'), async (req, res) => {
  const rows = await BlockedPayee.find({ owner: req.user.id }).sort({ createdAt: -1 }).limit(100);
  const ids = rows.map((r) => r.blockedCustomer);
  const customers = ids.length ? await Customer.find({ _id: { $in: ids } }).select('name') : [];
  const nameById = new Map(customers.map((c) => [c.id, c.name]));
  res.json(rows.map((r) => ({
    id: r.id,
    upiId: r.upiId,
    name: nameById.get(String(r.blockedCustomer)) || r.upiId,
    reason: r.reason || '',
    at: r.createdAt,
  })));
});

safety.post('/block', allow('upi'), async (req, res) => {
  await attempt(`block:${req.user.id}`, 40);
  const upiId = str(req.body.upiId, 'upiId').toLowerCase();
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 160) : '';
  const profile = await UpiProfile.findOne({ upiId });
  if (!profile) throw new HttpError(404, 'No PaySphere user found');
  if (String(profile.customer) === req.user.id) throw new HttpError(400, 'You cannot block yourself');
  const row = await BlockedPayee.findOneAndUpdate(
    { owner: req.user.id, blockedCustomer: profile.customer },
    { $set: { upiId: profile.upiId, reason } },
    { upsert: true, returnDocument: 'after' },
  );
  res.status(201).json({ id: row.id, upiId: row.upiId, reason: row.reason });
});

safety.delete('/block/:upiId', allow('upi'), async (req, res) => {
  const upiId = str(req.params.upiId, 'upiId').toLowerCase();
  const removed = await BlockedPayee.findOneAndDelete({ owner: req.user.id, upiId });
  if (!removed) throw new HttpError(404, 'Payee is not blocked');
  res.json({ ok: true, upiId });
});

// ---------- Self-freeze own account (routed through bankService rail adapter) ----------
const makeUnfreezeId = () => `UFZ-${randomBytes(4).toString('hex').toUpperCase()}`;
const maskEmail = (email) => {
  const [local = '', domain = ''] = String(email || '').split('@');
  if (!local || !domain) return '';
  return `${local.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(5, local.length - 1)))}@${domain}`;
};

safety.post('/accounts/:accountId/freeze', allow('upi'), async (req, res) => {
  const accountId = str(req.params.accountId, 'accountId');
  await checkPin(req.user.id, accountId, req.body.pin);
  const frozen = await bankService.freezeAccount(req.user.id, accountId);
  await invalidateUserContainer(req.user.id);
  await Notification.create({
    user: req.user.id,
    actor: req.user.id,
    type: 'security',
    title: 'Account frozen',
    body: `Your account ending ${frozen.last4} was frozen by you. Request an unfreeze from Profile or contact bank staff.`,
  });
  res.json({ status: frozen.status, last4: frozen.last4 });
});

// ---------- Self-service unfreeze requests (OTP verified, manager approved) ----------
safety.get('/unfreeze-requests', allow('upi'), async (req, res) => {
  const rows = await UnfreezeRequest.find({ customer: req.user.id })
    .sort({ createdAt: -1 })
    .limit(50)
    .populate('account', 'bankCode accountNumber status')
    .lean();
  res.json(rows.map((r) => ({
    id: String(r._id),
    requestId: r.requestId,
    accountId: r.account ? String(r.account._id) : '',
    bankCode: r.account?.bankCode || '',
    last4: r.account?.accountNumber ? r.account.accountNumber.slice(-4) : '',
    accountStatus: r.account?.status || '',
    reason: r.reason,
    status: r.status,
    decisionNote: r.decisionNote || null,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt || null,
  })));
});

safety.post('/accounts/:accountId/unfreeze/otp', allow('upi'), async (req, res) => {
  await attempt(`unfreeze-otp:${req.user.id}`, 10);
  const accountId = str(req.params.accountId, 'accountId');
  if (!mongoose.isValidObjectId(accountId)) throw new HttpError(400, 'Invalid account id');
  const [account, customer] = await Promise.all([
    Account.findOne({ _id: accountId, customer: req.user.id }).select('status accountNumber').lean(),
    Customer.findById(req.user.id).select('email').lean(),
  ]);
  if (!account) throw new HttpError(404, 'Account not found');
  if (account.status !== 'frozen') throw new HttpError(409, 'Only frozen accounts can request an unfreeze');
  const pending = await UnfreezeRequest.exists({ account: account._id, status: 'pending' });
  if (pending) throw new HttpError(409, 'An unfreeze request is already pending for this account');
  if (!customer?.email) throw new HttpError(400, 'Add an email address in your bank profile first');
  if (!otpDeliveryReady()) throw new HttpError(503, 'Email OTP delivery is not configured');

  await issueOtp(customer.email, { purpose: 'unfreeze' });
  res.json({ ok: true, emailHint: maskEmail(customer.email) });
});

safety.post('/accounts/:accountId/unfreeze-request', allow('upi'), async (req, res) => {
  await attempt(`unfreeze-submit:${req.user.id}`, 20);
  const accountId = str(req.params.accountId, 'accountId');
  if (!mongoose.isValidObjectId(accountId)) throw new HttpError(400, 'Invalid account id');
  const otp = str(req.body.otp, 'otp');
  const reason = str(req.body.reason, 'reason').slice(0, 300);
  if (!/^\d{6}$/.test(otp)) throw new HttpError(400, 'Enter the 6-digit OTP');
  if (reason.length < 5) throw new HttpError(400, 'Provide a clear reason (at least 5 characters)');

  const [account, customer] = await Promise.all([
    Account.findOne({ _id: accountId, customer: req.user.id }).select('status bankCode accountNumber').lean(),
    Customer.findById(req.user.id).select('email').lean(),
  ]);
  if (!account) throw new HttpError(404, 'Account not found');
  if (account.status !== 'frozen') throw new HttpError(409, 'Only frozen accounts can request an unfreeze');
  if (!customer?.email) throw new HttpError(400, 'Add an email address in your bank profile first');

  const pending = await UnfreezeRequest.exists({ account: account._id, status: 'pending' });
  if (pending) throw new HttpError(409, 'An unfreeze request is already pending for this account');

  const valid = await verifyOtp(customer.email, otp, { purpose: 'unfreeze' });
  if (!valid) throw new HttpError(401, 'Invalid or expired OTP');

  const requestId = makeUnfreezeId();
  let created;
  try {
    created = await UnfreezeRequest.create({
      requestId,
      customer: req.user.id,
      account: account._id,
      reason,
      otpVerifiedAt: clockNow(),
      status: 'pending',
    });
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'An unfreeze request is already pending for this account');
    throw err;
  }

  await Notification.create({
    user: req.user.id,
    actor: req.user.id,
    type: 'security',
    title: 'Unfreeze request submitted',
    body: `Request ${requestId} for account ending ${account.accountNumber.slice(-4)} was sent to bank staff for review.`,
  });

  res.status(201).json({
    id: created.id,
    requestId: created.requestId,
    accountId: String(account._id),
    last4: account.accountNumber.slice(-4),
    reason: created.reason,
    status: created.status,
    createdAt: created.createdAt,
  });
});

// ---------- Disputes, Wrong-Recipient Consent Return, Fraud Reports & Complaints ----------
async function findPaymentByRef(ref) {
  const byTxn = await Payment.findOne({ txnId: ref });
  if (byTxn) return byTxn;
  return mongoose.isValidObjectId(ref) ? Payment.findById(ref) : null;
}

safety.get('/disputes', allow('upi'), async (req, res) => {
  const me = req.user.id;
  const rows = await Dispute.find({ $or: [{ raisedBy: me }, { counterparty: me }] })
    .sort({ createdAt: -1 })
    .limit(100);
  const userIds = [...new Set(rows.flatMap((d) => [String(d.raisedBy), d.counterparty ? String(d.counterparty) : null]).filter(Boolean))];
  const customers = userIds.length ? await Customer.find({ _id: { $in: userIds } }).select('name') : [];
  const nameById = new Map(customers.map((c) => [c.id, c.name]));
  res.json(rows.map((d) => ({
    ticketId: d.ticketId,
    txnId: d.txnId,
    type: d.type,
    reason: d.reason,
    amountPaise: d.amountPaise,
    status: d.status,
    recipientConsent: d.recipientConsent,
    returnTxnId: d.returnTxnId || null,
    resolutionNote: d.resolutionNote || null,
    raisedByMe: String(d.raisedBy) === me,
    raisedByName: nameById.get(String(d.raisedBy)) || 'Customer',
    counterpartyName: d.counterparty ? (nameById.get(String(d.counterparty)) || 'Recipient') : null,
    createdAt: d.createdAt,
    resolvedAt: d.resolvedAt || null,
  })));
});

safety.post('/disputes', allow('upi'), async (req, res) => {
  await attempt(`dispute:${req.user.id}`, 20);
  const txnRef = str(req.body.txnId, 'txnId');
  const type = str(req.body.type, 'type').toUpperCase();
  const reason = str(req.body.reason, 'reason').slice(0, 400);
  if (!['WRONG_RECIPIENT', 'FRAUD', 'COMPLAINT'].includes(type)) {
    throw new HttpError(400, 'Dispute type must be WRONG_RECIPIENT, FRAUD, or COMPLAINT');
  }
  const payment = await findPaymentByRef(txnRef);
  if (!payment || String(payment.payer) !== req.user.id) {
    throw new HttpError(404, 'Payment not found');
  }
  if (payment.self) throw new HttpError(400, 'Cannot raise a dispute on a self-transfer');
  if (type === 'WRONG_RECIPIENT') {
    if (payment.status !== 'success' || !payment.payee) {
      throw new HttpError(409, 'Wrong-recipient return requests apply only to completed person/merchant payments');
    }
    const remaining = payment.amountPaise - (payment.refundedPaise || 0);
    if (remaining <= 0) throw new HttpError(409, 'This payment has already been fully returned or refunded');
  }

  const canonicalTxnId = payment.txnId || `PS-${payment.id.toUpperCase()}`;
  const duplicate = await Dispute.exists({
    txnId: canonicalTxnId,
    raisedBy: req.user.id,
    type,
    status: { $in: ['OPEN', 'AWAITING_CONSENT', 'UNDER_REVIEW'] },
  });
  if (duplicate) throw new HttpError(409, 'An active ticket of this type already exists for this transaction');

  const status = type === 'WRONG_RECIPIENT'
    ? 'AWAITING_CONSENT'
    : type === 'FRAUD'
      ? 'UNDER_REVIEW'
      : 'OPEN';
  const ticketId = makeTicketId();
  const amountPaise = type === 'WRONG_RECIPIENT'
    ? Math.max(1, payment.amountPaise - (payment.refundedPaise || 0))
    : payment.amountPaise;

  const doc = await Dispute.create({
    ticketId,
    payment: payment._id,
    txnId: canonicalTxnId,
    raisedBy: req.user.id,
    counterparty: payment.payee || undefined,
    type,
    reason,
    amountPaise,
    status,
    recipientConsent: type === 'WRONG_RECIPIENT' ? 'PENDING' : 'DECLINED',
  });

  if (type === 'FRAUD') {
    await Payment.updateOne(
      { _id: payment._id },
      { $addToSet: { riskFlags: 'FRAUD_REPORTED' }, $set: { escalated: true } },
    );
  }
  if (type === 'WRONG_RECIPIENT' && payment.payee) {
    await Notification.create({
      user: payment.payee,
      actor: req.user.id,
      type: 'dispute',
      title: 'Wrong-recipient return request',
      body: `${payment.payerName} asked to return ${formatRupees(amountPaise)} (${canonicalTxnId}). Money moves only with your consent.`,
      payment: payment._id,
    });
  }

  res.status(201).json({
    ticketId: doc.ticketId,
    txnId: doc.txnId,
    type: doc.type,
    status: doc.status,
    amountPaise: doc.amountPaise,
    recipientConsent: doc.recipientConsent,
  });
});

// Wrong-recipient return: money moves ONLY with recipient PIN consent inside a DB transaction
safety.post('/disputes/:ticketId/consent', allow('upi'), async (req, res) => {
  const ticketId = str(req.params.ticketId, 'ticketId');
  const action = str(req.body.action, 'action').toLowerCase();
  if (!['approve', 'decline'].includes(action)) throw new HttpError(400, 'Choose approve or decline');

  const doc = await Dispute.findOne({ ticketId, counterparty: req.user.id, type: 'WRONG_RECIPIENT' });
  if (!doc) throw new HttpError(404, 'Return request not found');
  if (doc.status !== 'AWAITING_CONSENT') throw new HttpError(409, 'This return request has already been answered');

  if (action === 'decline') {
    const updated = await Dispute.findOneAndUpdate(
      { _id: doc._id, status: 'AWAITING_CONSENT' },
      { $set: { recipientConsent: 'DECLINED', status: 'REJECTED', resolvedAt: clockNow(), resolutionNote: 'Recipient declined return' } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new HttpError(409, 'Already answered');
    await Notification.create({
      user: doc.raisedBy,
      actor: req.user.id,
      type: 'dispute',
      title: 'Return request declined',
      body: `The recipient declined ticket ${doc.ticketId}. No money was moved.`,
      payment: doc.payment,
    });
    return res.json({ ticketId: updated.ticketId, status: updated.status, recipientConsent: updated.recipientConsent });
  }

  const accountId = str(req.body.accountId, 'accountId');
  const payment = await Payment.findById(doc.payment);
  if (!payment?.payerAccount) throw new HttpError(409, 'Original payer account unavailable');
  const returnTxnId = newTxnId();

  // Atomically claim the dispute + reserve remaining refundable headroom before routing across banks
  const claimed = await Dispute.findOneAndUpdate(
    { _id: doc._id, status: 'AWAITING_CONSENT' },
    { $set: { status: 'UNDER_REVIEW' } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw new HttpError(409, 'Already answered');

  const reserved = await Payment.findOneAndUpdate(
    {
      _id: payment._id,
      status: 'success',
      $expr: { $lte: [{ $add: [{ $ifNull: ['$refundedPaise', 0] }, doc.amountPaise] }, '$amountPaise'] },
    },
    { $inc: { refundedPaise: doc.amountPaise } },
    { returnDocument: 'after' },
  );
  if (!reserved) {
    await Dispute.updateOne({ _id: doc._id, status: 'UNDER_REVIEW' }, { $set: { status: 'AWAITING_CONSENT' } });
    throw new HttpError(409, 'Return exceeds remaining payment balance');
  }

  let switchResult;
  try {
    switchResult = await initiateReturnOrRefund({
      kind: 'DISPUTE_RETURN',
      txnId: returnTxnId,
      fromCustomerId: req.user.id,
      fromAccountId: accountId,
      toAccountId: payment.payerAccount,
      amountPaise: doc.amountPaise,
      pin: req.body.pin,
      fromNote: `Return for ${doc.txnId} (${doc.ticketId})`,
      toNote: `Wrong-recipient return (${doc.ticketId})`,
      idempotencyKey: `return:${doc.ticketId}`,
    });
  } catch (err) {
    await Promise.all([
      Payment.updateOne({ _id: payment._id }, { $inc: { refundedPaise: -doc.amountPaise } }),
      Dispute.updateOne({ _id: doc._id, status: 'UNDER_REVIEW' }, { $set: { status: 'AWAITING_CONSENT' } }),
    ]);
    throw err;
  }

  if (!switchResult.ok) {
    // Only roll back reservation when debit never happened or was automatically reversed
    if (switchResult.responseCode !== '91') {
      await Promise.all([
        Payment.updateOne({ _id: payment._id }, { $inc: { refundedPaise: -doc.amountPaise } }),
        Dispute.updateOne({ _id: doc._id, status: 'UNDER_REVIEW' }, { $set: { status: 'AWAITING_CONSENT' } }),
      ]);
    }
    throw new HttpError(switchResult.httpStatus || 409, switchResult.reason || 'Return failed');
  }

  const updatedDispute = await Dispute.findOneAndUpdate(
    { _id: doc._id, status: 'UNDER_REVIEW' },
    { $set: { recipientConsent: 'APPROVED', status: 'RETURNED', returnTxnId, resolvedAt: clockNow(), resolutionNote: 'Returned with recipient consent' } },
    { returnDocument: 'after' },
  );
  await Notification.create({
    user: doc.raisedBy,
    actor: req.user.id,
    type: 'dispute',
    title: 'Money returned',
    body: `${formatRupees(doc.amountPaise)} was returned with recipient consent (${returnTxnId}, ${switchResult.fromBankCode} → ${switchResult.toBankCode}).`,
    payment: payment._id,
  });

  res.json({
    ticketId: updatedDispute.ticketId,
    status: updatedDispute.status,
    recipientConsent: updatedDispute.recipientConsent,
    returnTxnId,
    fromBankCode: switchResult.fromBankCode,
    toBankCode: switchResult.toBankCode,
  });
});

// ---------- Merchant Refunds (full or partial, idempotent, capped at remaining amount) ----------
safety.get('/refunds', allow('upi'), async (req, res) => {
  const me = req.user.id;
  const rows = await Refund.find({ $or: [{ merchant: me }, { customer: me }] }).sort({ createdAt: -1 }).limit(100);
  res.json(rows.map((r) => ({
    refundId: r.refundId,
    txnId: r.txnId,
    amountPaise: r.amountPaise,
    reason: r.reason,
    status: r.status,
    issuedByMe: String(r.merchant) === me,
    at: r.createdAt,
  })));
});

safety.post('/payments/:txnId/refund', allow('upi'), async (req, res) => {
  await attempt(`refund:${req.user.id}`, 40);
  const txnRef = str(req.params.txnId, 'txnId');
  const rawKey = req.get('Idempotency-Key') || req.body.idempotencyKey || req.body.requestId;
  const idempotencyKey = str(rawKey, 'idempotencyKey');
  if (!isValidIdempotencyKey(idempotencyKey)) throw new HttpError(400, 'Invalid idempotency key');

  const amountPaise = req.body.amountPaise;
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid refund amount');
  const reason = typeof req.body.reason === 'string' && req.body.reason.trim()
    ? req.body.reason.trim().slice(0, 200)
    : 'Merchant refund';

  const merchantCustomer = await bankService.getCustomer(req.user.id);
  if (!merchantCustomer?.isMerchant) {
    throw new HttpError(403, 'Only merchants can issue refunds. For wrong transfers, raise a dispute.');
  }

  // Idempotent replay never refunds twice
  const earlier = await Refund.findOne({ merchant: req.user.id, idempotencyKey });
  if (earlier) {
    return res.json({
      refundId: earlier.refundId,
      txnId: earlier.txnId,
      amountPaise: earlier.amountPaise,
      reason: earlier.reason,
      status: earlier.status,
      replayed: true,
    });
  }

  const payment = await findPaymentByRef(txnRef);
  if (!payment || String(payment.payee) !== req.user.id || payment.self) {
    throw new HttpError(404, 'Merchant payment not found');
  }
  if (payment.status !== 'success') {
    throw new HttpError(409, 'Only completed payments can be refunded');
  }
  if (!payment.payerAccount) throw new HttpError(409, 'Customer account unavailable for refund');

  // Cross-check BOTH the durable User log (Payment + PaymentEvent + Refund history)
  // AND the Bank log (JournalEntry debit/credit/reversal legs) before moving money
  const logVerification = await verifyRefundAgainstLogs({
    payment,
    merchantId: req.user.id,
    amountPaise,
  });
  if (!logVerification.ok) {
    throw new HttpError(409, logVerification.reason || 'Refund log verification failed');
  }

  const profile = await UpiProfile.findOne({ customer: req.user.id }).select('links.account').lean();
  const merchantAccountId = str(req.body.accountId || String(payment.payeeAccount || profile?.links[0]?.account || ''), 'accountId');
  const refundId = makeRefundId();
  const canonicalTxnId = payment.txnId || `PS-${payment.id.toUpperCase()}`;

  // Atomically reserve remaining refundable headroom so parallel requests can never exceed original amount
  const reserved = await Payment.findOneAndUpdate(
    {
      _id: payment._id,
      status: 'success',
      $expr: { $lte: [{ $add: [{ $ifNull: ['$refundedPaise', 0] }, amountPaise] }, '$amountPaise'] },
    },
    { $inc: { refundedPaise: amountPaise } },
    { returnDocument: 'after' },
  );
  if (!reserved) throw new HttpError(409, 'Refund exceeds remaining refundable amount');
  const remainingAfter = reserved.amountPaise - (reserved.refundedPaise || 0);

  let switchResult;
  try {
    switchResult = await initiateReturnOrRefund({
      kind: 'REFUND',
      txnId: refundId,
      fromCustomerId: req.user.id,
      fromAccountId: merchantAccountId,
      toAccountId: payment.payerAccount,
      amountPaise,
      pin: req.body.pin,
      fromNote: `Refund ${refundId} for ${canonicalTxnId}`,
      toNote: `Refund from ${merchantCustomer.name} (${refundId})`,
      idempotencyKey,
    });
  } catch (err) {
    await Payment.updateOne({ _id: payment._id }, { $inc: { refundedPaise: -amountPaise } });
    throw err;
  }

  if (!switchResult.ok) {
    if (switchResult.responseCode !== '91') {
      await Payment.updateOne({ _id: payment._id }, { $inc: { refundedPaise: -amountPaise } });
    }
    throw new HttpError(switchResult.httpStatus || 409, switchResult.reason || 'Refund failed');
  }

  let created;
  try {
    [created] = await Refund.create([{
      refundId,
      payment: payment._id,
      txnId: canonicalTxnId,
      merchant: req.user.id,
      customer: payment.payer,
      amountPaise,
      reason,
      idempotencyKey,
      journalId: switchResult.debitJournalId,
      status: 'SUCCESS',
    }]);
    await Notification.create({
      user: payment.payer,
      actor: req.user.id,
      type: 'refund',
      title: 'Refund received',
      body: `Server confirmed: ${formatRupees(amountPaise)} refunded by ${merchantCustomer.name} (${refundId}, ${switchResult.fromBankCode} → ${switchResult.toBankCode}).`,
      payment: payment._id,
    });
  } catch (e) {
    if (e.code === 11000) {
      await Payment.updateOne({ _id: payment._id }, { $inc: { refundedPaise: -amountPaise } });
      const replay = await Refund.findOne({ merchant: req.user.id, idempotencyKey });
      if (replay) {
        return res.json({
          refundId: replay.refundId,
          txnId: replay.txnId,
          amountPaise: replay.amountPaise,
          reason: replay.reason,
          status: replay.status,
          replayed: true,
        });
      }
    }
    throw e;
  }

  await Promise.all([
    invalidateUserContainer(req.user.id),
    invalidateUserContainer(payment.payer),
  ]);

  res.status(201).json({
    refundId: created.refundId,
    txnId: created.txnId,
    amountPaise: created.amountPaise,
    remainingRefundablePaise: remainingAfter,
    fromBankCode: switchResult.fromBankCode,
    toBankCode: switchResult.toBankCode,
    reason: created.reason,
    status: created.status,
    logVerification: {
      source: logVerification.source,
      userLogOk: logVerification.checks.userLogOk,
      bankLogOk: logVerification.checks.bankLogOk,
      debitLegVerified: logVerification.checks.debitLegVerified,
      creditLegVerified: logVerification.checks.creditLegVerified,
      bankCodes: logVerification.bankCodes,
    },
  });
});
