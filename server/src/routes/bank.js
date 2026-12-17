import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Customer, Account, Ledger, FixedDeposit } from '../models/index.js';
import { sign, allow, str, HttpError } from '../middleware/auth.js';
import { loginLimit } from '../middleware/rateLimit.js';
import { BANKS, newCard, newAccountNumber, ifscFor, isValidPaise } from '../utils/lib.js';

export const bank = Router();

bank.get('/banks', (req, res) => res.json(BANKS));

bank.post('/register', async (req, res) => {
  const name = str(req.body.name, 'name');
  const mobile = str(req.body.mobile, 'mobile');
  const email = str(req.body.email, 'email').toLowerCase();
  const password = str(req.body.password, 'password');
  if (!/^\d{10}$/.test(mobile)) throw new HttpError(400, 'Mobile must be 10 digits');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  if (password.length < 8) throw new HttpError(400, 'Password needs 8 or more characters');
  const c = await Customer.create({ name, mobile, email, passwordHash: await bcrypt.hash(password, 10) });
  res.status(201).json({ token: sign(c.id, 'customer') });
});

bank.post('/login', loginLimit, async (req, res) => {
  const c = await Customer.findOne({ mobile: str(req.body.mobile, 'mobile') });
  if (!c || !(await bcrypt.compare(str(req.body.password, 'password'), c.passwordHash)))
    throw new HttpError(401, 'Wrong mobile or password');
  res.json({ token: sign(c.id, 'customer') });
});

bank.post('/accounts', allow('customer'), async (req, res) => {
  const code = str(req.body.bankCode, 'bankCode');
  if (!BANKS.some((b) => b.code === code)) throw new HttpError(400, 'Unknown bank');
  const card = newCard();
  const a = await Account.create({
    customer: req.user.id, bankCode: code, ifsc: ifscFor(code),
    accountNumber: newAccountNumber(),
    card: { number: card.number, expiry: card.expiry, cvvHash: await bcrypt.hash(card.cvv, 10) },
  });
  // CVV is shown only this once
  res.status(201).json({ id: a.id, accountNumber: a.accountNumber, ifsc: a.ifsc, card });
});

bank.get('/me', allow('customer'), async (req, res) => {
  res.json(await Customer.findById(req.user.id).select('name mobile email'));
});

bank.post('/email', allow('customer'), async (req, res) => {
  const email = str(req.body.email, 'email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const customer = await Customer.findById(req.user.id);
  if (!customer) throw new HttpError(404, 'Customer not found');
  customer.email = email;
  await customer.save();
  res.json({ email: customer.email });
});

bank.get('/accounts', allow('customer'), async (req, res) => {
  res.json(await Account.find({ customer: req.user.id }).select('-card.cvvHash'));
});

bank.get('/accounts/:id/statement', allow('customer'), async (req, res) => {
  const a = await Account.findOne({ _id: req.params.id, customer: req.user.id });
  if (!a) throw new HttpError(404, 'Account not found');
  res.json(await Ledger.find({ account: a.id }).sort({ createdAt: -1 }).limit(200));
});

bank.get('/fds', allow('customer'), async (req, res) => {
  const rows = await FixedDeposit.find({ customer: req.user.id }).sort({ createdAt: -1 }).limit(100);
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
    const account = await Account.findOneAndUpdate(
      { _id: accountId, customer: req.user.id, status: 'active', balancePaise: { $gte: amountPaise } },
      { $inc: { balancePaise: -amountPaise } }, { session, new: true },
    );
    if (!account) throw new HttpError(409, 'Account not found, frozen or balance is too low');
    [fd] = await FixedDeposit.create([{
      customer: req.user.id, account: account.id, principalPaise: amountPaise, tenureMonths,
      interestRateBps: 600, maturityAt,
    }], { session });
    await Ledger.create([{ account: account.id, type: 'debit', amountPaise, balanceAfterPaise: account.balancePaise, note: `Demo FD opened (${tenureMonths} months)` }], { session });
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
    const account = await Account.findOneAndUpdate(
      { _id: fd.account, customer: req.user.id, status: 'active' },
      { $inc: { balancePaise: fd.principalPaise + interestPaise } }, { session, new: true },
    );
    if (!account) throw new HttpError(409, 'Linked account is not active');
    const closed = await FixedDeposit.findOneAndUpdate(
      { _id: fd.id, customer: req.user.id, status: 'active', maturityAt: { $lte: new Date() } },
      { $set: { status: 'closed', interestPaise, closedAt: new Date() } }, { session, new: true },
    );
    if (!closed) throw new HttpError(409, 'This FD was already closed');
    await Ledger.create([{ account: account.id, type: 'credit', amountPaise: fd.principalPaise + interestPaise, balanceAfterPaise: account.balancePaise, note: `Demo FD matured (principal + interest)` }], { session });
    result = { id: closed.id, principalPaise: fd.principalPaise, interestPaise, maturityAt: fd.maturityAt, status: closed.status };
  });
  res.json(result);
});
