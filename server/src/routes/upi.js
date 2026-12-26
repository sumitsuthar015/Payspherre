import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { randomInt } from 'node:crypto';
import { UpiProfile, Mandate, Customer } from '../models/index.js';
import { sign, signLock, allow, str, HttpError, invalidateTokenVersion } from '../middleware/auth.js';
import { attempt, checkSecretAttempt, failSecretAttempt, clearSecretAttempt } from '../middleware/rateLimit.js';
import { makeUpiId, normalizeCustomUpiId, UPI_HANDLES, isPin, isValidPaise, isAdult } from '../utils/lib.js';
import * as bankService from '../services/bankService.js';
import { invalidateVpaCache } from '../services/switch/npciSwitch.js';
import { checkPin, findPayee, loadHistory } from './pay.js';
import { loadPeople, loadNotifications } from './more.js';
import { nextMandateDate } from '../utils/schedule.js';
import { issueOtp, verifyOtp, otpDeliveryReady, reserveOtpSlot, releaseOtpSlot } from '../services/otp.js';
import { sendSecurityAlert } from '../services/email.js';
import { memoizeTtl } from '../utils/cache.js';
import { invalidateUserContainer } from '../services/containers.js';

export const upi = Router();
const MAX_MANDATES_PER_USER = 20;

