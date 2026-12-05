import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { Customer, Account, Ledger } from './models.js';
import { sign, allow, str, HttpError } from './auth.js';
import { loginLimit } from './redis.js';
import { BANKS, newCard, newAccountNumber, ifscFor } from './lib.js';

export const bank = Router();

bank.get('/banks', (req, res) => res.json(BANKS));

bank.post('/register', async (req, res) => {
  const name = str(req.body.name, 'name');
  const mobile = str(req.body.mobile, 'mobile');
  const password = str(req.body.password, 'password');
  if (!/^\d{10}$/.test(mobile)) throw new HttpError(400, 'Mobile must be 10 digits');
  if (password.length < 8) throw new HttpError(400, 'Password needs 8 or more characters');
  const c = await Customer.create({ name, mobile, passwordHash: await bcrypt.hash(password, 10) });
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
  res.json(await Customer.findById(req.user.id).select('name mobile'));
});

bank.get('/accounts', allow('customer'), async (req, res) => {
  res.json(await Account.find({ customer: req.user.id }).select('-card.cvvHash'));
});

bank.get('/accounts/:id/statement', allow('customer'), async (req, res) => {
  const a = await Account.findOne({ _id: req.params.id, customer: req.user.id });
  if (!a) throw new HttpError(404, 'Account not found');
  res.json(await Ledger.find({ account: a.id }).sort({ createdAt: -1 }).limit(200));
});
