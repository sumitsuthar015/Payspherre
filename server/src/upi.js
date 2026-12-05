import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { randomInt } from 'node:crypto';
import { UpiProfile } from './models.js';
import { sign, allow, str, HttpError } from './auth.js';
import { redis, attempt } from './redis.js';
import { digits, makeUpiId, isPin } from './lib.js';
import * as bankService from './bankService.js';

export const upi = Router();

// Demo OTP: returned to the screen instead of being sent by SMS
upi.post('/otp', async (req, res) => {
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
  const otp = str(req.body.otp, 'otp');
  await attempt(`otp-try:${mobile}`, 5);
  if ((await redis.get(`otp:${mobile}`)) !== otp) throw new HttpError(401, 'Wrong or expired OTP');
  await redis.del(`otp:${mobile}`);
  const customer = await bankService.findCustomerByMobile(mobile);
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
    accounts: accounts.sort((a, b) => rank(a) - rank(b)).map((a) => ({ ...a, linked: order.includes(a.id) })),
  });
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