upi.post('/otp', async (req, res) => {
  const email = str(req.body.email, 'email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  await attempt(`otp-ip:${req.ip}`, 20);
  await attempt(`otp-send:${req.ip}:${email}`, 10);
  if (!otpDeliveryReady()) throw new HttpError(503, 'Email is not set up. Add the Brevo settings to server/.env');
  // Reserve cooldown and hourly quota before checking existence so 429s never reveal registered emails
  await reserveOtpSlot(email);
  const exists = Boolean(await bankService.findCustomerByEmail(email));
  if (exists) {
    try {
      await issueOtp(email, { skipLimits: true });
    } catch (error) {
      await releaseOtpSlot(email);
      throw error;
    }
  } else if (process.env.NODE_ENV === 'production') {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  res.json({ sent: true });
});

upi.post('/verify', async (req, res) => {
  const email = str(req.body.email, 'email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const otp = str(req.body.otp, 'otp');
  await attempt(`otp-try:${email}`, 10);
  if (!/^\d{6}$/.test(otp) || !(await verifyOtp(email, otp))) throw new HttpError(401, 'Wrong or expired OTP');
  const customer = await bankService.findCustomerByEmail(email);
  if (!customer) throw new HttpError(404, 'No demo bank profile for this email');
  // Single query loads dob + optional appPinHash + token/pin versions (eliminates duplicate findById)
  const lock = await Customer.findById(customer.id).select('+appPinHash dob appPinVersion tokenVersion');
  if (!lock?.dob) throw new HttpError(403, 'Add your date of birth on the demo bank page first (UPI is for 18+)');
  if (!isAdult(lock.dob)) throw new HttpError(403, 'UPI is only for people aged 18 or older');
  // A valid email OTP proves who the person is, so "forgot PIN" removes the old app PIN and signs out other sessions
  let pinReset = false;
  if (lock?.appPinHash && req.body.resetPin === true) {
    lock.appPinHash = undefined;
    lock.appPinVersion = (lock.appPinVersion ?? 0) + 1;
    lock.tokenVersion = (lock.tokenVersion ?? 0) + 1;
    await lock.save();
    invalidateTokenVersion('customer', customer.id);
    pinReset = true;
    await sendSecurityAlert({
      to: email,
      subject: 'Your PaySphere app lock PIN was removed',
      text: 'Your PaySphere 4-digit app lock PIN was removed using an email OTP and all earlier sessions were signed out.\nIf this was not you, secure your email account immediately. (Demo app)',
    });
  }
  res.json({
    token: sign(customer.id, 'upi', lock?.tokenVersion ?? 0),
    ...(lock?.appPinHash && { lockToken: signLock(customer.id, lock.appPinVersion) }),
    ...(pinReset && { pinReset }),
  });
});

upi.post('/logout-all', allow('upi'), async (req, res) => {
  await Customer.updateOne({ _id: req.user.id }, { $inc: { tokenVersion: 1, appPinVersion: 1 } });
  invalidateTokenVersion('customer', req.user.id);
  res.json({ ok: true });
});

async function loadMe(userId) {
  const [customer, profile, accounts, hasPin] = await Promise.all([
    bankService.getCustomer(userId),
    UpiProfile.findOne({ customer: userId }).lean(),
    bankService.listAccounts(userId),
    Customer.exists({ _id: userId, appPinHash: { $exists: true, $ne: null } }),
  ]);
  // Same order as the links, so the first one shown is the one that receives money
  const order = profile?.links.map((l) => String(l.account)) ?? [];
  const rank = (a) => (order.includes(a.id) ? order.indexOf(a.id) : order.length);
  return {
    name: customer.name,
    mobile: customer.mobile,
    appPinSet: Boolean(hasPin),
    upiId: profile?.upiId ?? null,
    aliases: profile?.aliases ?? [],
    phoneMapperEnabled: profile?.phoneMapperEnabled !== false,
    handles: UPI_HANDLES,
    merchant: customer.isMerchant ? { category: customer.merchantCategory, description: customer.merchantDescription } : null,
    accounts: accounts.sort((a, b) => rank(a) - rank(b)).map((a) => ({ ...a, linked: order.includes(a.id) })),
  };
}

export function loadMerchants() {
  // Merchant directory rarely changes; cache for 60s and invalidate on manager updates
  return memoizeTtl('merchants', 60_000, async () => {
    const merchants = await Customer.find({ isMerchant: true })
      .select('name merchantCategory merchantDescription merchantCode merchantVerified')
      .sort({ name: 1 })
      .limit(100)
      .lean();
    const ids = merchants.map((merchant) => merchant._id);
    const profiles = ids.length ? await UpiProfile.find({ customer: { $in: ids } }).select('customer upiId').lean() : [];
    const upiById = new Map(profiles.map((profile) => [String(profile.customer), profile.upiId]));
    return merchants
      .map((merchant) => {
        const upiId = upiById.get(String(merchant._id));
        return upiId && {
          name: merchant.name,
          upiId,
          category: merchant.merchantCategory,
          description: merchant.merchantDescription,
          mcc: merchant.merchantCode || null,
          verifiedMerchant: Boolean(merchant.merchantVerified),
        };
      })
      .filter(Boolean);
  });
}

// Single round-trip bootstrap: 1 auth check instead of 5 parallel TLS+DB auth lookups
upi.get('/bootstrap', allow('upi'), async (req, res) => {
  const [me, history, people, notifications, merchants] = await Promise.all([
    loadMe(req.user.id),
    loadHistory(req.user.id),
    loadPeople(req.user.id),
    loadNotifications(req.user.id),
    loadMerchants(),
  ]);
  res.json({ me, history, people, notifications, merchants });
});

upi.get('/me', allow('upi'), async (req, res) => {
  res.json(await loadMe(req.user.id));
});

upi.get('/merchants', allow('upi'), async (_req, res) => {
  res.json(await loadMerchants());
});

// Linking again with correct card details resets the PIN
upi.post('/link', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const last6 = str(req.body.last6, 'last6');
  const expiry = str(req.body.expiry, 'expiry');
  const { pin } = req.body;
  if (!isPin(pin)) throw new HttpError(400, 'UPI PIN must be 6 digits');
  await checkSecretAttempt('card', req.user.id);
  if (!(await bankService.verifyCard(req.user.id, accountId, last6, expiry))) {
    await failSecretAttempt('card', req.user.id);
    throw new HttpError(400, 'Card details do not match an active account');
  }
  await clearSecretAttempt('card', req.user.id);

  const customer = await bankService.getCustomer(req.user.id);
  const profile = (await UpiProfile.findOne({ customer: req.user.id })) ?? new UpiProfile({
    customer: req.user.id,
    // Keep generated IDs unique even when many customers share a first name
    // and the same last four mobile digits.
    upiId: makeUpiId(customer.name.split(' ')[0], customer.mobile.slice(-4) + randomInt(100_000, 1_000_000)),
  });
  const pinHash = await bcrypt.hash(pin, 10);
  const link = profile.links.find((l) => String(l.account) === accountId);
  if (link) link.pinHash = pinHash;
  else profile.links.push({ account: accountId, pinHash });
  await profile.save();
  await invalidateUserContainer(req.user.id);
  res.json({ upiId: profile.upiId });
});

upi.post('/pin/change', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const { currentPin, newPin } = req.body;
  if (!isPin(newPin)) throw new HttpError(400, 'New UPI PIN must be 6 digits');
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  const link = profile?.links.find((item) => String(item.account) === accountId);
  if (!link) throw new HttpError(404, 'Account is not linked');
  await checkSecretAttempt('pin', req.user.id);
  if (!isPin(currentPin) || !(await bcrypt.compare(currentPin, link.pinHash))) {
    await failSecretAttempt('pin', req.user.id);
    throw new HttpError(400, 'Current UPI PIN is incorrect');
  }
  if (await bcrypt.compare(newPin, link.pinHash)) throw new HttpError(400, 'Choose a different PIN');
  link.pinHash = await bcrypt.hash(newPin, 10);
  await profile.save();
  await clearSecretAttempt('pin', req.user.id);
  res.json({ ok: true });
});

upi.post('/pin/reset', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const last6 = str(req.body.last6, 'last6');
  const expiry = str(req.body.expiry, 'expiry');
  const { newPin } = req.body;
  if (!isPin(newPin)) throw new HttpError(400, 'New UPI PIN must be 6 digits');
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  const link = profile?.links.find((item) => String(item.account) === accountId);
  if (!link) throw new HttpError(404, 'Account is not linked');
  await checkSecretAttempt('card', req.user.id);
  if (!(await bankService.verifyCard(req.user.id, accountId, last6, expiry))) {
    await failSecretAttempt('card', req.user.id);
    throw new HttpError(400, 'Card details do not match an active account');
  }
  link.pinHash = await bcrypt.hash(newPin, 10);
  await profile.save();
  await clearSecretAttempt('card', req.user.id);
  res.json({ ok: true });
});

