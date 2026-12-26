// Demo NPCI Switch: validates signed PSP envelopes, resolves VPA -> bank codes,
// checks idempotency/limits/risk/QR, routes ReqDebit -> Remitter Bank & ReqCredit -> Beneficiary Bank,
// tracks SwitchTransaction + Payment states, and logs every signed hop in ServiceMessageLog.
//
// STRICT INVARIANT: This module NEVER imports Account, Ledger, JournalEntry, or bcrypt,
// and NEVER edits bank balances or verifies UPI PINs.
import mongoose from 'mongoose';
import {
  BlockedPayee,
  Customer,
  Notification,
  Payment,
  QrCode,
  ServiceMessageLog,
  SwitchTransaction,
  UpiProfile,
} from '../../models/index.js';
import { HttpError } from '../../middleware/auth.js';
import { isValidPaise } from '../../utils/lib.js';
import {
  DAILY_LIMIT,
  LIMIT_COUNTED_STATES,
  newTxnId,
  PAYMENT_STATES,
  PER_PAYMENT_LIMIT,
  statusFromState,
} from '../../utils/paymentStates.js';
import { generateRrn, RESPONSE_CODES, responseCodeForState } from '../../utils/bankProtocol.js';
import { now as clockNow, reversalDeadlineFor, calculateLateCompensationPaise } from '../../utils/clock.js';
import { istMidnight } from '../../utils/schedule.js';
import { recordPaymentEvent, transitionPayment } from '../ledger.js';
import { assessPaymentRisk } from '../risk.js';
import { awardReferralIfEligible } from '../referrals.js';
import { getBankNode, resolveAccountRoutingMeta } from '../banks/bankRegistry.js';
import {
  createSignedEnvelope,
  newSwitchRefId,
  redactEnvelopeMeta,
  SERVICE_IDS,
  verifyEnvelope,
} from './envelope.js';
import {
  MAX_CREDIT_ATTEMPTS,
  MAX_REVERSAL_ATTEMPTS,
  nextRecoveryAction,
} from './recovery.js';
import {
  canAttemptBank,
  recordBankFailure,
  recordBankSuccess,
} from './circuitBreaker.js';

function buildHopDoc(envelope, { responseCode, status, verified = true, latencyMs = 0, summary = '' } = {}, createdAt = undefined) {
  return {
    msgId: envelope.msgId,
    msgType: envelope.msgType,
    source: envelope.source,
    target: envelope.target,
    txnId: envelope.txnId,
    rrn: envelope.rrn || undefined,
    responseCode: responseCode || envelope.payload?.responseCode || undefined,
    status: status || undefined,
    verified,
    latencyMs,
    summary: summary.slice(0, 240) || `${envelope.msgType} ${envelope.source} -> ${envelope.target}`,
    meta: redactEnvelopeMeta(envelope.payload),
    ...(createdAt && { createdAt }),
  };
}

async function logHop(envelope, opts = {}) {
  try {
    await ServiceMessageLog.create(buildHopDoc(envelope, opts));
  } catch (err) {
    // Duplicate msgId is expected only on replay checks; never break payment state on log write error
    if (err.code !== 11000) console.error('ServiceMessageLog error:', err.message);
  }
}

// Buffers inter-service hop logs during a payment and persists them in ONE ordered insertMany round trip
async function flushHopBuffer(hops) {
  if (!hops.length) return;
  const baseMs = Date.now();
  const docs = hops.map((h, idx) => buildHopDoc(h.envelope, h.opts, new Date(baseMs + idx)));
  try {
    await ServiceMessageLog.insertMany(docs, { ordered: false });
  } catch (err) {
    // Ignore duplicate msgId errors on replay; log anything else without corrupting payment state
    if (err.code !== 11000 && !err.writeErrors?.every((we) => we.code === 11000)) {
      console.error('ServiceMessageLog batch error:', err.message);
    }
  }
}

function signRespPay(reqEnv, payload) {
  return createSignedEnvelope({
    msgType: 'RespPay',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: SERVICE_IDS.PAYER_PSP,
    txnId: payload.txnId || reqEnv.txnId,
    rrn: payload.rrn || reqEnv.rrn || '',
    idempotencyKey: reqEnv.idempotencyKey || '',
    payload,
  });
}

// Short-TTL cache strictly for VPA identity metadata (never caches account.status / balance / PIN)
const VPA_CACHE_TTL_MS = 15_000;
const VPA_CACHE_MAX = 2_000;
const vpaMetaCache = new Map();

export function invalidateVpaCache() {
  vpaMetaCache.clear();
}

// Resolves a UPI ID or 10-digit mobile number to bank routing metadata (never returns balance/PIN)
export async function resolveVpa(to, excludeCustomerId = null) {
  const key = String(to || '').toLowerCase();
  const useCache = process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT;
  const cached = useCache ? vpaMetaCache.get(key) : null;
  let profile;
  let customer;

  if (cached && cached.expiresAt > Date.now()) {
    profile = cached.profile;
    customer = cached.customer;
  } else {
    if (/^\d{10}$/.test(key)) {
      const c = await Customer.findOne({ mobile: key })
        .select('name mobile isMerchant merchantCategory merchantDescription merchantCode merchantVerified')
        .lean();
      if (c) {
        customer = { ...c, id: String(c._id) };
        const p = await UpiProfile.findOne({ customer: c._id }).select('customer upiId aliases phoneMapperEnabled links.account').lean();
        if (p) {
          if (p.phoneMapperEnabled === false) {
            throw new HttpError(404, 'Phone number payments are disabled by this user. Use their UPI ID.');
          }
          profile = { ...p, id: String(p._id) };
        }
      }
    } else {
      const p = await UpiProfile.findOne({ $or: [{ upiId: key }, { aliases: { $eq: key, $type: 'string' } }] })
        .select('customer upiId aliases phoneMapperEnabled links.account')
        .lean();
      if (p) {
        profile = { ...p, id: String(p._id) };
        const c = await Customer.findById(p.customer)
          .select('name mobile isMerchant merchantCategory merchantDescription merchantCode merchantVerified')
          .lean();
        if (c) customer = { ...c, id: String(c._id) };
      }
    }
    if (!profile?.links?.length || !customer) throw new HttpError(404, 'No PaySphere user found');
    if (useCache) {
      if (vpaMetaCache.size >= VPA_CACHE_MAX) vpaMetaCache.clear();
      const entry = { profile, customer, expiresAt: Date.now() + VPA_CACHE_TTL_MS };
      vpaMetaCache.set(profile.upiId.toLowerCase(), entry);
      for (const alias of profile.aliases || []) vpaMetaCache.set(alias.toLowerCase(), entry);
      if (customer.mobile && profile.phoneMapperEnabled !== false) vpaMetaCache.set(customer.mobile, entry);
    }
  }

  if (excludeCustomerId && String(profile.customer) === String(excludeCustomerId)) {
    throw new HttpError(400, 'You cannot pay yourself');
  }
  // Always read account status fresh so freeze/close takes effect instantaneously
  const account = await resolveAccountRoutingMeta(profile.links[0].account);
  return { profile, customer, account };
}

// Resolves a signed-in customer's own primary UPI routing metadata (for issuing signed QR codes)
export async function resolvePayeeByCustomerId(customerId) {
  const profile = await UpiProfile.findOne({ customer: customerId }).select('customer upiId links.account').lean();
  if (!profile?.links?.length) throw new HttpError(400, 'Link a bank account before generating a QR code');
  const customer = await Customer.findById(profile.customer)
    .select('name mobile isMerchant merchantCategory merchantDescription merchantCode merchantVerified')
    .lean();
  if (!customer) throw new HttpError(404, 'No PaySphere user found');
  const account = await resolveAccountRoutingMeta(profile.links[0].account);
  return {
    profile: { ...profile, id: String(profile._id) },
    customer: { ...customer, id: String(customer._id) },
    account,
  };
}

