import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Customer, Account, Ledger, FixedDeposit } from '../models/index.js';
import { sign, allow, str, HttpError, invalidateTokenVersion } from '../middleware/auth.js';
import { loginLimit, attempt } from '../middleware/rateLimit.js';
import { parseDob, isAdult, BANKS, newCard, newAccountNumber, ifscFor, isValidPaise } from '../utils/lib.js';
import { issueOtp, verifyOtp } from '../services/otp.js';
import { sendSecurityAlert } from '../services/email.js';
import { newTxnId } from '../utils/paymentStates.js';
import { invalidateUserContainer } from '../services/containers.js';
import * as bankService from '../services/bankService.js';

export const bank = Router();

bank.get('/banks', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
  res.json(BANKS);
});

bank.post('/register', async (req, res) => {
  await attempt(`register:${req.ip}`, 15);
  const name = str(req.body.name, 'name');
  const mobile = str(req.body.mobile, 'mobile');
  const email = str(req.body.email, 'email').toLowerCase();
  const password = str(req.body.password, 'password');
  const dob = parseDob(req.body.dob);
  if (!dob) throw new HttpError(400, 'Enter your date of birth');
  if (!isAdult(dob)) throw new HttpError(403, 'PaySphere is only for people aged 18 or older');
  if (!/^\d{10}$/.test(mobile)) throw new HttpError(400, 'Mobile must be 10 digits');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  if (password.length < 8) throw new HttpError(400, 'Password needs 8 or more characters');
  const c = await Customer.create({ name, mobile, email, dob, passwordHash: await bcrypt.hash(password, 10) });
  res.status(201).json({ token: sign(c.id, 'customer', c.tokenVersion) });
});

bank.post('/login', loginLimit, async (req, res) => {
  const c = await Customer.findOne({ mobile: str(req.body.mobile, 'mobile') });
  if (!c || !(await bcrypt.compare(str(req.body.password, 'password'), c.passwordHash)))
    throw new HttpError(401, 'Wrong mobile or password');
  res.json({ token: sign(c.id, 'customer', c.tokenVersion) });
});

bank.post('/logout-all', allow('customer'), async (req, res) => {
  await Customer.updateOne({ _id: req.user.id }, { $inc: { tokenVersion: 1, appPinVersion: 1 } });
  invalidateTokenVersion('customer', req.user.id);
  res.json({ ok: true });
});

bank.post('/accounts', allow('customer'), async (req, res) => {
  const code = str(req.body.bankCode, 'bankCode');
  if (!BANKS.some((b) => b.code === code)) throw new HttpError(400, 'Unknown bank');
  const rawType = typeof req.body.accountType === 'string' ? req.body.accountType.trim().toUpperCase() : 'SAVINGS';
  if (!['SAVINGS', 'CURRENT'].includes(rawType)) throw new HttpError(400, 'Choose SAVINGS or CURRENT account type');
  const card = newCard();
  const a = await Account.create({
    customer: req.user.id, bankCode: code, ifsc: ifscFor(code), accountType: rawType,
    accountNumber: newAccountNumber(),
    card: { number: card.number, expiry: card.expiry, cvvHash: await bcrypt.hash(card.cvv, 10) },
  });
  // CVV is shown only this once
  await invalidateUserContainer(req.user.id);
  res.status(201).json({ id: a.id, accountNumber: a.accountNumber, ifsc: a.ifsc, accountType: a.accountType, card });
});

async function loadBankMe(userId) {
  const c = await Customer.findById(userId).select('name mobile email dob').lean();
  return { name: c.name, mobile: c.mobile, email: c.email, hasDob: Boolean(c.dob) };
}

bank.get('/me', allow('customer'), async (req, res) => {
  res.json(await loadBankMe(req.user.id));
});

