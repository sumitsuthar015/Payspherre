import { Router } from 'express';
import { QrCode, UpiProfile, BlockedPayee } from '../models/index.js';
import { isFirstTimePayeeFor } from '../services/risk.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import { attempt } from '../middleware/rateLimit.js';
import { isValidPaise } from '../utils/lib.js';
import { PER_PAYMENT_LIMIT } from '../utils/paymentStates.js';
import { now as clockNow } from '../utils/clock.js';
import {
  buildUpiQrUri,
  detectSpoofedQrClaims,
  newQrRef,
  parseUpiQrUri,
  signQrPayload,
  verifyQrSignature,
} from '../utils/qr.js';
import * as bankService from '../services/bankService.js';

export const qr = Router();

const DEFAULT_DYNAMIC_MINUTES = 15;
const MAX_DYNAMIC_MINUTES = 1440; // 24h

function formatPayeeInfo(customer, profile, account) {
  return {
    upiId: profile.upiId,
    name: customer.name,
    payeeType: customer.isMerchant ? 'MERCHANT' : 'PERSON',
    mcc: customer.merchantCode || null,
    verifiedMerchant: Boolean(customer.isMerchant && customer.merchantVerified),
    accountType: account?.accountType || 'SAVINGS',
  };
}

function serializeIssuedQr(doc, customer, profile, account) {
  const payeeInfo = formatPayeeInfo(customer, profile, account);
  const uri = buildUpiQrUri({
    pa: doc.upiId,
    pn: customer.name,
    mc: customer.merchantCode || undefined,
    amountPaise: doc.amountPaise ?? null,
    tr: doc.tr,
    sign: doc.signature,
  });
  return {
    ...payeeInfo,
    tr: doc.tr,
    mode: doc.mode,
    amountPaise: doc.amountPaise ?? null,
    expiresAt: doc.expiresAt || null,
    status: doc.status,
    sign: doc.signature,
    uri,
  };
}

async function issueQrForProfile({ customer, profile, account, mode, amountPaise, expiresInMinutes }) {
  const tr = newQrRef();
  const expiresAt = mode === 'DYNAMIC'
    ? new Date(clockNow().getTime() + expiresInMinutes * 60_000)
    : null;
  const signature = signQrPayload({ pa: profile.upiId, amountPaise, tr, mode });
  const doc = await QrCode.create({
    tr,
    payee: customer.id,
    upiId: profile.upiId,
    account: account.id,
    mode,
    ...(amountPaise != null && { amountPaise }),
    ...(expiresAt && { expiresAt }),
    status: 'ACTIVE',
    signature,
  });
  return serializeIssuedQr(doc, customer, profile, account);
}

// Issue a server-signed STATIC or DYNAMIC QR for the signed-in user
qr.post('/qr', allow('upi'), async (req, res) => {
  await attempt(`qr-issue:${req.user.id}`, 40);
  const mode = String(req.body.mode || 'STATIC').toUpperCase();
  if (mode !== 'STATIC' && mode !== 'DYNAMIC') {
    throw new HttpError(400, 'QR mode must be STATIC or DYNAMIC');
  }
  let amountPaise = null;
  if (req.body.amountPaise !== undefined && req.body.amountPaise !== null && req.body.amountPaise !== '') {
    if (!isValidPaise(req.body.amountPaise) || req.body.amountPaise > PER_PAYMENT_LIMIT) {
      throw new HttpError(400, 'Amount must be between Rs 1 and Rs 1,00,000');
    }
    amountPaise = req.body.amountPaise;
  }
  let expiresInMinutes = DEFAULT_DYNAMIC_MINUTES;
  if (mode === 'DYNAMIC' && req.body.expiresInMinutes !== undefined && req.body.expiresInMinutes !== null) {
    const mins = Number(req.body.expiresInMinutes);
    if (!Number.isInteger(mins) || mins < 1 || mins > MAX_DYNAMIC_MINUTES) {
      throw new HttpError(400, 'Expiry must be between 1 and 1440 minutes');
    }
    expiresInMinutes = mins;
  }

  const profile = await UpiProfile.findOne({ customer: req.user.id });
  if (!profile?.links.length) throw new HttpError(400, 'Link a bank account before generating a QR code');
  const customer = await bankService.getCustomer(req.user.id);
  const account = await bankService.getAccountSummaryById(profile.links[0].account);
  if (!account || account.status !== 'active') throw new HttpError(409, 'Primary bank account is not active');

  res.status(201).json(await issueQrForProfile({ customer, profile, account, mode, amountPaise, expiresInMinutes }));
});

// Fetch or create a signed STATIC QR for a demo merchant card
qr.post('/qr/merchant', allow('upi'), async (req, res) => {
  await attempt(`qr-merchant:${req.user.id}`, 60);
  const upiId = str(req.body.upiId, 'upiId').toLowerCase();
  const profile = await UpiProfile.findOne({ upiId });
  if (!profile?.links.length) throw new HttpError(404, 'Merchant QR not found');
  const customer = await bankService.getCustomer(profile.customer);
  if (!customer?.isMerchant) throw new HttpError(404, 'Merchant QR not found');
  const account = await bankService.getAccountSummaryById(profile.links[0].account);
  if (!account || account.status !== 'active') throw new HttpError(409, 'Merchant account is not active');

  const existing = await QrCode.findOne({
    payee: customer.id,
    upiId: profile.upiId,
    mode: 'STATIC',
    status: 'ACTIVE',
    $or: [{ amountPaise: null }, { amountPaise: { $exists: false } }],
  }).sort({ createdAt: -1 });
  if (existing) return res.json(serializeIssuedQr(existing, customer, profile, account));

  res.status(201).json(await issueQrForProfile({
    customer, profile, account, mode: 'STATIC', amountPaise: null, expiresInMinutes: DEFAULT_DYNAMIC_MINUTES,
  }));
});