async function checkDailyLimit(payerId, amountPaise) {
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
  ]);
  if ((today?.total ?? 0) + amountPaise > DAILY_LIMIT) {
    throw new HttpError(409, 'Daily limit of Rs 1,00,000 exceeded');
  }
}

async function recordPreDebitFailure({ paymentRecord, switchRecord, reason, responseCode, httpStatus }) {
  try {
    await SwitchTransaction.create({
      ...switchRecord,
      state: PAYMENT_STATES.FAILED,
      responseCode,
      reason,
    });
    const [created] = await Payment.create([{
      ...paymentRecord,
      state: PAYMENT_STATES.FAILED,
      status: 'failed',
      responseCode,
      reason,
    }]);
    await recordPaymentEvent({
      payment: created._id, txnId: created.txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'customer', actorId: paymentRecord.payer,
    });
    await recordPaymentEvent({
      payment: created._id, txnId: created.txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.FAILED, actorType: 'system', reason,
    });
    return { payment: created, httpStatus };
  } catch (err) {
    if (err.code === 11000) {
      return { payment: await Payment.findOne({ payer: paymentRecord.payer, requestId: paymentRecord.requestId }), httpStatus: 200 };
    }
    throw err;
  }
}

function serializePayment(p, extra = {}) {
  return {
    id: p.id,
    txnId: p.txnId,
    switchRefId: p.switchRefId || null,
    remitterBankCode: p.remitterBankCode || null,
    beneficiaryBankCode: p.beneficiaryBankCode || null,
    rrn: p.rrn || null,
    utr: p.utr || null,
    bankRefId: p.bankRefId || null,
    responseCode: p.responseCode || responseCodeForState(p.state, p.reason),
    idempotencyKey: p.idempotencyKey || p.requestId,
    state: p.state,
    status: p.status || statusFromState(p.state),
    reason: p.reason,
    amountPaise: p.amountPaise,
    payeeName: p.payeeName,
    riskFlags: p.riskFlags || [],
    riskScore: p.riskScore || 0,
    escalated: Boolean(p.escalated),
    createdAt: p.createdAt,
    ...extra,
  };
}