upi.get('/mandates', allow('upi'), async (req, res) => {
  const [rows, accounts] = await Promise.all([
    Mandate.find({ owner: req.user.id }).sort({ createdAt: -1 }).limit(100),
    bankService.listAccounts(req.user.id),
  ]);
  const byId = new Map(accounts.map((account) => [account.id, account]));
  res.json(rows.map((m) => ({
    id: m.id, payeeName: m.payeeName, payeeUpi: m.payeeUpi, amountPaise: m.amountPaise,
    note: m.note, dayOfMonth: m.dayOfMonth, nextRunAt: m.nextRunAt, status: m.status,
    account: byId.get(String(m.account))?.bankName || 'Bank account',
    last4: byId.get(String(m.account))?.last4 || '',
  })));
});

upi.post('/mandates', allow('upi'), async (req, res) => {
  await attempt(`mandate-create:${req.user.id}`, 20);
  const accountId = str(req.body.accountId, 'accountId');
  const to = str(req.body.to, 'to');
  const dayOfMonth = Number(req.body.dayOfMonth);
  if (!isValidPaise(req.body.amountPaise)) throw new HttpError(400, 'Invalid monthly amount');
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) throw new HttpError(400, 'Choose a day from 1 to 28');
  await checkPin(req.user.id, accountId, req.body.pin);
  if (req.body.consent !== true) throw new HttpError(400, 'Confirm the monthly mandate authorization');
  const { profile: payee, name } = await findPayee(to, req.user.id);
  const existingCount = await Mandate.countDocuments({ owner: req.user.id, status: { $in: ['active', 'paused'] } });
  if (existingCount >= MAX_MANDATES_PER_USER) throw new HttpError(409, `You can have at most ${MAX_MANDATES_PER_USER} active or paused mandates`);
  const note = typeof req.body.note === 'string' && req.body.note.trim() ? req.body.note.trim().slice(0, 80) : 'Monthly payment';
  const mandate = await Mandate.create({
    owner: req.user.id, account: accountId, payee: payee.customer, payeeName: name, payeeUpi: payee.upiId,
    amountPaise: req.body.amountPaise, note, dayOfMonth, nextRunAt: nextMandateDate(new Date(), dayOfMonth),
  });
  res.status(201).json({ id: mandate.id });
});

upi.post('/mandates/:id/status', allow('upi'), async (req, res) => {
  const action = str(req.body.action, 'action');
  if (!['pause', 'resume', 'cancel'].includes(action)) throw new HttpError(400, 'Choose pause, resume or cancel');
  const mandate = await Mandate.findOne({ _id: req.params.id, owner: req.user.id });
  if (!mandate || mandate.status === 'cancelled') throw new HttpError(404, 'Mandate not found or already cancelled');
  if (action === 'pause') mandate.status = 'paused';
  if (action === 'resume') {
    mandate.status = 'active';
    if (mandate.nextRunAt <= new Date()) mandate.nextRunAt = nextMandateDate(new Date(), mandate.dayOfMonth);
  }
  if (action === 'cancel') mandate.status = 'cancelled';
  await mandate.save();
  res.json({ status: mandate.status, nextRunAt: mandate.nextRunAt });
});

upi.post('/balance', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  const link = profile?.links.find((l) => String(l.account) === accountId);
  if (!link) throw new HttpError(404, 'Account is not linked');
  await checkSecretAttempt('pin', req.user.id);
  if (!isPin(req.body.pin) || !(await bcrypt.compare(req.body.pin, link.pinHash))) {
    await failSecretAttempt('pin', req.user.id);
    throw new HttpError(400, 'Wrong UPI PIN');
  }
  await clearSecretAttempt('pin', req.user.id);
  res.json({ balancePaise: await bankService.getBalance(req.user.id, accountId) });
});

