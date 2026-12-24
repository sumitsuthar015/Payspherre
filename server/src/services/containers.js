// DB-first User & Bank Containers with short-TTL Redis snapshot caching.
// MongoDB is always the durable ACID source of truth; Redis holds only redacted,
// short-lived profile snapshots and hashed email/mobile lookup pointers.
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import {
  Account,
  Customer,
  Dispute,
  JournalEntry,
  Ledger,
  Payment,
  PaymentEvent,
  Refund,
  UpiProfile,
} from '../models/index.js';
import { redis } from '../config/redis.js';
import { BANKS } from '../utils/lib.js';

export const USER_CACHE_TTL_SEC = 60;
const VALID_BANK_CODES = new Set(BANKS.map((b) => b.code));

const hashLookup = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
const emailIndexKey = (email) => `ps:idx:email:${hashLookup(email.trim().toLowerCase())}`;
const mobileIndexKey = (mobile) => `ps:idx:mobile:${hashLookup(mobile.trim())}`;
const userSnapshotKey = (userId) => `ps:user:${String(userId)}:container`;

function redisReady() {
  return Boolean(redis && redis.isReady && typeof redis.get === 'function');
}

async function readRedisJson(key) {
  if (!redisReady()) return null;
  try {
    const raw = await redis.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writeRedisJson(key, value, ttlSec = USER_CACHE_TTL_SEC) {
  if (!redisReady()) return false;
  try {
    await redis.set(key, JSON.stringify(value), { EX: ttlSec });
    return true;
  } catch {
    return false;
  }
}

async function writeRedisString(key, value, ttlSec = USER_CACHE_TTL_SEC) {
  if (!redisReady()) return false;
  try {
    await redis.set(key, String(value), { EX: ttlSec });
    return true;
  } catch {
    return false;
  }
}

async function readRedisString(key) {
  if (!redisReady()) return null;
  try {
    return await redis.get(key);
  } catch {
    return null;
  }
}

// Deletes cached snapshot and hashed lookup indexes (safe no-op if Redis is down)
export async function invalidateUserContainer(userId, { email, mobile } = {}) {
  if (!redisReady() || !userId) return;
  const keys = [userSnapshotKey(userId)];
  if (typeof email === 'string' && email.trim()) keys.push(emailIndexKey(email));
  if (typeof mobile === 'string' && mobile.trim()) keys.push(mobileIndexKey(mobile));
  try {
    await redis.del(keys);
  } catch {
    // Cache invalidation must never break committed DB mutations
  }
}

function buildSafeSnapshot({ customer, profile, accounts }) {
  const bankNameByCode = new Map(BANKS.map((b) => [b.code, b.name]));
  const linkedSet = new Set((profile?.links || []).map((l) => String(l.account)));
  return {
    userId: String(customer._id),
    name: customer.name,
    mobile: customer.mobile,
    email: customer.email || null,
    upiId: profile?.upiId || null,
    isMerchant: Boolean(customer.isMerchant),
    merchantVerified: Boolean(customer.merchantVerified),
    mcc: customer.merchantCode || null,
    merchantCategory: customer.merchantCategory || null,
    createdAt: customer.createdAt || null,
    // Strict allowlist: never include card numbers, CVV hashes, PIN hashes, or passwordHash
    accounts: accounts.map((a) => ({
      id: String(a._id),
      bankCode: a.bankCode,
      bankName: bankNameByCode.get(a.bankCode) || a.bankCode,
      accountType: a.accountType || 'SAVINGS',
      status: a.status,
      last4: String(a.accountNumber || '').slice(-4),
      ifsc: a.ifsc,
      balancePaise: a.balancePaise,
      linked: linkedSet.has(String(a._id)),
    })),
    cachedAt: new Date().toISOString(),
  };
}

export async function resolveUserIdByIdentifier(rawIdentifier) {
  const q = typeof rawIdentifier === 'string' ? rawIdentifier.trim() : '';
  if (!q) return null;

  // Email lookup
  if (q.includes('@')) {
    const email = q.toLowerCase();
    // Check if it looks like a UPI ID (no dot in domain) vs an email address
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      const idxKey = emailIndexKey(email);
      const cachedId = await readRedisString(idxKey);
      if (cachedId && mongoose.isValidObjectId(cachedId)) return { userId: cachedId, matchedBy: 'email', indexHit: true };
      const customer = await Customer.findOne({ email }).select('_id').lean();
      if (!customer) return null;
      const id = String(customer._id);
      await writeRedisString(idxKey, id);
      return { userId: id, matchedBy: 'email', indexHit: false };
    }
    const profile = await UpiProfile.findOne({ upiId: email }).select('customer').lean();
    if (!profile) return null;
    return { userId: String(profile.customer), matchedBy: 'upiId', indexHit: false };
  }

  // 10-digit mobile lookup
  if (/^\d{10}$/.test(q)) {
    const idxKey = mobileIndexKey(q);
    const cachedId = await readRedisString(idxKey);
    if (cachedId && mongoose.isValidObjectId(cachedId)) return { userId: cachedId, matchedBy: 'mobile', indexHit: true };
    const customer = await Customer.findOne({ mobile: q }).select('_id').lean();
    if (!customer) return null;
    const id = String(customer._id);
    await writeRedisString(idxKey, id);
    return { userId: id, matchedBy: 'mobile', indexHit: false };
  }

  // Direct ObjectId lookup
  if (mongoose.isValidObjectId(q)) {
    return { userId: q, matchedBy: 'userId', indexHit: false };
  }
  return null;
}

export async function getUserContainer(rawIdentifier, { limit = 50, includeLogs = true } = {}) {
  const resolved = await resolveUserIdByIdentifier(rawIdentifier);
  if (!resolved) return null;
  const { userId, matchedBy, indexHit } = resolved;
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));

  let snapshot = await readRedisJson(userSnapshotKey(userId));
  let cacheHit = Boolean(snapshot);

  if (!snapshot) {
    const [customer, profile, accounts] = await Promise.all([
      Customer.findById(userId)
        .select('name mobile email isMerchant merchantVerified merchantCode merchantCategory createdAt')
        .lean(),
      UpiProfile.findOne({ customer: userId }).select('upiId links.account').lean(),
      Account.find({ customer: userId })
        .select('bankCode accountType status accountNumber ifsc balancePaise')
        .lean(),
    ]);
    if (!customer) return null;
    snapshot = buildSafeSnapshot({ customer, profile, accounts });
    await writeRedisJson(userSnapshotKey(userId), snapshot);
    if (snapshot.email) await writeRedisString(emailIndexKey(snapshot.email), userId);
    if (snapshot.mobile) await writeRedisString(mobileIndexKey(snapshot.mobile), userId);
  }

  const response = {
    matchedBy,
    source: cacheHit ? 'redis-cache+db' : 'db',
    indexHit,
    profile: {
      userId: snapshot.userId,
      name: snapshot.name,
      mobile: snapshot.mobile,
      email: snapshot.email,
      upiId: snapshot.upiId,
      isMerchant: snapshot.isMerchant,
      merchantVerified: snapshot.merchantVerified,
      mcc: snapshot.mcc,
      merchantCategory: snapshot.merchantCategory,
      createdAt: snapshot.createdAt,
    },
    accounts: snapshot.accounts,
  };

  if (!includeLogs) return response;

  // Logs ALWAYS come directly from MongoDB so restarts or Redis evictions can never lose proof
  const [payments, refunds, disputes] = await Promise.all([
    Payment.find({ $or: [{ payer: userId }, { payee: userId }] })
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .select('txnId payer payee payerName payeeName remitterBankCode beneficiaryBankCode amountPaise refundedPaise state status reason riskFlags escalated createdAt')
      .lean(),
    Refund.find({ $or: [{ merchant: userId }, { customer: userId }] })
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .select('refundId txnId merchant customer amountPaise reason journalId status createdAt')
      .lean(),
    Dispute.find({ $or: [{ raisedBy: userId }, { counterparty: userId }] })
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .select('ticketId txnId type status recipientConsent amountPaise returnTxnId createdAt')
      .lean(),
  ]);

  const txnIds = payments.map((p) => p.txnId).filter(Boolean);
  const events = txnIds.length
    ? await PaymentEvent.find({ txnId: { $in: txnIds } })
      .sort({ createdAt: -1 })
      .limit(safeLimit * 2)
      .select('txnId fromState toState actorType reason createdAt')
      .lean()
    : [];

  return {
    ...response,
    logs: {
      payments: payments.map((p) => ({
        txnId: p.txnId,
        direction: String(p.payer) === userId ? 'sent' : 'received',
        counterparty: String(p.payer) === userId ? p.payeeName : p.payerName,
        remitterBankCode: p.remitterBankCode || null,
        beneficiaryBankCode: p.beneficiaryBankCode || null,
        amountPaise: p.amountPaise,
        refundedPaise: p.refundedPaise || 0,
        state: p.state,
        status: p.status,
        reason: p.reason || null,
        riskFlags: p.riskFlags || [],
        escalated: Boolean(p.escalated),
        at: p.createdAt,
      })),
      events: events.map((ev) => ({
        txnId: ev.txnId,
        fromState: ev.fromState,
        toState: ev.toState,
        actorType: ev.actorType,
        reason: ev.reason || null,
        at: ev.createdAt,
      })),
      refunds: refunds.map((r) => ({
        refundId: r.refundId,
        txnId: r.txnId,
        role: String(r.merchant) === userId ? 'merchant' : 'customer',
        amountPaise: r.amountPaise,
        reason: r.reason,
        journalId: r.journalId,
        status: r.status,
        at: r.createdAt,
      })),
      disputes: disputes.map((d) => ({
        ticketId: d.ticketId,
        txnId: d.txnId,
        type: d.type,
        status: d.status,
        recipientConsent: d.recipientConsent,
        amountPaise: d.amountPaise,
        returnTxnId: d.returnTxnId || null,
        at: d.createdAt,
      })),
    },
  };
}