export async function handleReqPay(reqEnv) {
  const startedAll = Date.now();
  const hopBuffer = [];
  const queueHop = (envelope, opts = {}) => { hopBuffer.push({ envelope, opts }); };

  const sigCheck = verifyEnvelope(reqEnv, {
    expectedSource: SERVICE_IDS.PAYER_PSP,
    expectedTarget: SERVICE_IDS.NPCI_SWITCH,
  });
  queueHop(reqEnv, {
    verified: sigCheck.ok,
    status: sigCheck.ok ? 'RECEIVED' : 'BAD_SIG',
    summary: sigCheck.ok ? 'ReqPay accepted by Demo NPCI Switch' : sigCheck.error,
  });
  if (!sigCheck.ok) {
    await flushHopBuffer(hopBuffer);
    throw new HttpError(401, sigCheck.error);
  }

  const { idempotencyKey, payload } = reqEnv;
  const { payerId, accountId, to, amountPaise, note = '', qrRef, pin } = payload;

  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid amount');
  if (amountPaise > PER_PAYMENT_LIMIT) throw new HttpError(400, 'Per-payment limit of Rs 1,00,000 exceeded');

  // Idempotency check BEFORE routing to banks
  const earlier = await Payment.findOne({ payer: payerId, requestId: idempotencyKey });
  if (earlier) {
    const resp = signRespPay(reqEnv, { ...serializePayment(earlier), replayed: true });
    queueHop(resp, { responseCode: earlier.responseCode, status: earlier.state, summary: 'Idempotent replay returned' });
    await flushHopBuffer(hopBuffer);
    return resp;
  }

  // Parallel directory lookups & safety checks (metadata only — no balance/PIN)
  const [{ profile: payeeProfile, customer: payeeCustomer, account: payeeAccount }, payerProfile, payerAccount, payerCustomer] = await Promise.all([
    resolveVpa(to, payerId),
    UpiProfile.findOne({ customer: payerId }).select('upiId links.account').lean(),
    resolveAccountRoutingMeta(accountId),
    Customer.findById(payerId).select('name').lean(),
  ]);

  if (!payerAccount || payerAccount.customerId !== String(payerId)) {
    throw new HttpError(404, 'Account is not linked');
  }
  if (!payerProfile?.links?.some((l) => String(l.account) === String(accountId))) {
    throw new HttpError(404, 'Account is not linked');
  }

  const [isBlocked, risk, dailyLimitResult] = await Promise.all([
    BlockedPayee.exists({ owner: payerId, blockedCustomer: payeeProfile.customer }),
    assessPaymentRisk(payerId, payeeProfile.customer, amountPaise),
    checkDailyLimit(payerId, amountPaise).then(() => null, (err) => err),
  ]);
  if (isBlocked) {
    throw new HttpError(403, 'You have blocked this payee. Unblock them in Profile to pay.');
  }

  const txnId = reqEnv.txnId || newTxnId();
  const rrn = reqEnv.rrn || generateRrn();
  const switchRefId = newSwitchRefId();
  const remitterBankCode = payerAccount.bankCode;
  const beneficiaryBankCode = payeeAccount?.bankCode || 'SAHY';
  const isMerchantPayment = Boolean(payeeCustomer.isMerchant);
  const reversalDueAt = reversalDeadlineFor(clockNow(), isMerchantPayment);

  const paymentBase = {
    payer: payerId,
    requestId: idempotencyKey,
    txnId,
    switchRefId,
    remitterBankCode,
    beneficiaryBankCode,
    rrn,
    idempotencyKey,
    payee: payeeProfile.customer,
    payerAccount: accountId,
    payeeAccount: payeeProfile.links[0].account,
    payerName: payerCustomer.name,
    payeeName: payeeCustomer.name,
    payerUpi: payerProfile.upiId,
    payeeUpi: payeeProfile.upiId,
    isMerchantPayment,
    mcc: payeeCustomer.merchantCode || undefined,
    ...(qrRef && { qrRef }),
    reversalDueAt,
    riskFlags: risk.flags,
    riskScore: risk.score,
    // Keep escalated strictly for reconciliation/fraud-report escalations so velocity-flagged payments still reconcile cleanly
    escalated: false,
    amountPaise,
    note,
  };
  const switchBase = {
    switchRefId,
    txnId,
    rrn,
    idempotencyKey,
    payerId,
    payeeId: payeeProfile.customer,
    payerUpi: payerProfile.upiId,
    payeeUpi: payeeProfile.upiId,
    remitterBankCode,
    beneficiaryBankCode,
    amountPaise,
    isMerchantPayment,
    reversalDueAt,
  };

  // Pre-debit receiver active check
  if (!payeeAccount || payeeAccount.status !== 'active') {
    const failed = await recordPreDebitFailure({
      paymentRecord: paymentBase,
      switchRecord: switchBase,
      reason: "Receiver's account is not active",
      responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE,
    });
    const resp = signRespPay(reqEnv, serializePayment(failed.payment));
    queueHop(resp, { responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, status: 'FAILED', latencyMs: Date.now() - startedAll });
    await flushHopBuffer(hopBuffer);
    return resp;
  }

  // Daily limit check (already computed in parallel with block & risk checks)
  if (dailyLimitResult) {
    const failed = await recordPreDebitFailure({
      paymentRecord: paymentBase,
      switchRecord: switchBase,
      reason: dailyLimitResult.message,
      responseCode: RESPONSE_CODES.DEBIT_FAILED,
    });
    const resp = signRespPay(reqEnv, serializePayment(failed.payment));
    queueHop(resp, { responseCode: RESPONSE_CODES.DEBIT_FAILED, status: 'FAILED', latencyMs: Date.now() - startedAll });
    await flushHopBuffer(hopBuffer);
    return resp;
  }

  // Validate & tentatively claim dynamic QR (released below if remitter bank rejects before debit!)
  let claimedDynamicQrId = null;
  if (qrRef) {
    const current = clockNow();
    const qrDoc = await QrCode.findOne({ tr: qrRef }).lean();
    let qrErr = null;
    if (!qrDoc) qrErr = 'Unknown QR code reference';
    else if (qrDoc.upiId.toLowerCase() !== payeeProfile.upiId.toLowerCase()) qrErr = 'QR code payee mismatch';
    else if (qrDoc.amountPaise != null && qrDoc.amountPaise !== amountPaise) qrErr = 'Payment amount does not match the locked QR amount';
    else if (qrDoc.status === 'REVOKED') qrErr = 'This QR code has been revoked';
    else if (qrDoc.status === 'USED') qrErr = 'This dynamic QR code has already been used';
    else if (qrDoc.status === 'EXPIRED' || (qrDoc.expiresAt && current > qrDoc.expiresAt)) qrErr = 'This QR code has expired';

    if (qrErr) {
      const failed = await recordPreDebitFailure({
        paymentRecord: paymentBase,
        switchRecord: switchBase,
        reason: qrErr,
        responseCode: RESPONSE_CODES.QR_INVALID,
      });
      const resp = signRespPay(reqEnv, serializePayment(failed.payment));
      await logHop(resp, { responseCode: RESPONSE_CODES.QR_INVALID, status: 'FAILED', latencyMs: Date.now() - startedAll });
      return resp;
    }

    if (qrDoc.mode === 'DYNAMIC') {
      const claimed = await QrCode.findOneAndUpdate(
        {
          _id: qrDoc._id,
          mode: 'DYNAMIC',
          status: 'ACTIVE',
          $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: current } }],
        },
        { $set: { status: 'USED', usedAt: current, usedByTxnId: txnId } },
        { returnDocument: 'after' },
      );
      if (!claimed) {
        const failed = await recordPreDebitFailure({
          paymentRecord: paymentBase,
          switchRecord: switchBase,
          reason: 'This dynamic QR code has already been used or expired',
          responseCode: RESPONSE_CODES.QR_INVALID,
        });
        const resp = signRespPay(reqEnv, serializePayment(failed.payment));
        await logHop(resp, { responseCode: RESPONSE_CODES.QR_INVALID, status: 'FAILED', latencyMs: Date.now() - startedAll });
        return resp;
      }
      claimedDynamicQrId = claimed._id;
    }
  }

  // Reserve SwitchTransaction + Payment in INITIATED state in parallel (unique indexes prevent concurrent duplicates)
  let payment;
  let switchTxn;
  try {
    [switchTxn, payment] = await Promise.all([
      SwitchTransaction.create({ ...switchBase, state: PAYMENT_STATES.INITIATED, responseCode: RESPONSE_CODES.PENDING }),
      Payment.create({
        ...paymentBase,
        state: PAYMENT_STATES.INITIATED,
        status: 'pending',
        responseCode: RESPONSE_CODES.PENDING,
      }),
    ]);
  } catch (err) {
    if (claimedDynamicQrId) {
      await QrCode.updateOne({ _id: claimedDynamicQrId, usedByTxnId: txnId }, { $set: { status: 'ACTIVE' }, $unset: { usedAt: 1, usedByTxnId: 1 } }).catch(() => {});
    }
    if (err.code === 11000) {
      await SwitchTransaction.deleteOne({ txnId, state: PAYMENT_STATES.INITIATED }).catch(() => {});
      const existing = await Payment.findOne({ payer: payerId, requestId: idempotencyKey });
      if (existing) {
        const resp = signRespPay(reqEnv, { ...serializePayment(existing), replayed: true });
        queueHop(resp, { responseCode: existing.responseCode, status: existing.state, summary: 'Concurrent duplicate collapsed' });
        await flushHopBuffer(hopBuffer);
        return resp;
      }
    }
    throw err;
  }

  // HOP 1: Switch -> Remitter Bank (signed ReqDebit; bank verifies PIN + balance + debits -> SWITCH_SETTLEMENT)
  const remitterNode = getBankNode(remitterBankCode);
  const reqDebit = createSignedEnvelope({
    msgType: 'ReqDebit',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: remitterBankCode,
    txnId,
    rrn,
    idempotencyKey,
    payload: { customerId: payerId, accountId, amountPaise, note: `UPI to ${payeeCustomer.name}`, pin },
  });
  queueHop(reqDebit, { status: 'SENT', summary: `Debit request routed to ${remitterBankCode}` });

  const tDebit = Date.now();
  const respDebit = await remitterNode.handleReqDebit(reqDebit);
  const debitSig = verifyEnvelope(respDebit, { expectedSource: remitterBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
  queueHop(respDebit, {
    verified: debitSig.ok,
    responseCode: respDebit.payload?.responseCode,
    status: respDebit.payload?.ok ? 'DEBITED' : 'FAILED',
    latencyMs: Date.now() - tDebit,
    summary: respDebit.payload?.ok ? `Remitter ${remitterBankCode} debited` : (respDebit.payload?.reason || 'Debit rejected'),
  });

  if (!debitSig.ok || !respDebit.payload?.ok) {
    const failReason = debitSig.ok ? (respDebit.payload?.reason || 'Debit failed') : 'Remitter bank signature verification failed';
    const failCode = debitSig.ok ? (respDebit.payload?.responseCode || RESPONSE_CODES.DEBIT_FAILED) : RESPONSE_CODES.DEBIT_FAILED;
    if (claimedDynamicQrId) {
      await QrCode.updateOne({ _id: claimedDynamicQrId, usedByTxnId: txnId }, { $set: { status: 'ACTIVE' }, $unset: { usedAt: 1, usedByTxnId: 1 } }).catch(() => {});
    }
    // Wrong PIN / PIN lock rejects before any payment is recorded so the user can retry with the same idempotency key
    if (debitSig.ok && failCode === RESPONSE_CODES.INVALID_PIN && respDebit.payload?.httpStatus) {
      const resp = signRespPay(reqEnv, {
        txnId,
        switchRefId,
        remitterBankCode,
        beneficiaryBankCode,
        rrn,
        idempotencyKey,
        state: PAYMENT_STATES.FAILED,
        status: 'failed',
        responseCode: failCode,
        reason: failReason,
        httpStatus: respDebit.payload.httpStatus,
      });
      queueHop(resp, { responseCode: failCode, status: 'FAILED', latencyMs: Date.now() - startedAll, summary: failReason });
      await Promise.all([
        SwitchTransaction.deleteOne({ _id: switchTxn._id, state: PAYMENT_STATES.INITIATED }),
        Payment.deleteOne({ _id: payment._id, state: PAYMENT_STATES.INITIATED }),
        flushHopBuffer(hopBuffer),
      ]);
      return resp;
    }
    const [, , failedPay] = await Promise.all([
      recordPaymentEvent({
        payment: payment._id,
        txnId,
        fromState: null,
        toState: PAYMENT_STATES.INITIATED,
        actorType: 'customer',
        actorId: payerId,
        meta: { switchRefId, route: `${remitterBankCode}->${beneficiaryBankCode}` },
      }),
      SwitchTransaction.updateOne({ _id: switchTxn._id }, { $set: { state: PAYMENT_STATES.FAILED, responseCode: failCode, reason: failReason } }),
      transitionPayment({
        paymentId: payment._id,
        txnId,
        fromState: PAYMENT_STATES.INITIATED,
        toState: PAYMENT_STATES.FAILED,
        set: { responseCode: failCode },
        actorType: 'system',
        reason: failReason,
      }),
    ]);
    const resp = signRespPay(reqEnv, {
      ...serializePayment(failedPay),
      ...(respDebit.payload?.httpStatus && { httpStatus: respDebit.payload.httpStatus }),
    });
    queueHop(resp, { responseCode: failCode, status: 'FAILED', latencyMs: Date.now() - startedAll });
    await flushHopBuffer(hopBuffer);
    return resp;
  }

  // Advance Switch & Payment to DEBITED in parallel (3 independent collections)
  const [, , debitedPay] = await Promise.all([
    recordPaymentEvent({
      payment: payment._id,
      txnId,
      fromState: null,
      toState: PAYMENT_STATES.INITIATED,
      actorType: 'customer',
      actorId: payerId,
      meta: { switchRefId, route: `${remitterBankCode}->${beneficiaryBankCode}` },
    }),
    SwitchTransaction.updateOne(
      { _id: switchTxn._id },
      {
        $set: {
          state: PAYMENT_STATES.DEBITED,
          responseCode: RESPONSE_CODES.PENDING,
          debitBankRefId: respDebit.payload.bankRefId,
          debitUtr: respDebit.payload.utr,
        },
      },
    ),
    transitionPayment({
      paymentId: payment._id,
      txnId,
      fromState: PAYMENT_STATES.INITIATED,
      toState: PAYMENT_STATES.DEBITED,
      set: {
        debitJournalId: respDebit.payload.journalId,
        bankRefId: respDebit.payload.bankRefId,
        utr: respDebit.payload.utr,
        responseCode: RESPONSE_CODES.PENDING,
      },
      actorType: 'system',
      meta: { bankCode: remitterBankCode, journalId: respDebit.payload.journalId },
    }),
  ]);

  // HOP 2: Switch -> Beneficiary Bank (guarded by per-bank circuit breaker so outages fail fast to CREDIT_PENDING)
  const beneficiaryNode = getBankNode(beneficiaryBankCode);
  const reqCredit = createSignedEnvelope({
    msgType: 'ReqCredit',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: beneficiaryBankCode,
    txnId,
    rrn,
    idempotencyKey,
    payload: { accountId: payeeProfile.links[0].account, amountPaise, note: `UPI from ${payerCustomer.name}` },
  });

  const tCredit = Date.now();
  let respCredit;
  let creditSig = { ok: false };
  if (!canAttemptBank(beneficiaryBankCode)) {
    queueHop(reqCredit, {
      verified: true,
      responseCode: RESPONSE_CODES.PENDING,
      status: 'CIRCUIT_OPEN',
      summary: `Circuit open for ${beneficiaryBankCode}; failing fast to CREDIT_PENDING`,
    });
    respCredit = {
      payload: {
        ok: false,
        pending: true,
        responseCode: RESPONSE_CODES.PENDING,
        reason: `${beneficiaryBankCode} circuit breaker open; awaiting reconciliation`,
      },
    };
  } else {
    queueHop(reqCredit, { status: 'SENT', summary: `Credit request routed to ${beneficiaryBankCode}` });
    try {
      respCredit = await beneficiaryNode.handleReqCredit(reqCredit);
      creditSig = verifyEnvelope(respCredit, { expectedSource: beneficiaryBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
      queueHop(respCredit, {
        verified: creditSig.ok,
        responseCode: respCredit.payload?.responseCode,
        status: respCredit.payload?.ok ? 'CREDITED' : 'PENDING',
        latencyMs: Date.now() - tCredit,
        summary: respCredit.payload?.ok ? `Beneficiary ${beneficiaryBankCode} credited` : (respCredit.payload?.reason || 'Credit pending'),
      });
      if (creditSig.ok && respCredit.payload?.ok) {
        recordBankSuccess(beneficiaryBankCode);
      } else if (respCredit.payload?.pending !== false && respCredit.payload?.responseCode !== RESPONSE_CODES.ACCOUNT_INACTIVE) {
        recordBankFailure(beneficiaryBankCode, respCredit.payload?.reason || 'Beneficiary credit pending');
      }
    } catch (err) {
      recordBankFailure(beneficiaryBankCode, err.message || 'Beneficiary bank timed out');
      respCredit = { payload: { ok: false, pending: true, responseCode: RESPONSE_CODES.PENDING, reason: err.message || 'Beneficiary bank timed out' } };
    }
  }

  if (creditSig.ok && respCredit.payload?.ok) {
    const [, completed] = await Promise.all([
      SwitchTransaction.updateOne(
        { _id: switchTxn._id },
        {
          $set: {
            state: PAYMENT_STATES.SUCCESS,
            responseCode: RESPONSE_CODES.SUCCESS,
            creditBankRefId: respCredit.payload.bankRefId,
            creditUtr: respCredit.payload.utr,
            creditAttempts: 1,
          },
        },
      ),
      (async () => {
        await transitionPayment({
          paymentId: debitedPay._id,
          txnId,
          fromState: PAYMENT_STATES.DEBITED,
          toState: PAYMENT_STATES.CREDITED,
          set: { creditJournalId: respCredit.payload.journalId, creditAttempts: 1 },
          actorType: 'system',
          meta: { bankCode: beneficiaryBankCode, journalId: respCredit.payload.journalId },
        });
        return transitionPayment({
          paymentId: debitedPay._id,
          txnId,
          fromState: PAYMENT_STATES.CREDITED,
          toState: PAYMENT_STATES.SUCCESS,
          set: { responseCode: RESPONSE_CODES.SUCCESS },
          actorType: 'system',
        });
      })(),
      Notification.create({
        user: payeeProfile.customer,
        actor: payerId,
        type: 'payment',
        title: isMerchantPayment ? 'Payment confirmed' : 'Money received',
        body: `Server confirmed: Rs ${(amountPaise / 100).toFixed(2)} received from ${payerCustomer.name} (${txnId}, RRN ${rrn}, ${remitterBankCode} → ${beneficiaryBankCode})`,
        payment: payment._id,
      }),
    ]);
    const resp = signRespPay(reqEnv, serializePayment(completed));
    queueHop(resp, { responseCode: RESPONSE_CODES.SUCCESS, status: 'SUCCESS', latencyMs: Date.now() - startedAll });
    await flushHopBuffer(hopBuffer);
    // Award referral bonus asynchronously after payment commits (zero payment latency impact)
    setImmediate(() => { awardReferralIfEligible(payerId, completed._id, amountPaise).catch(() => {}); });
    return resp;
  }

  // Money already left remitter bank -> CREDIT_PENDING (never FAILED!)
  const pendingReason = respCredit.payload?.reason || 'Beneficiary bank timed out; verification pending';
  const [, pendingPay] = await Promise.all([
    SwitchTransaction.updateOne(
      { _id: switchTxn._id },
      { $set: { state: PAYMENT_STATES.CREDIT_PENDING, responseCode: RESPONSE_CODES.PENDING, reason: pendingReason, creditAttempts: 1 } },
    ),
    transitionPayment({
      paymentId: debitedPay._id,
      txnId,
      fromState: PAYMENT_STATES.DEBITED,
      toState: PAYMENT_STATES.CREDIT_PENDING,
      set: { creditAttempts: 1, responseCode: RESPONSE_CODES.PENDING },
      actorType: 'system',
      reason: pendingReason,
    }),
  ]);
  const resp = signRespPay(reqEnv, serializePayment(pendingPay));
  queueHop(resp, { responseCode: RESPONSE_CODES.PENDING, status: 'CREDIT_PENDING', latencyMs: Date.now() - startedAll });
  await flushHopBuffer(hopBuffer);
  return resp;
}

const RECONCILE_LOCK_MS = 30_000;

async function queryBankChkTxn(bankNode, bankCode, txnId, rrn) {
  const reqChk = createSignedEnvelope({
    msgType: 'ReqChkTxn',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: bankCode,
    txnId,
    rrn: rrn || '',
    payload: {},
  });
  await logHop(reqChk, { status: 'SENT', summary: `Status check routed to ${bankCode}` });
  const t0 = Date.now();
  try {
    const respChk = await bankNode.handleReqChkTxn(reqChk);
    const sig = verifyEnvelope(respChk, { expectedSource: bankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
    await logHop(respChk, {
      verified: sig.ok,
      responseCode: respChk.payload?.responseCode,
      status: sig.ok ? respChk.payload?.status : 'BAD_SIG',
      latencyMs: Date.now() - t0,
      summary: sig.ok ? `${bankCode} reported ${respChk.payload?.status}` : sig.error,
    });
    if (!sig.ok) {
      recordBankFailure(bankCode, sig.error);
      return { ok: false, status: 'UNREACHABLE' };
    }
    const status = respChk.payload?.status || 'UNREACHABLE';
    if (status === 'UNREACHABLE') recordBankFailure(bankCode, `${bankCode} unreachable on ReqChkTxn`);
    else recordBankSuccess(bankCode);
    return { ok: true, status, journalId: respChk.payload?.journalId };
  } catch (err) {
    recordBankFailure(bankCode, err.message);
    return { ok: false, status: 'UNREACHABLE', reason: err.message };
  }
}

async function applyOverdueCompensationViaSwitch(paymentId, remitterNode, remitterBankCode, currentTime) {
  const fresh = await Payment.findById(paymentId);
  if (!fresh) return 0;
  const dueAt = fresh.reversalDueAt || reversalDeadlineFor(fresh.createdAt, fresh.isMerchantPayment);
  const { overdueDays, deltaPaise } = calculateLateCompensationPaise(dueAt, currentTime, fresh.compensationPaidPaise || 0);
  if (deltaPaise <= 0) return 0;

  const compTxnId = `COMP-${fresh.txnId}-D${overdueDays}`;
  const reqComp = createSignedEnvelope({
    msgType: 'ReqCompensate',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: remitterBankCode,
    txnId: fresh.txnId,
    rrn: fresh.rrn || '',
    idempotencyKey: compTxnId,
    payload: {
      compTxnId,
      accountId: String(fresh.payerAccount),
      amountPaise: deltaPaise,
      overdueDays,
      note: `Late reversal compensation (${overdueDays}d overdue)`,
    },
  });
  await logHop(reqComp, { status: 'SENT', summary: `Compensation routed to ${remitterBankCode} (${overdueDays}d overdue)` });
  const t0 = Date.now();
  try {
    const respComp = await remitterNode.handleReqCompensate(reqComp);
    const sig = verifyEnvelope(respComp, { expectedSource: remitterBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
    await logHop(respComp, {
      verified: sig.ok,
      responseCode: respComp.payload?.responseCode,
      status: respComp.payload?.ok ? 'COMPENSATED' : 'PENDING',
      latencyMs: Date.now() - t0,
      summary: respComp.payload?.ok ? `Compensation credited by ${remitterBankCode}` : (respComp.payload?.reason || 'Compensation pending'),
    });
    if (!sig.ok || !respComp.payload?.ok) return 0;
    if (respComp.payload.duplicate) {
      await Payment.updateOne({ _id: fresh._id }, { $set: { reversalDueAt: dueAt } });
      return 0;
    }
    await Payment.updateOne(
      { _id: fresh._id },
      { $inc: { compensationPaidPaise: deltaPaise }, $set: { reversalDueAt: dueAt } },
    );
    await SwitchTransaction.updateOne(
      { txnId: fresh.txnId },
      { $inc: { compensationPaidPaise: deltaPaise }, $set: { reversalDueAt: dueAt } },
    );
    await recordPaymentEvent({
      payment: fresh._id,
      txnId: fresh.txnId,
      fromState: fresh.state,
      toState: fresh.state,
      actorType: 'reconciler',
      reason: `Late compensation credited: ${deltaPaise} paise (${overdueDays} day overdue)`,
      meta: { deltaPaise, overdueDays, compTxnId, bankCode: remitterBankCode },
    });
    await Notification.create({
      user: fresh.payer,
      actor: fresh.payer,
      type: 'payment',
      title: 'Delay compensation credited',
      body: 'PaySphere credited delay compensation for your pending transaction',
      payment: fresh._id,
    });
    return deltaPaise;
  } catch {
    return 0;
  }
}

async function recordSwitchCreditFailure(paymentId, dueAt, reason, forceReverse = false) {
  const fresh = await Payment.findById(paymentId);
  if (!fresh || ![PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING].includes(fresh.state)) return;
  const nextAttempts = (fresh.creditAttempts || 0) + 1;
  let finalState = PAYMENT_STATES.CREDIT_PENDING;

  if (fresh.state === PAYMENT_STATES.DEBITED) {
    await transitionPayment({
      paymentId: fresh._id,
      txnId: fresh.txnId,
      fromState: PAYMENT_STATES.DEBITED,
      toState: PAYMENT_STATES.CREDIT_PENDING,
      set: { creditAttempts: nextAttempts, reversalDueAt: dueAt },
      actorType: 'reconciler',
      reason,
    });
  }
  if (forceReverse || nextAttempts >= MAX_CREDIT_ATTEMPTS) {
    finalState = PAYMENT_STATES.REVERSAL_PENDING;
    await transitionPayment({
      paymentId: fresh._id,
      txnId: fresh.txnId,
      fromState: PAYMENT_STATES.CREDIT_PENDING,
      toState: PAYMENT_STATES.REVERSAL_PENDING,
      set: { creditAttempts: nextAttempts, reversalDueAt: dueAt },
      actorType: 'reconciler',
      reason: `${reason}; initiating reversal`,
    });
  } else if (fresh.state === PAYMENT_STATES.CREDIT_PENDING) {
    await Payment.updateOne({ _id: fresh._id }, { $set: { creditAttempts: nextAttempts, reversalDueAt: dueAt } });
    await recordPaymentEvent({
      payment: fresh._id,
      txnId: fresh.txnId,
      fromState: PAYMENT_STATES.CREDIT_PENDING,
      toState: PAYMENT_STATES.CREDIT_PENDING,
      actorType: 'reconciler',
      reason: `${reason} (attempt ${nextAttempts}/${MAX_CREDIT_ATTEMPTS})`,
    });
  }
  await SwitchTransaction.updateOne(
    { txnId: fresh.txnId },
    { $set: { state: finalState, creditAttempts: nextAttempts, reversalDueAt: dueAt, reason } },
  );
}

async function recordSwitchReversalFailure(paymentId, dueAt, reason, forceEscalate = false) {
  const fresh = await Payment.findById(paymentId);
  if (!fresh || fresh.state !== PAYMENT_STATES.REVERSAL_PENDING) return false;
  const nextAttempts = (fresh.reversalAttempts || 0) + 1;
  const escalated = forceEscalate || nextAttempts >= MAX_REVERSAL_ATTEMPTS;
  await Payment.updateOne(
    { _id: fresh._id },
    { $set: { reversalAttempts: nextAttempts, escalated: escalated || fresh.escalated, reversalDueAt: dueAt } },
  );
  await SwitchTransaction.updateOne(
    { txnId: fresh.txnId },
    { $set: { reversalAttempts: nextAttempts, escalated: escalated || fresh.escalated, reversalDueAt: dueAt, reason } },
  );
  await recordPaymentEvent({
    payment: fresh._id,
    txnId: fresh.txnId,
    fromState: PAYMENT_STATES.REVERSAL_PENDING,
    toState: PAYMENT_STATES.REVERSAL_PENDING,
    actorType: 'reconciler',
    reason: escalated ? `${reason}; escalated to staff` : `${reason} (attempt ${nextAttempts}/${MAX_REVERSAL_ATTEMPTS})`,
  });
  return escalated;
}

// Reconcile one pending payment strictly via signed ReqChkTxn / ReqCredit / ReqReversal / ReqCompensate hops
export async function reconcileOne(paymentId, { currentTime = clockNow() } = {}) {
  const lockUntil = new Date(Date.now() + RECONCILE_LOCK_MS);
  const claimed = await Payment.findOneAndUpdate(
    {
      _id: paymentId,
      state: { $in: [PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING, PAYMENT_STATES.REVERSAL_PENDING] },
      $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: null }, { lockedUntil: { $lt: new Date() } }],
    },
    { $set: { lockedUntil: lockUntil } },
    { returnDocument: 'after' },
  );
  if (!claimed) return { action: 'skipped', compensationPaise: 0, escalated: false };

  try {
    const dueAt = claimed.reversalDueAt || reversalDeadlineFor(claimed.createdAt, claimed.isMerchantPayment);
    const [remMeta, beneMeta] = await Promise.all([
      claimed.remitterBankCode ? null : resolveAccountRoutingMeta(claimed.payerAccount),
      claimed.beneficiaryBankCode ? null : resolveAccountRoutingMeta(claimed.payeeAccount),
    ]);
    const remitterBankCode = claimed.remitterBankCode || remMeta?.bankCode || 'SAHY';
    const beneficiaryBankCode = claimed.beneficiaryBankCode || beneMeta?.bankCode || 'SAHY';
    const remitterNode = getBankNode(remitterBankCode);
    const beneficiaryNode = getBankNode(beneficiaryBankCode);

    // Always ask beneficiary bank via signed ReqChkTxn before retrying credit or reversing
    const beneChk = await queryBankChkTxn(beneficiaryNode, beneficiaryBankCode, claimed.txnId, claimed.rrn);
    const hasCreditLeg = beneChk.ok && beneChk.status === 'CREDITED';
    const beneOffline = !beneChk.ok || beneChk.status === 'UNREACHABLE';

    if (claimed.state === PAYMENT_STATES.DEBITED || claimed.state === PAYMENT_STATES.CREDIT_PENDING) {
      const decision = nextRecoveryAction({
        state: claimed.state,
        hasCreditLeg,
        creditAttempts: claimed.creditAttempts || 0,
        bankOffline: beneOffline,
      });

      if (decision === 'DEFER_CREDIT' || decision === 'START_REVERSAL') {
        await recordSwitchCreditFailure(claimed._id, dueAt, `${beneficiaryBankCode} unreachable`, decision === 'START_REVERSAL');
        const compensationPaise = await applyOverdueCompensationViaSwitch(claimed._id, remitterNode, remitterBankCode, currentTime);
        return { action: 'pending', compensationPaise, escalated: false };
      }

      if (decision === 'COMPLETE_FROM_EXISTING_CREDIT') {
        const creditJournalId = beneChk.journalId || claimed.creditJournalId;
        await transitionPayment({
          paymentId: claimed._id,
          txnId: claimed.txnId,
          fromState: claimed.state,
          toState: PAYMENT_STATES.CREDITED,
          set: { ...(creditJournalId && { creditJournalId }), creditAttempts: (claimed.creditAttempts || 0) + 1 },
          actorType: 'reconciler',
          reason: 'Recovered from existing beneficiary credit entry',
        });
        await transitionPayment({
          paymentId: claimed._id,
          txnId: claimed.txnId,
          fromState: PAYMENT_STATES.CREDITED,
          toState: PAYMENT_STATES.SUCCESS,
          set: { responseCode: RESPONSE_CODES.SUCCESS },
          actorType: 'reconciler',
        });
        await SwitchTransaction.updateOne(
          { txnId: claimed.txnId },
          { $set: { state: PAYMENT_STATES.SUCCESS, responseCode: RESPONSE_CODES.SUCCESS, creditAttempts: (claimed.creditAttempts || 0) + 1 } },
        );
        await Notification.create({
          user: claimed.payee,
          actor: claimed.payer,
          type: 'payment',
          title: claimed.isMerchantPayment ? 'Payment confirmed' : 'Money received',
          body: `Server confirmed: Rs ${(claimed.amountPaise / 100).toFixed(2)} received from ${claimed.payerName} (${claimed.txnId}${claimed.rrn ? `, RRN ${claimed.rrn}` : ''})`,
          payment: claimed._id,
        });
        return { action: 'credited', compensationPaise: 0, escalated: false };
      }

      if (decision === 'RETRY_CREDIT') {
        const reqCredit = createSignedEnvelope({
          msgType: 'ReqCredit',
          source: SERVICE_IDS.NPCI_SWITCH,
          target: beneficiaryBankCode,
          txnId: claimed.txnId,
          rrn: claimed.rrn || '',
          idempotencyKey: claimed.idempotencyKey || claimed.requestId || '',
          payload: {
            accountId: String(claimed.payeeAccount),
            amountPaise: claimed.amountPaise,
            note: `UPI from ${claimed.payerName}`,
            isRetry: true,
          },
        });
        await logHop(reqCredit, { status: 'SENT', summary: `Retry credit routed to ${beneficiaryBankCode}` });
        const tCredit = Date.now();
        let respCredit;
        let creditSig = { ok: false };
        try {
          respCredit = await beneficiaryNode.handleReqCredit(reqCredit);
          creditSig = verifyEnvelope(respCredit, { expectedSource: beneficiaryBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
          await logHop(respCredit, {
            verified: creditSig.ok,
            responseCode: respCredit.payload?.responseCode,
            status: respCredit.payload?.ok ? 'CREDITED' : 'PENDING',
            latencyMs: Date.now() - tCredit,
            summary: respCredit.payload?.ok ? `Retry credit succeeded at ${beneficiaryBankCode}` : (respCredit.payload?.reason || 'Retry credit pending'),
          });
        } catch (err) {
          respCredit = { payload: { ok: false, pending: true, responseCode: RESPONSE_CODES.PENDING, reason: err.message } };
        }

        if (creditSig.ok && respCredit.payload?.ok) {
          const nextAttempts = (claimed.creditAttempts || 0) + 1;
          await transitionPayment({
            paymentId: claimed._id,
            txnId: claimed.txnId,
            fromState: claimed.state,
            toState: PAYMENT_STATES.CREDITED,
            set: {
              ...(respCredit.payload.journalId && { creditJournalId: respCredit.payload.journalId }),
              creditAttempts: nextAttempts,
            },
            actorType: 'reconciler',
            reason: respCredit.payload.duplicate ? 'Recovered from existing beneficiary credit entry' : 'Beneficiary credit completed on retry',
          });
          await transitionPayment({
            paymentId: claimed._id,
            txnId: claimed.txnId,
            fromState: PAYMENT_STATES.CREDITED,
            toState: PAYMENT_STATES.SUCCESS,
            set: { responseCode: RESPONSE_CODES.SUCCESS },
            actorType: 'reconciler',
          });
          await SwitchTransaction.updateOne(
            { txnId: claimed.txnId },
            {
              $set: {
                state: PAYMENT_STATES.SUCCESS,
                responseCode: RESPONSE_CODES.SUCCESS,
                creditAttempts: nextAttempts,
                ...(respCredit.payload.bankRefId && { creditBankRefId: respCredit.payload.bankRefId }),
                ...(respCredit.payload.utr && { creditUtr: respCredit.payload.utr }),
              },
            },
          );
          await Notification.create({
            user: claimed.payee,
            actor: claimed.payer,
            type: 'payment',
            title: claimed.isMerchantPayment ? 'Payment confirmed' : 'Money received',
            body: `Server confirmed: Rs ${(claimed.amountPaise / 100).toFixed(2)} received from ${claimed.payerName} (${claimed.txnId}${claimed.rrn ? `, RRN ${claimed.rrn}` : ''})`,
            payment: claimed._id,
          });
          return { action: 'credited', compensationPaise: 0, escalated: false };
        }

        const failReason = respCredit.payload?.reason || 'Beneficiary credit failed';
        const forceRev = respCredit.payload?.responseCode === RESPONSE_CODES.ACCOUNT_INACTIVE;
        await recordSwitchCreditFailure(claimed._id, dueAt, failReason, forceRev);
        const compensationPaise = await applyOverdueCompensationViaSwitch(claimed._id, remitterNode, remitterBankCode, currentTime);
        return { action: 'pending', compensationPaise, escalated: false };
      }
      return { action: 'skipped', compensationPaise: 0, escalated: false };
    }

    // REVERSAL_PENDING branch: also verify remitter bank status before issuing reversal
    if (beneOffline) {
      const escalated = await recordSwitchReversalFailure(
        claimed._id,
        dueAt,
        `Cannot verify ${beneficiaryBankCode} credit status before reversal`,
        false,
      );
      const compensationPaise = await applyOverdueCompensationViaSwitch(claimed._id, remitterNode, remitterBankCode, currentTime);
      return { action: 'pending', compensationPaise, escalated };
    }
    const remChk = await queryBankChkTxn(remitterNode, remitterBankCode, claimed.txnId, claimed.rrn);
    const hasReversalLeg = remChk.ok && remChk.status === 'REVERSED';
    const remOffline = !remChk.ok || remChk.status === 'UNREACHABLE';

    const decision = nextRecoveryAction({
      state: claimed.state,
      hasCreditLeg,
      hasReversalLeg,
      reversalAttempts: claimed.reversalAttempts || 0,
      failReversal: remOffline,
    });

    if (decision === 'ESCALATE_CREDIT_ALREADY_POSTED') {
      await recordSwitchReversalFailure(claimed._id, dueAt, 'Beneficiary credit already posted; manual review required', true);
      return { action: 'pending', compensationPaise: 0, escalated: true };
    }
    if (decision === 'DEFER_REVERSAL' || decision === 'ESCALATE_REVERSAL') {
      const escalated = await recordSwitchReversalFailure(claimed._id, dueAt, `${remitterBankCode} unavailable for reversal`, decision === 'ESCALATE_REVERSAL');
      const compensationPaise = await applyOverdueCompensationViaSwitch(claimed._id, remitterNode, remitterBankCode, currentTime);
      return { action: 'pending', compensationPaise, escalated };
    }

    if (decision === 'COMPLETE_FROM_EXISTING_REVERSAL') {
      const reversalJournalId = remChk.journalId || claimed.reversalJournalId;
      await transitionPayment({
        paymentId: claimed._id,
        txnId: claimed.txnId,
        fromState: PAYMENT_STATES.REVERSAL_PENDING,
        toState: PAYMENT_STATES.REVERSED,
        set: {
          ...(reversalJournalId && { reversalJournalId }),
          reversalAttempts: (claimed.reversalAttempts || 0) + 1,
          escalated: false,
          reversalDueAt: dueAt,
          responseCode: RESPONSE_CODES.REVERSED,
        },
        actorType: 'reconciler',
        reason: 'Recovered from existing reversal entry',
      });
      await SwitchTransaction.updateOne(
        { txnId: claimed.txnId },
        { $set: { state: PAYMENT_STATES.REVERSED, responseCode: RESPONSE_CODES.REVERSED, escalated: false, reversalDueAt: dueAt } },
      );
      await Notification.create({
        user: claimed.payer,
        actor: claimed.payer,
        type: 'payment',
        title: 'Payment reversed',
        body: 'Your pending payment was reversed back to your account',
        payment: claimed._id,
      });
      const compensationPaise = await applyOverdueCompensationViaSwitch(claimed._id, remitterNode, remitterBankCode, currentTime);
      return { action: 'reversed', compensationPaise, escalated: false };
    }

    // RETRY_REVERSAL via signed ReqReversal to Remitter Bank
    const reqRev = createSignedEnvelope({
      msgType: 'ReqReversal',
      source: SERVICE_IDS.NPCI_SWITCH,
      target: remitterBankCode,
      txnId: claimed.txnId,
      rrn: claimed.rrn || '',
      idempotencyKey: claimed.idempotencyKey || claimed.requestId || '',
      payload: {
        accountId: String(claimed.payerAccount),
        amountPaise: claimed.amountPaise,
        note: `Reversal: ${claimed.txnId}`,
      },
    });
    await logHop(reqRev, { status: 'SENT', summary: `Reversal routed to ${remitterBankCode}` });
    const tRev = Date.now();
    let respRev;
    let revSig = { ok: false };
    try {
      respRev = await remitterNode.handleReqReversal(reqRev);
      revSig = verifyEnvelope(respRev, { expectedSource: remitterBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
      await logHop(respRev, {
        verified: revSig.ok,
        responseCode: respRev.payload?.responseCode,
        status: respRev.payload?.ok ? 'REVERSED' : 'PENDING',
        latencyMs: Date.now() - tRev,
        summary: respRev.payload?.ok ? `Reversal posted at ${remitterBankCode}` : (respRev.payload?.reason || 'Reversal pending'),
      });
    } catch (err) {
      respRev = { payload: { ok: false, responseCode: RESPONSE_CODES.PENDING, reason: err.message } };
    }

    if (revSig.ok && respRev.payload?.ok) {
      const nextAttempts = (claimed.reversalAttempts || 0) + 1;
      await transitionPayment({
        paymentId: claimed._id,
        txnId: claimed.txnId,
        fromState: PAYMENT_STATES.REVERSAL_PENDING,
        toState: PAYMENT_STATES.REVERSED,
        set: {
          ...(respRev.payload.journalId && { reversalJournalId: respRev.payload.journalId }),
          reversalAttempts: nextAttempts,
          escalated: false,
          reversalDueAt: dueAt,
          responseCode: RESPONSE_CODES.REVERSED,
        },
        actorType: 'reconciler',
        reason: respRev.payload.duplicate ? 'Recovered from existing reversal entry' : 'Reversed to payer account',
      });
      await SwitchTransaction.updateOne(
        { txnId: claimed.txnId },
        {
          $set: {
            state: PAYMENT_STATES.REVERSED,
            responseCode: RESPONSE_CODES.REVERSED,
            reversalAttempts: nextAttempts,
            escalated: false,
            reversalDueAt: dueAt,
            ...(respRev.payload.bankRefId && { reversalBankRefId: respRev.payload.bankRefId }),
          },
        },
      );
      await Notification.create({
        user: claimed.payer,
        actor: claimed.payer,
        type: 'payment',
        title: 'Payment reversed',
        body: 'Your pending payment was reversed back to your account',
        payment: claimed._id,
      });
      const compensationPaise = await applyOverdueCompensationViaSwitch(claimed._id, remitterNode, remitterBankCode, currentTime);
      return { action: 'reversed', compensationPaise, escalated: false };
    }

    const escalated = await recordSwitchReversalFailure(claimed._id, dueAt, respRev.payload?.reason || 'Reversal failed', false);
    const compensationPaise = await applyOverdueCompensationViaSwitch(claimed._id, remitterNode, remitterBankCode, currentTime);
    return { action: 'pending', compensationPaise, escalated };
  } finally {
    await Payment.updateOne({ _id: paymentId }, { $unset: { lockedUntil: 1 } }).catch(() => {});
  }
}

// Signed Switch routing for wrong-recipient consent returns and merchant refunds (cross-bank & same-bank)
export async function handleReqReturn(reqEnv) {
  const startedAll = Date.now();
  const sigCheck = verifyEnvelope(reqEnv, {
    expectedSource: SERVICE_IDS.PAYER_PSP,
    expectedTarget: SERVICE_IDS.NPCI_SWITCH,
  });
  await logHop(reqEnv, {
    verified: sigCheck.ok,
    status: sigCheck.ok ? 'RECEIVED' : 'BAD_SIG',
    summary: sigCheck.ok ? `${reqEnv.msgType} accepted by Demo NPCI Switch` : sigCheck.error,
  });
  if (!sigCheck.ok) throw new HttpError(401, sigCheck.error);

  const { txnId, rrn, idempotencyKey, msgType, payload } = reqEnv;
  const { fromCustomerId, fromAccountId, toAccountId, amountPaise, pin, fromNote, toNote } = payload;
  const replyType = msgType === 'ReqReturn' ? 'RespReturn' : 'RespRefund';
  const signReply = (body) => createSignedEnvelope({
    msgType: replyType,
    source: SERVICE_IDS.NPCI_SWITCH,
    target: SERVICE_IDS.PAYER_PSP,
    txnId,
    rrn: rrn || '',
    idempotencyKey: idempotencyKey || '',
    payload: body,
  });

  if (!isValidPaise(amountPaise)) {
    const resp = signReply({ ok: false, httpStatus: 400, responseCode: RESPONSE_CODES.DEBIT_FAILED, reason: 'Invalid amount' });
    await logHop(resp, { status: 'FAILED', latencyMs: Date.now() - startedAll });
    return resp;
  }

  const [sourceMeta, targetMeta] = await Promise.all([
    resolveAccountRoutingMeta(fromAccountId),
    resolveAccountRoutingMeta(toAccountId),
  ]);
  if (!sourceMeta || sourceMeta.customerId !== String(fromCustomerId)) {
    const resp = signReply({ ok: false, httpStatus: 404, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Source account not found' });
    await logHop(resp, { status: 'FAILED', latencyMs: Date.now() - startedAll });
    return resp;
  }
  if (sourceMeta.status !== 'active') {
    const resp = signReply({ ok: false, httpStatus: 409, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Your account is not active' });
    await logHop(resp, { status: 'FAILED', latencyMs: Date.now() - startedAll });
    return resp;
  }
  if (!targetMeta || targetMeta.status !== 'active') {
    const resp = signReply({ ok: false, httpStatus: 409, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Original payer account is not active' });
    await logHop(resp, { status: 'FAILED', latencyMs: Date.now() - startedAll });
    return resp;
  }

  const fromBankCode = sourceMeta.bankCode;
  const toBankCode = targetMeta.bankCode;
  const sourceNode = getBankNode(fromBankCode);
  const targetNode = getBankNode(toBankCode);

  // HOP 1: Source bank verifies PIN and atomically debits -> SWITCH_SETTLEMENT
  const reqDebit = createSignedEnvelope({
    msgType: 'ReqDebit',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: fromBankCode,
    txnId,
    rrn: rrn || '',
    idempotencyKey: idempotencyKey || '',
    payload: { customerId: fromCustomerId, accountId: fromAccountId, amountPaise, pin, purpose: 'REFUND', note: fromNote },
  });
  await logHop(reqDebit, { status: 'SENT', summary: `${msgType} debit routed to ${fromBankCode}` });
  const tDebit = Date.now();
  const respDebit = await sourceNode.handleReqReturnDebit(reqDebit);
  const debitSig = verifyEnvelope(respDebit, { expectedSource: fromBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
  await logHop(respDebit, {
    verified: debitSig.ok,
    responseCode: respDebit.payload?.responseCode,
    status: respDebit.payload?.ok ? 'DEBITED' : 'FAILED',
    latencyMs: Date.now() - tDebit,
    summary: respDebit.payload?.ok ? `${fromBankCode} debited for ${msgType}` : (respDebit.payload?.reason || 'Return debit rejected'),
  });
  if (!debitSig.ok || !respDebit.payload?.ok) {
    const resp = signReply({
      ok: false,
      httpStatus: debitSig.ok ? (respDebit.payload?.httpStatus || 409) : 502,
      responseCode: debitSig.ok ? (respDebit.payload?.responseCode || RESPONSE_CODES.DEBIT_FAILED) : RESPONSE_CODES.DEBIT_FAILED,
      reason: debitSig.ok ? (respDebit.payload?.reason || 'Return debit rejected') : 'Source bank signature verification failed',
    });
    await logHop(resp, { status: 'FAILED', latencyMs: Date.now() - startedAll });
    return resp;
  }

  // HOP 2: Target bank credits original payer from SWITCH_SETTLEMENT
  const reqCredit = createSignedEnvelope({
    msgType: 'ReqCredit',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: toBankCode,
    txnId,
    rrn: rrn || '',
    idempotencyKey: idempotencyKey || '',
    payload: { accountId: toAccountId, amountPaise, purpose: 'REFUND', note: toNote },
  });
  await logHop(reqCredit, { status: 'SENT', summary: `${msgType} credit routed to ${toBankCode}` });
  const tCredit = Date.now();
  let respCredit;
  let creditSig = { ok: false };
  try {
    respCredit = await targetNode.handleReqReturnCredit(reqCredit);
    creditSig = verifyEnvelope(respCredit, { expectedSource: toBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
    await logHop(respCredit, {
      verified: creditSig.ok,
      responseCode: respCredit.payload?.responseCode,
      status: respCredit.payload?.ok ? 'CREDITED' : 'FAILED',
      latencyMs: Date.now() - tCredit,
      summary: respCredit.payload?.ok ? `${toBankCode} credited for ${msgType}` : (respCredit.payload?.reason || 'Return credit failed'),
    });
  } catch (err) {
    respCredit = { payload: { ok: false, reason: err.message || 'Target bank error' } };
  }

  if (!creditSig.ok || !respCredit.payload?.ok) {
    // Immediate compensating reversal back to source bank so money is never stranded
    const reqRev = createSignedEnvelope({
      msgType: 'ReqReversal',
      source: SERVICE_IDS.NPCI_SWITCH,
      target: fromBankCode,
      txnId,
      rrn: rrn || '',
      idempotencyKey: idempotencyKey || '',
      payload: { accountId: fromAccountId, amountPaise, note: `Reversal of failed ${msgType} ${txnId}` },
    });
    await logHop(reqRev, { status: 'SENT', summary: `Compensating reversal routed to ${fromBankCode}` });
    let reversed = false;
    try {
      const respRev = await sourceNode.handleReqReversal(reqRev);
      const revSig = verifyEnvelope(respRev, { expectedSource: fromBankCode, expectedTarget: SERVICE_IDS.NPCI_SWITCH });
      reversed = revSig.ok && Boolean(respRev.payload?.ok);
      await logHop(respRev, {
        verified: revSig.ok,
        status: reversed ? 'REVERSED' : 'PENDING',
        summary: reversed ? `${fromBankCode} reversed failed ${msgType}` : 'Compensating reversal pending',
      });
    } catch {
      reversed = false;
    }
    const resp = signReply({
      ok: false,
      reversed,
      httpStatus: 502,
      responseCode: reversed ? RESPONSE_CODES.REVERSED : RESPONSE_CODES.PENDING,
      reason: reversed
        ? `${respCredit.payload?.reason || 'Recipient bank failed'}; debit was reversed automatically`
        : `${respCredit.payload?.reason || 'Recipient bank failed'}; reversal pending staff verification`,
    });
    await logHop(resp, { status: 'FAILED', latencyMs: Date.now() - startedAll });
    return resp;
  }

  const resp = signReply({
    ok: true,
    txnId,
    rrn: rrn || null,
    fromBankCode,
    toBankCode,
    debitJournalId: respDebit.payload.journalId,
    creditJournalId: respCredit.payload.journalId,
    bankRefId: respCredit.payload.bankRefId || respDebit.payload.bankRefId || null,
    utr: respCredit.payload.utr || respDebit.payload.utr || null,
    responseCode: RESPONSE_CODES.SUCCESS,
  });
  await logHop(resp, { responseCode: RESPONSE_CODES.SUCCESS, status: 'SUCCESS', latencyMs: Date.now() - startedAll });
  return resp;
}