// The first link is the primary account: it receives money and cashback
upi.post('/primary', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  const chosen = profile?.links.find((l) => String(l.account) === accountId);
  if (!chosen) throw new HttpError(404, 'Account is not linked');
  profile.links = [chosen, ...profile.links.filter((l) => String(l.account) !== accountId)];
  await profile.save();
  await invalidateUserContainer(req.user.id);
  res.json({ ok: true });
});

const MAX_SECONDARY_ALIASES = 5;

upi.post('/aliases', allow('upi'), async (req, res) => {
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  if (!profile) throw new HttpError(404, 'Link a bank account first');
  const currentAliases = profile.aliases || [];
  if (currentAliases.length >= MAX_SECONDARY_ALIASES) {
    throw new HttpError(409, `You can add at most ${MAX_SECONDARY_ALIASES} extra UPI IDs`);
  }
  const normalized = normalizeCustomUpiId(req.body.alias, req.body.handle);
  if (!normalized.ok) throw new HttpError(400, normalized.error);
  const { upiId } = normalized;
  if (profile.upiId === upiId || currentAliases.includes(upiId)) {
    throw new HttpError(409, 'You already own this UPI ID');
  }
  const taken = await UpiProfile.exists({ $or: [{ upiId }, { aliases: { $eq: upiId, $type: 'string' } }] });
  if (taken) throw new HttpError(409, 'This UPI ID is already taken');
  try {
    const updated = await UpiProfile.findOneAndUpdate(
      { _id: profile._id, $expr: { $lt: [{ $size: { $ifNull: ['$aliases', []] } }, MAX_SECONDARY_ALIASES] } },
      { $addToSet: { aliases: upiId } },
      { returnDocument: 'after' },
    ).select('upiId aliases').lean();
    if (!updated) throw new HttpError(409, `You can add at most ${MAX_SECONDARY_ALIASES} extra UPI IDs`);
    invalidateVpaCache();
    await invalidateUserContainer(req.user.id);
    res.status(201).json({ upiId: updated.upiId, added: upiId, aliases: updated.aliases || [] });
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'This UPI ID is already taken');
    throw err;
  }
});

upi.delete('/aliases/:alias', allow('upi'), async (req, res) => {
  const alias = str(req.params.alias, 'alias').toLowerCase();
  const profile = await UpiProfile.findOne({ customer: req.user.id }).select('upiId aliases');
  if (!profile) throw new HttpError(404, 'Link a bank account first');
  if (profile.upiId === alias) {
    throw new HttpError(400, 'Primary UPI ID cannot be removed. Set another alias as primary first.');
  }
  if (!(profile.aliases || []).includes(alias)) throw new HttpError(404, 'UPI alias not found');
  const updated = await UpiProfile.findOneAndUpdate(
    { _id: profile._id },
    { $pull: { aliases: alias } },
    { returnDocument: 'after' },
  ).select('upiId aliases').lean();
  invalidateVpaCache();
  await invalidateUserContainer(req.user.id);
  res.json({ upiId: updated.upiId, aliases: updated.aliases || [] });
});

upi.post('/aliases/primary', allow('upi'), async (req, res) => {
  const alias = str(req.body.alias, 'alias').toLowerCase();
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  if (!profile) throw new HttpError(404, 'Link a bank account first');
  if (profile.upiId === alias) {
    return res.json({ upiId: profile.upiId, aliases: profile.aliases || [] });
  }
  if (!(profile.aliases || []).includes(alias)) throw new HttpError(404, 'UPI alias not found');
  const prevPrimary = profile.upiId;
  profile.upiId = alias;
  profile.aliases = [prevPrimary, ...profile.aliases.filter((a) => a !== alias)];
  try {
    await profile.save();
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'This UPI ID is already taken');
    throw err;
  }
  invalidateVpaCache();
  await invalidateUserContainer(req.user.id);
  res.json({ upiId: profile.upiId, aliases: profile.aliases || [] });
});

upi.post('/phone-mapper', allow('upi'), async (req, res) => {
  if (typeof req.body.enabled !== 'boolean') {
    throw new HttpError(400, 'Specify whether mobile number payments should be enabled');
  }
  const updated = await UpiProfile.findOneAndUpdate(
    { customer: req.user.id },
    { $set: { phoneMapperEnabled: req.body.enabled } },
    { returnDocument: 'after' },
  ).select('phoneMapperEnabled').lean();
  if (!updated) throw new HttpError(404, 'Link a bank account first');
  invalidateVpaCache();
  await invalidateUserContainer(req.user.id);
  res.json({ phoneMapperEnabled: updated.phoneMapperEnabled !== false });
});
