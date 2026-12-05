import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Staff, Account, Ledger, DepositRequest } from './models.js';
import { sign, allow, str, HttpError } from './auth.js';
import { loginLimit } from './redis.js';
import { isValidPaise } from './lib.js';

export const admin = Router();

admin.post('/login', loginLimit, async (req, res) => {
  const s = await Staff.findOne({ username: str(req.body.username, 'username') });
  if (!s || !(await bcrypt.compare(str(req.body.password, 'password'), s.passwordHash)))
    throw new HttpError(401, 'Wrong username or password');
  res.json({ token: sign(s.id, s.role), role: s.role });
});

admin.get('/accounts', allow('employee', 'manager'), async (req, res) => {
  res.json(await Account.find().select('-card').populate('customer', 'name mobile'));
});

admin.get('/accounts/:id/statement', allow('employee', 'manager'), async (req, res) => {
  res.json(await Ledger.find({ account: req.params.id }).sort({ createdAt: -1 }).limit(200));
});

// Employee asks for a deposit
admin.post('/deposits', allow('employee'), async (req, res) => {
  const { amountPaise } = req.body;
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid amount');
  const a = await Account.findOne({ accountNumber: str(req.body.accountNumber, 'accountNumber') });
  if (!a) throw new HttpError(404, 'Account not found');
  res.status(201).json(await DepositRequest.create({ account: a.id, amountPaise, requestedBy: req.user.id }));
});

admin.get('/deposits', allow('employee', 'manager'), async (req, res) => {
  res.json(await DepositRequest.find().sort({ createdAt: -1 }).populate('account', 'accountNumber bankCode'));
});

// Manager approves: status, balance and ledger change together or not at all
admin.post('/deposits/:id/approve', allow('manager'), async (req, res) => {
  await mongoose.connection.transaction(async (session) => {
    const d = await DepositRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { status: 'approved', decidedBy: req.user.id },
      { session, new: true });
    if (!d) throw new HttpError(409, 'Request is not pending');
    const a = await Account.findOneAndUpdate(
      { _id: d.account, status: 'active' },
      { $inc: { balancePaise: d.amountPaise } },
      { session, new: true });
    if (!a) throw new HttpError(409, 'Account is not active');
    await Ledger.create([{ account: a.id, type: 'credit', amountPaise: d.amountPaise,
      balanceAfterPaise: a.balancePaise, note: 'Bank deposit' }], { session });
  });
  res.json({ ok: true });
});

admin.post('/deposits/:id/reject', allow('manager'), async (req, res) => {
  const d = await DepositRequest.findOneAndUpdate(
    { _id: req.params.id, status: 'pending' }, { status: 'rejected', decidedBy: req.user.id });
  if (!d) throw new HttpError(409, 'Request is not pending');
  res.json({ ok: true });
});

admin.post('/accounts/:id/status', allow('manager'), async (req, res) => {
  const status = str(req.body.status, 'status');
  if (!['active', 'frozen'].includes(status)) throw new HttpError(400, 'Invalid status');
  const a = await Account.findByIdAndUpdate(req.params.id, { status });
  if (!a) throw new HttpError(404, 'Account not found');
  res.json({ ok: true });
});