export async function getBankContainer(rawBankCode, { txnId, limit = 50 } = {}) {
  const bankCode = String(rawBankCode || '').trim().toUpperCase();
  if (!VALID_BANK_CODES.has(bankCode)) return null;
  const bankMeta = BANKS.find((b) => b.code === bankCode);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const txnFilter = typeof txnId === 'string' && txnId.trim() ? txnId.trim() : null;

  const accounts = await Account.find({ bankCode })
    .select('_id status balancePaise')
    .lean();
  const accountIds = accounts.map((a) => a._id);

  const journalFilter = { bankCode, ...(txnFilter && { txnId: txnFilter }) };
  const ledgerFilter = {
    account: { $in: accountIds },
    ...(txnFilter && { txnId: txnFilter }),
  };

  const [journals, ledgerRows, balanceTotals] = await Promise.all([
    JournalEntry.find(journalFilter)
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .select('journalId txnId purpose note lines createdAt')
      .lean(),
    accountIds.length
      ? Ledger.find(ledgerFilter)
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .select('account type amountPaise balanceAfterPaise note txnId journalId createdAt')
        .lean()
      : [],
    JournalEntry.aggregate([
      { $match: { bankCode } },
      { $unwind: '$lines' },
      {
        $group: {
          _id: '$lines.side',
          total: { $sum: '$lines.amountPaise' },
        },
      },
    ]),
  ]);

  let debitTotalPaise = 0;
  let creditTotalPaise = 0;
  for (const row of balanceTotals) {
    if (row._id === 'debit') debitTotalPaise = row.total;
    if (row._id === 'credit') creditTotalPaise = row.total;
  }

  return {
    bankCode,
    bankName: bankMeta?.name || bankCode,
    source: 'db',
    summary: {
      accountCount: accounts.length,
      activeAccounts: accounts.filter((a) => a.status === 'active').length,
      frozenAccounts: accounts.filter((a) => a.status === 'frozen').length,
      totalBalancePaise: accounts.reduce((sum, a) => sum + (a.balancePaise || 0), 0),
      debitTotalPaise,
      creditTotalPaise,
      balanced: debitTotalPaise === creditTotalPaise,
    },
    logs: {
      journals: journals.map((j) => ({
        journalId: j.journalId,
        txnId: j.txnId,
        purpose: j.purpose,
        note: j.note || '',
        lines: j.lines,
        at: j.createdAt,
      })),
      ledger: ledgerRows.map((l) => ({
        accountId: String(l.account),
        type: l.type,
        amountPaise: l.amountPaise,
        balanceAfterPaise: l.balanceAfterPaise,
        note: l.note,
        txnId: l.txnId || null,
        journalId: l.journalId || null,
        at: l.createdAt,
      })),
    },
  };
}

