import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { UpiProfile, Payment, Notification, ScheduledPayment } from '../models/index.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import { attempt, checkSecretAttempt, failSecretAttempt, clearSecretAttempt } from '../middleware/rateLimit.js';
import { isValidPaise, isPin, isBillRef, BILLERS, demoBill } from '../utils/lib.js';
import { istMidnight } from '../utils/schedule.js';
import * as bankService from '../services/bankService.js';

export const pay = Router();
export const DAILY_LIMIT = 10_000_000; // Rs 1,00,000 in paise
const MAX_PENDING_SCHEDULED = 25;

export async function assertDailyLimit(payerId, amountPaise, session) {
  const [today] = await Payment.aggregate([
    { $match: { payer: new mongoose.Types.ObjectId(payerId), status: 'success', self: { $ne: true }, createdAt: { $gte: istMidnight() } } },
    { $group: { _id: null, total: { $sum: '$amountPaise' } } },
  ]).session(session);
  if ((today?.total ?? 0) + amountPaise > DAILY_LIMIT) throw new HttpError(409, 'Daily limit of Rs 1,00,000 exceeded');
}

// "to" is a UPI ID or a registered 10-digit mobile number
export async function findPayee(to, myId) {
  let profile;
  if (/^\d{10}$/.test(to)) {
    const c = await bankService.findCustomerByMobile(to);
    profile = c && (await UpiProfile.findOne({ customer: c.id }));
  } else {
    profile = await UpiProfile.findOne({ upiId: to.toLowerCase() });
  }
  if (!profile?.links.length) throw new HttpError(404, 'No PaySphere user found');
  if (String(profile.customer) === myId) throw new HttpError(400, 'You cannot pay yourself');
  const { name } = await bankService.getCustomer(profile.customer);
  return { profile, name };
}

pay.post('/lookup', allow('upi'), async (req, res) => {
  await attempt(`lookup:${req.user.id}`, 60);
  const { profile, name } = await findPayee(str(req.body.to, 'to'), req.user.id);
  res.json({ name, upiId: profile.upiId });
});

pay.get('/scheduled-payments', allow('upi'), async (req, res) => {
  const rows = await ScheduledPayment.find({ payer: req.user.id }).sort({ runAt: 1 }).limit(100);
  res.json(rows.map((p) => ({ id: p.id, payeeName: p.payeeName, payeeUpi: p.payeeUpi, amountPaise: p.amountPaise, note: p.note, runAt: p.runAt, status: p.status, reason: p.reason })));
});

pay.post('/scheduled-payments', allow('upi'), async (req, res) => {
  await attempt(`schedule:${req.user.id}`, 30);
  const accountId = str(req.body.accountId, 'accountId');
  const to = str(req.body.to, 'to');
  const runAt = new Date(req.body.runAt);
  if (!Number.isFinite(runAt.getTime()) || runAt.getTime() < Date.now() + 60_000 || runAt.getTime() > Date.now() + 366 * 86_400_000)
    throw new HttpError(400, 'Choose a date at least one minute from now and within one year');
  if (!isValidPaise(req.body.amountPaise)) throw new HttpError(400, 'Invalid amount');
  await checkPin(req.user.id, accountId, req.body.pin);
  const { profile, name } = await findPayee(to, req.user.id);
  const pendingCount = await ScheduledPayment.countDocuments({ payer: req.user.id, status: 'pending' });
  if (pendingCount >= MAX_PENDING_SCHEDULED) throw new HttpError(409, `You can have at most ${MAX_PENDING_SCHEDULED} pending scheduled payments`);
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 80) : '';
  const scheduled = await ScheduledPayment.create({
    payer: req.user.id, account: accountId, payee: profile.customer, payeeName: name,
    payeeUpi: profile.upiId, amountPaise: req.body.amountPaise, note, runAt,
  });
  res.status(201).json({ id: scheduled.id, runAt: scheduled.runAt });
});

pay.post('/scheduled-payments/:id/cancel', allow('upi'), async (req, res) => {
  const scheduled = await ScheduledPayment.findOneAndUpdate(
    { _id: req.params.id, payer: req.user.id, status: 'pending', runAt: { $gt: new Date() } },
    { $set: { status: 'cancelled' } }, { new: true },
  );
  if (!scheduled) throw new HttpError(409, 'This payment is no longer pending');
  res.json({ status: scheduled.status });
});

export async function checkPin(customerId, accountId, pin) {
  const mine = await UpiProfile.findOne({ customer: customerId });
  const link = mine?.links.find((l) => String(l.account) === accountId);
  if (!link) throw new HttpError(404, 'Account is not linked');
  await checkSecretAttempt('pin', customerId);
  if (!isPin(pin) || !(await bcrypt.compare(pin, link.pinHash))) {
    await failSecretAttempt('pin', customerId);
    throw new HttpError(400, 'Wrong UPI PIN');
  }
  await clearSecretAttempt('pin', customerId);
  return mine;
}

export const send = (res, p) =>
  res.json({ status: p.status, reason: p.reason, amountPaise: p.amountPaise, payeeName: p.payeeName, id: p.id });

