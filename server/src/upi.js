import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { randomInt } from 'node:crypto';
import { UpiProfile, Mandate, Customer } from './models.js';
import { sign, allow, str, HttpError } from './auth.js';
import { redis, attempt } from './redis.js';
import { digits, makeUpiId, isPin, isValidPaise } from './lib.js';
import * as bankService from './bankService.js';
import { checkPin, findPayee } from './pay.js';
import { nextMandateDate } from './schedule.js';
import { firebaseAuth } from './firebase.js';

export const upi = Router();

const demoOtpAllowed = () => process.env.NODE_ENV !== 'production' && process.env.ALLOW_DEMO_OTP === 'true';

// Visible demo codes are opt-in for local development only.
upi.post('/otp', async (req, res) => {
  if (!demoOtpAllowed()) throw new HttpError(503, 'Demo OTP is disabled. Configure Firebase Phone Auth to sign in.');
  const mobile = str(req.body.mobile, 'mobile');
  await attempt(`otp-send:${req.ip}:${mobile.slice(0, 15)}`, 10);
  if (!(await bankService.findCustomerByMobile(mobile)))
    throw new HttpError(404, 'No demo bank profile for this mobile. Register at the bank first');
  const otp = digits(6);
  await redis.set(`otp:${mobile}`, otp, { EX: 300 });
  await redis.del(`otp-try:${mobile}`);
  res.json({ demoOtp: otp });
});

upi.post('/verify', async (req, res) => {
  const mobile = str(req.body.mobile, 'mobile');
  if (!/^\d{10}$/.test(mobile)) throw new HttpError(400, 'Mobile must be 10 digits');
  if (typeof req.body.firebaseIdToken === 'string' && req.body.firebaseIdToken) {
    let decoded;
    try { decoded = await firebaseAuth().verifyIdToken(req.body.firebaseIdToken); }
    catch (error) {
      if (error.status) throw error;
      throw new HttpError(401, 'Firebase phone verification failed');
    }
    if (decoded.firebase?.sign_in_provider !== 'phone' || decoded.phone_number !== `+91${mobile}`)
      throw new HttpError(401, 'Verified phone does not match');
  } else {
    if (!demoOtpAllowed()) throw new HttpError(401, 'Use Firebase phone verification');
    const otp = str(req.body.otp, 'otp');
    await attempt(`otp-try:${mobile}`, 5);
    if ((await redis.get(`otp:${mobile}`)) !== otp) throw new HttpError(401, 'Wrong or expired OTP');
    await redis.del(`otp:${mobile}`);
  }
  const customer = await bankService.findCustomerByMobile(mobile);
  if (!customer) throw new HttpError(404, 'No demo bank profile for this mobile');
  res.json({ token: sign(customer.id, 'upi') });
});

upi.get('/me', allow('upi'), async (req, res) => {
  const customer = await bankService.getCustomer(req.user.id);
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  // Same order as the links, so the first one shown is the one that receives money
  const order = profile?.links.map((l) => String(l.account)) ?? [];
  const rank = (a) => (order.includes(a.id) ? order.indexOf(a.id) : order.length);
  const accounts = await bankService.listAccounts(req.user.id);
  res.json({
    name: customer.name,
    mobile: customer.mobile,
    upiId: profile?.upiId ?? null,
    merchant: customer.isMerchant ? { category: customer.merchantCategory, description: customer.merchantDescription } : null,
    accounts: accounts.sort((a, b) => rank(a) - rank(b)).map((a) => ({ ...a, linked: order.includes(a.id) })),
  });
});

upi.get('/merchants', allow('upi'), async (_req, res) => {
  const merchants = await Customer.find({ isMerchant: true }).select('name merchantCategory merchantDescription').sort({ name: 1 }).limit(100);
  const rows = await Promise.all(merchants.map(async (merchant) => {
    const profile = await UpiProfile.findOne({ customer: merchant.id }).select('upiId');
    return profile && { name: merchant.name, upiId: profile.upiId, category: merchant.merchantCategory, description: merchant.merchantDescription };
  }));
  res.json(rows.filter(Boolean));
});

// Linking again with correct card details resets the PIN
upi.post('/link', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const last6 = str(req.body.last6, 'last6');
  const expiry = str(req.body.expiry, 'expiry');
  const { pin } = req.body;
  if (!isPin(pin)) throw new HttpError(400, 'UPI PIN must be 6 digits');
  await attempt(`card-try:${req.user.id}`, 5);
  if (!(await bankService.verifyCard(req.user.id, accountId, last6, expiry)))
    throw new HttpError(400, 'Card details do not match an active account');
  await redis.del(`card-try:${req.user.id}`);

  const customer = await bankService.getCustomer(req.user.id);
  const profile = (await UpiProfile.findOne({ customer: req.user.id })) ?? new UpiProfile({
    customer: req.user.id,
    upiId: makeUpiId(customer.name.split(' ')[0], customer.mobile.slice(-4) + randomInt(10, 100)),
  });
  const pinHash = await bcrypt.hash(pin, 10);
  const link = profile.links.find((l) => String(l.account) === accountId);
  if (link) link.pinHash = pinHash;
  else profile.links.push({ account: accountId, pinHash });
  await profile.save();
  res.json({ upiId: profile.upiId });
});

upi.post('/pin/change', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const { currentPin, newPin } = req.body;
  if (!isPin(newPin)) throw new HttpError(400, 'New UPI PIN must be 6 digits');
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  const link = profile?.links.find((item) => String(item.account) === accountId);
  if (!link) throw new HttpError(404, 'Account is not linked');
  await attempt(`pin-try:${req.user.id}`, 5);
  if (!isPin(currentPin) || !(await bcrypt.compare(currentPin, link.pinHash))) throw new HttpError(400, 'Current UPI PIN is incorrect');
  if (await bcrypt.compare(newPin, link.pinHash)) throw new HttpError(400, 'Choose a different PIN');
  link.pinHash = await bcrypt.hash(newPin, 10);
  await profile.save();
  await redis.del(`pin-try:${req.user.id}`);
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
  await attempt(`card-try:${req.user.id}`, 5);
  if (!(await bankService.verifyCard(req.user.id, accountId, last6, expiry))) throw new HttpError(400, 'Card details do not match an active account');
  link.pinHash = await bcrypt.hash(newPin, 10);
  await profile.save();
  await redis.del(`card-try:${req.user.id}`);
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
  await attempt(`pin-try:${req.user.id}`, 5);
  if (!isPin(req.body.pin) || !(await bcrypt.compare(req.body.pin, link.pinHash)))
    throw new HttpError(400, 'Wrong UPI PIN');
  await redis.del(`pin-try:${req.user.id}`);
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
  res.json({ ok: true });
});