// Pure cross-verification helper (easy to unit test without DB).
// Checks BOTH the User log (Payment + PaymentEvent + append-only Refund records)
// AND the Bank log (JournalEntry legs + Ledger entries) before any refund moves money.
export function evaluateRefundLogs({
  payment,
  merchantId,
  customerId,
  amountPaise,
  events = [],
  existingRefunds = [],
  journals = [],
  ledgerRows = [],
}) {
  const checks = {
    userLogOk: false,
    bankLogOk: false,
    paymentCompleted: false,
    partiesMatched: false,
    noReversalEvent: false,
    refundWithinCap: false,
    debitLegVerified: false,
    creditLegVerified: false,
    noReversalJournal: false,
    ledgerRowsCount: ledgerRows.length,
  };

  if (!payment || !Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    return { ok: false, reason: 'Invalid payment or refund amount', checks };
  }

  checks.paymentCompleted = payment.status === 'success' && (!payment.state || payment.state === 'SUCCESS');
  checks.partiesMatched = !payment.self
    && String(payment.payee) === String(merchantId)
    && String(payment.payer) === String(customerId);

  const hasReversedEvent = events.some((e) => e.toState === 'REVERSED' || e.toState === 'REVERSAL_PENDING');
  const hasSuccessEvent = events.length === 0 || events.some((e) => e.toState === 'SUCCESS');
  checks.noReversalEvent = !hasReversedEvent && hasSuccessEvent;

  const refundedInRecords = existingRefunds
    .filter((r) => !r.status || r.status === 'SUCCESS')
    .reduce((sum, r) => sum + (r.amountPaise || 0), 0);
  const refundedOnPayment = payment.refundedPaise || 0;
  checks.refundWithinCap = (refundedInRecords + amountPaise <= payment.amountPaise)
    && (refundedOnPayment + amountPaise <= payment.amountPaise);

  checks.userLogOk = checks.paymentCompleted
    && checks.partiesMatched
    && checks.noReversalEvent
    && checks.refundWithinCap;

  // Bank log verification: must show original debit & credit legs for exact payment.amountPaise and NO reversal
  const reversalJournal = journals.some((j) => j.purpose === 'PAYMENT_REVERSAL');
  checks.noReversalJournal = !reversalJournal;

  const payerAcct = payment.payerAccount ? String(payment.payerAccount) : null;
  const payeeAcct = payment.payeeAccount ? String(payment.payeeAccount) : null;

  const matchLine = (lines, side, acctId) => (lines || []).some((line) => (
    line.accountKind === 'customer'
    && line.side === side
    && line.amountPaise === payment.amountPaise
    && (!acctId || String(line.accountId) === acctId)
  ));

  const switchDebit = journals.find((j) => j.purpose === 'PAYMENT_DEBIT' && matchLine(j.lines, 'debit', payerAcct));
  const switchCredit = journals.find((j) => j.purpose === 'PAYMENT_CREDIT' && matchLine(j.lines, 'credit', payeeAcct));
  const directTransfer = journals.find((j) => (
    j.purpose === 'BANK_TRANSFER'
    && matchLine(j.lines, 'debit', payerAcct)
    && matchLine(j.lines, 'credit', payeeAcct)
  ));

  checks.debitLegVerified = Boolean(switchDebit || directTransfer);
  checks.creditLegVerified = Boolean(switchCredit || directTransfer);
  checks.bankLogOk = checks.noReversalJournal && checks.debitLegVerified && checks.creditLegVerified;

  if (!checks.paymentCompleted) return { ok: false, reason: 'User log shows payment is not completed', checks };
  if (!checks.partiesMatched) return { ok: false, reason: 'User log parties do not match refund request', checks };
  if (!checks.noReversalEvent) return { ok: false, reason: 'User log shows payment was reversed or incomplete', checks };
  if (!checks.refundWithinCap) return { ok: false, reason: 'Refund log check failed: exceeds remaining refundable amount', checks };
  if (!checks.noReversalJournal) return { ok: false, reason: 'Bank log shows payment was already reversed', checks };
  if (!checks.debitLegVerified || !checks.creditLegVerified) {
    return { ok: false, reason: 'Bank log is missing verified original debit/credit entries', checks };
  }

  return { ok: true, reason: null, checks };
}

export async function verifyRefundAgainstLogs({ payment, merchantId, amountPaise }) {
  const txnId = payment.txnId || `PS-${String(payment._id || payment.id).toUpperCase()}`;
  const [events, existingRefunds, journals, ledgerRows] = await Promise.all([
    PaymentEvent.find({ txnId }).select('toState').lean(),
    Refund.find({ txnId }).select('amountPaise status').lean(),
    JournalEntry.find({ txnId }).select('purpose bankCode lines').lean(),
    Ledger.find({ txnId }).select('type amountPaise account').lean(),
  ]);

  const result = evaluateRefundLogs({
    payment,
    merchantId,
    customerId: payment.payer,
    amountPaise,
    events,
    existingRefunds,
    journals,
    ledgerRows,
  });
  return {
    txnId,
    source: 'db',
    bankCodes: [...new Set(journals.map((j) => j.bankCode).filter(Boolean))],
    ...result,
  };
}