// Moves the money and records the payment together, or records why it failed
export async function settle(res, record, moveMoney) {
  const key = { payer: record.payer, requestId: record.requestId };
  try {
    await mongoose.connection.transaction(async (session) => {
      await moveMoney(session);
      if (!record.self) await assertDailyLimit(record.payer, record.amountPaise, session);
      const [payment] = await Payment.create([{ ...record, status: 'success' }], { session });
      if (record.payee && !record.self) {
        await Notification.create([{
          user: record.payee, actor: record.payer, type: 'payment',
          title: 'Money received', body: `${record.payerName} sent you money`, payment: payment.id,
        }], { session });
      }
    });
  } catch (e) {
    if (e.code === 11000) return send(res, await Payment.findOne(key));
    if (!e.status) throw e;
    return send(res, await Payment.create({ ...record, status: 'failed', reason: e.message }));
  }
  send(res, await Payment.findOne(key));
}

pay.post('/pay', allow('upi'), async (req, res) => {
  const to = str(req.body.to, 'to');
  const accountId = str(req.body.accountId, 'accountId');
  const requestId = str(req.body.requestId, 'requestId');
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 60) : '';
  const { amountPaise, pin } = req.body;
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid amount');

  const mine = await checkPin(req.user.id, accountId, pin);

  const key = { payer: req.user.id, requestId };
  const earlier = await Payment.findOne(key);
  if (earlier) return send(res, earlier);

  const { profile: payee, name: payeeName } = await findPayee(to, req.user.id);
  const { name: payerName } = await bankService.getCustomer(req.user.id);
  const record = { ...key, payee: payee.customer, payerName, payeeName, payerUpi: mine.upiId, payeeUpi: payee.upiId, amountPaise, note };

  await settle(res, record, (session) => bankService.transfer({
    fromId: accountId, toId: payee.links[0].account, amountPaise,
    fromNote: `UPI to ${payeeName}`, toNote: `UPI from ${payerName}`,
  }, session));
});

pay.get('/billers', allow('upi'), (req, res) => res.json(BILLERS));

function billInput(body) {
  const type = str(body.type, 'type');
  const provider = str(body.provider, 'provider');
  const reference = str(body.reference, 'reference').toUpperCase();
  if (!isBillRef(type, reference)) throw new HttpError(400, 'Check the number you entered');
  if (!BILLERS[type].providers.includes(provider)) throw new HttpError(400, 'Choose a provider');
  return { type, provider, reference };
}

const paidThisMonth = (payer, provider, reference) => {
  const IST = 330 * 60_000;
  const now = new Date(Date.now() + IST);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - IST);
  return Payment.exists({ payer, payeeName: provider, note: reference, status: 'success', createdAt: { $gte: start } });
};

pay.post('/bill-fetch', allow('upi'), async (req, res) => {
  const { type, provider, reference } = billInput(req.body);
  if (BILLERS[type].mode !== 'bill') throw new HttpError(400, 'No bill to fetch for this service');
  const { name } = await bankService.getCustomer(req.user.id);
  res.json({ ...demoBill(provider, reference), name, paid: Boolean(await paidThisMonth(req.user.id, provider, reference)) });
});

pay.post('/bill', allow('upi'), async (req, res) => {
  const { type, provider, reference } = billInput(req.body);
  const accountId = str(req.body.accountId, 'accountId');
  const requestId = str(req.body.requestId, 'requestId');
  const { amountPaise, pin } = req.body;
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid amount');
  const { mode, plans } = BILLERS[type];
  if (mode === 'plan' && !plans.some((p) => p.amountPaise === amountPaise)) throw new HttpError(400, 'Choose a plan');
  if (mode === 'bill' && demoBill(provider, reference).amountPaise !== amountPaise) throw new HttpError(400, 'Amount does not match the bill');
  const mine = await checkPin(req.user.id, accountId, pin);

  const key = { payer: req.user.id, requestId };
  const earlier = await Payment.findOne(key);
  if (earlier) return send(res, earlier);
  if (mode === 'bill' && (await paidThisMonth(req.user.id, provider, reference))) throw new HttpError(409, 'This bill is already paid');

  const { name: payerName } = await bankService.getCustomer(req.user.id);
  const record = { ...key, payerName, payerUpi: mine.upiId, payeeName: provider, payeeUpi: '', amountPaise, note: reference };
  await settle(res, record, (session) =>
    bankService.debit({ fromId: accountId, amountPaise, note: `Bill: ${provider} ${reference}` }, session));
});

pay.get('/history', allow('upi'), async (req, res) => {
  const rows = await Payment.find({
    $or: [{ payer: req.user.id }, { payee: req.user.id, status: 'success' }],
  }).sort({ createdAt: -1 }).limit(100);
  res.json(rows.map((p) => {
    const sent = String(p.payer) === req.user.id;
    return {
      id: p.id, sent, self: Boolean(p.self), status: p.status, reason: p.reason, amountPaise: p.amountPaise, note: p.note, at: p.createdAt,
      name: sent ? p.payeeName : p.payerName, upiId: sent ? p.payeeUpi : p.payerUpi,
    };
  }));
});