// List the signed-in user's issued QR codes
qr.get('/qr/mine', allow('upi'), async (req, res) => {
  const rows = await QrCode.find({ payee: req.user.id }).sort({ createdAt: -1 }).limit(20);
  const current = clockNow();
  res.json(rows.map((doc) => ({
    tr: doc.tr,
    mode: doc.mode,
    amountPaise: doc.amountPaise ?? null,
    status: doc.status === 'ACTIVE' && doc.expiresAt && current > doc.expiresAt ? 'EXPIRED' : doc.status,
    expiresAt: doc.expiresAt || null,
    usedAt: doc.usedAt || null,
    usedByTxnId: doc.usedByTxnId || null,
    createdAt: doc.createdAt,
  })));
});

// Owner can revoke an active QR code
qr.post('/qr/:tr/revoke', allow('upi'), async (req, res) => {
  const tr = str(req.params.tr, 'tr');
  const doc = await QrCode.findOneAndUpdate(
    { tr, payee: req.user.id, status: 'ACTIVE' },
    { $set: { status: 'REVOKED' } },
    { new: true },
  );
  if (!doc) throw new HttpError(404, 'Active QR code not found');
  res.json({ tr: doc.tr, status: doc.status });
});

// Authoritative server QR & payee verification — never trusts pn or mc from the QR payload
qr.post('/qr/verify', allow('upi'), async (req, res) => {
  await attempt(`qr-verify:${req.user.id}`, 60);
  const raw = typeof req.body.qrText === 'string' ? req.body.qrText : '';
  const parsed = parseUpiQrUri(raw);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, code: parsed.code });
  }

  const { pa, tr, sign, amountPaise: parsedAmountPaise } = parsed.data;
  const profile = await UpiProfile.findOne({ upiId: pa });
  if (!profile?.links.length) throw new HttpError(404, 'No PaySphere user found for this QR code');
  if (String(profile.customer) === req.user.id) {
    return res.status(400).json({ error: 'You cannot pay yourself', code: 'SELF_TRANSFER' });
  }
  const customer = await bankService.getCustomer(profile.customer);
  if (!customer) throw new HttpError(404, 'No PaySphere user found for this QR code');
  const account = await bankService.getAccountSummaryById(profile.links[0].account);
  if (!account || account.status !== 'active') {
    return res.status(409).json({ error: "Receiver's account is not active", code: 'ACCOUNT_INACTIVE' });
  }

  let qrVerified = false;
  let qrMode = 'LEGACY';
  let qrRef = null;
  let expiresAt = null;
  let finalAmountPaise = parsedAmountPaise;
  let amountLocked = parsedAmountPaise != null;

  if (tr) {
    const doc = await QrCode.findOne({ tr });
    if (!doc) {
      return res.status(400).json({ error: 'Unknown or tampered QR code', code: 'TAMPERED' });
    }
    if (doc.upiId.toLowerCase() !== pa) {
      return res.status(400).json({ error: 'QR code appears tampered (payee mismatch)', code: 'TAMPERED' });
    }
    if (doc.amountPaise != null && parsedAmountPaise !== doc.amountPaise) {
      return res.status(400).json({ error: 'QR code appears tampered (amount mismatch)', code: 'TAMPERED' });
    }
    if (!sign || !verifyQrSignature({ pa, amountPaise: doc.amountPaise ?? null, tr, mode: doc.mode }, sign) || sign.toLowerCase() !== doc.signature.toLowerCase()) {
      return res.status(400).json({ error: 'QR signature is invalid or tampered', code: 'TAMPERED' });
    }
    if (doc.status === 'REVOKED') {
      return res.status(410).json({ error: 'This QR code has been revoked', code: 'REVOKED' });
    }
    if (doc.status === 'USED') {
      return res.status(409).json({ error: 'This dynamic QR code has already been used', code: 'REUSED' });
    }
    const current = clockNow();
    if (doc.status === 'EXPIRED' || (doc.expiresAt && current > doc.expiresAt)) {
      if (doc.status === 'ACTIVE') {
        await QrCode.updateOne({ _id: doc._id, status: 'ACTIVE' }, { $set: { status: 'EXPIRED' } });
      }
      return res.status(410).json({ error: 'This QR code has expired', code: 'EXPIRED' });
    }
    qrVerified = true;
    qrMode = doc.mode;
    qrRef = doc.tr;
    expiresAt = doc.expiresAt || null;
    finalAmountPaise = doc.amountPaise ?? parsedAmountPaise;
    amountLocked = doc.amountPaise != null || parsedAmountPaise != null;
  } else if (sign) {
    return res.status(400).json({ error: 'Malformed signed QR code', code: 'TAMPERED' });
  }

  // Always compare untrusted QR claims against authoritative server records
  const spoofedFields = detectSpoofedQrClaims(parsed.data, customer);
  const payeeInfo = formatPayeeInfo(customer, profile, account);
  const [isFirstTimePayee, blockedByMe] = await Promise.all([
    isFirstTimePayeeFor(req.user.id, profile.customer),
    BlockedPayee.exists({ owner: req.user.id, blockedCustomer: profile.customer }),
  ]);
  res.json({
    verified: true,
    qrVerified,
    qrMode,
    qrRef,
    expiresAt,
    ...payeeInfo,
    isFirstTimePayee,
    blockedByMe: Boolean(blockedByMe),
    amountPaise: finalAmountPaise,
    amountLocked,
    spoofedFields,
    claimedName: spoofedFields.includes('name') ? parsed.data.pn : null,
    claimedMcc: spoofedFields.includes('mcc') ? parsed.data.mc : null,
  });
});