// Single round-trip bootstrap for the demo bank portal (1 auth lookup instead of 3)
bank.get('/bootstrap', allow('customer'), async (req, res) => {
  const [me, accounts, fds] = await Promise.all([
    loadBankMe(req.user.id),
    Account.find({ customer: req.user.id }).select('-card.cvvHash').lean(),
    FixedDeposit.find({ customer: req.user.id }).sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  res.json({ me, banks: BANKS, accounts, fds });
});

// Profiles made before the age rule have no date of birth. It can be added once, with the password.
bank.post('/dob', allow('customer'), async (req, res) => {
  const dob = parseDob(req.body.dob);
  if (!dob) throw new HttpError(400, 'Enter your date of birth');
  const password = str(req.body.password, 'password');
  await attempt(`dob-set:${req.user.id}`, 5);
  const c = await Customer.findById(req.user.id);
  if (!c) throw new HttpError(404, 'Customer not found');
  if (c.dob) throw new HttpError(409, 'Date of birth is already saved');
  if (!(await bcrypt.compare(password, c.passwordHash))) throw new HttpError(401, 'Wrong password');
  if (!isAdult(dob)) throw new HttpError(403, 'PaySphere is only for people aged 18 or older');
  c.dob = dob;
  await c.save();
  res.json({ ok: true });
});

bank.post('/email/otp', allow('customer'), async (req, res) => {
  const email = str(req.body.email, 'email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const password = str(req.body.password, 'password');
  await attempt(`email-change:${req.user.id}`, 5);
  const customer = await Customer.findById(req.user.id);
  if (!customer) throw new HttpError(404, 'Customer not found');
  if (!(await bcrypt.compare(password, customer.passwordHash))) throw new HttpError(401, 'Wrong password');
  if (customer.email === email) throw new HttpError(400, 'That is already your saved email');
  if (await Customer.exists({ email, _id: { $ne: req.user.id } })) throw new HttpError(409, 'Already exists');
  await issueOtp(email, { purpose: 'email-change' });
  res.json({ sent: true });
});

bank.post('/email', allow('customer'), async (req, res) => {
  const email = str(req.body.email, 'email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const password = str(req.body.password, 'password');
  const otp = str(req.body.otp, 'otp');
  await attempt(`email-change-try:${req.user.id}`, 10);
  const customer = await Customer.findById(req.user.id);
  if (!customer) throw new HttpError(404, 'Customer not found');
  // Changing the UPI OTP destination requires the bank password AND a code sent to the new inbox
  if (!(await bcrypt.compare(password, customer.passwordHash))) throw new HttpError(401, 'Wrong password');
  if (!/^\d{6}$/.test(otp) || !(await verifyOtp(email, otp, { purpose: 'email-change' })))
    throw new HttpError(401, 'Wrong or expired verification code');
  const previousEmail = customer.email;
  customer.email = email;
  customer.tokenVersion = (customer.tokenVersion ?? 0) + 1;
  customer.appPinVersion = (customer.appPinVersion ?? 0) + 1;
  await customer.save();
  invalidateTokenVersion('customer', req.user.id);
  if (previousEmail && previousEmail !== email) {
    await sendSecurityAlert({
      to: previousEmail,
      subject: 'Your PaySphere email was changed',
      text: `The email on your PaySphere demo bank profile was changed to ${email} and all other sessions were signed out.\nIf you did not make this change, reset your access immediately. (Demo app)`,
    });
  }
  await Promise.all([
    invalidateUserContainer(req.user.id, { email: previousEmail }),
    invalidateUserContainer(req.user.id, { email }),
  ]);
  res.json({ email: customer.email, token: sign(customer.id, 'customer', customer.tokenVersion) });
});

bank.get('/accounts', allow('customer'), async (req, res) => {
  res.json(await Account.find({ customer: req.user.id }).select('-card.cvvHash').lean());
});

bank.get('/accounts/:id/statement', allow('customer'), async (req, res) => {
  const a = await Account.findOne({ _id: req.params.id, customer: req.user.id }).select('_id').lean();
  if (!a) throw new HttpError(404, 'Account not found');
  res.json(await Ledger.find({ account: a._id }).sort({ createdAt: -1 }).limit(200).lean());
});

bank.get('/fds', allow('customer'), async (req, res) => {
  const rows = await FixedDeposit.find({ customer: req.user.id }).sort({ createdAt: -1 }).limit(100).lean();
  res.json(rows);
});

bank.post('/fds', allow('customer'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  const amountPaise = req.body.amountPaise;
  const tenureMonths = Number(req.body.tenureMonths);
  if (!isValidPaise(amountPaise) || amountPaise < 10_000) throw new HttpError(400, 'FD amount must be at least Rs 100');
  if (![3, 6, 12].includes(tenureMonths)) throw new HttpError(400, 'Choose a 3, 6 or 12 month term');
  const maturityAt = new Date();
  const monthDay = maturityAt.getDate();
  maturityAt.setDate(1); maturityAt.setMonth(maturityAt.getMonth() + tenureMonths);
  maturityAt.setDate(Math.min(monthDay, new Date(maturityAt.getFullYear(), maturityAt.getMonth() + 1, 0).getDate()));
  let fd;
  await mongoose.connection.transaction(async (session) => {
    const txnId = newTxnId();
    const { account } = await bankService.debit({
      fromId: accountId,
      customerId: req.user.id,
      amountPaise,
      note: `Demo FD opened (${tenureMonths} months)`,
      txnId,
      journalPurpose: 'FD_OPEN',
      counterSystemCode: 'FD_POOL',
    }, session);
    [fd] = await FixedDeposit.create([{
      customer: req.user.id, account: account.id, principalPaise: amountPaise, tenureMonths,
      interestRateBps: 600, maturityAt,
    }], { session });
  });
  res.status(201).json(fd);
});

bank.post('/fds/:id/close', allow('customer'), async (req, res) => {
  let result;
  await mongoose.connection.transaction(async (session) => {
    const fd = await FixedDeposit.findOne({ _id: req.params.id, customer: req.user.id, status: 'active' }).session(session);
    if (!fd) throw new HttpError(404, 'Active fixed deposit not found');
    if (fd.maturityAt > new Date()) throw new HttpError(409, 'This FD has not matured yet');
    const interestPaise = Math.floor(fd.principalPaise * fd.interestRateBps * fd.tenureMonths / (10_000 * 12));
    const closed = await FixedDeposit.findOneAndUpdate(
      { _id: fd.id, customer: req.user.id, status: 'active', maturityAt: { $lte: new Date() } },
      { $set: { status: 'closed', interestPaise, closedAt: new Date() } }, { session, returnDocument: 'after' },
    );
    if (!closed) throw new HttpError(409, 'This FD was already closed');
    await bankService.credit({
      toId: fd.account,
      amountPaise: fd.principalPaise + interestPaise,
      note: 'Demo FD matured (principal + interest)',
      txnId: `FDMAT-${closed.id}`,
      journalPurpose: 'FD_CLOSE',
      counterSystemCode: 'FD_POOL',
    }, session);
    result = { id: closed.id, principalPaise: fd.principalPaise, interestPaise, maturityAt: fd.maturityAt, status: closed.status };
  });
  res.json(result);
});
