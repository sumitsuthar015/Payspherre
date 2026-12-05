// Self transfer, pay to bank account, statement, people and messages
import { Router } from 'express';
import { UpiProfile, Payment, Message } from './models.js';
import { allow, str, HttpError } from './auth.js';
import { attempt } from './redis.js';
import { isValidPaise } from './lib.js';
import { checkPin, send, settle } from './pay.js';
import * as bankService from './bankService.js';

export const more = Router();

function transferInput(body) {
  const accountId = str(body.accountId, 'accountId');
  const requestId = str(body.requestId, 'requestId');
  if (!isValidPaise(body.amountPaise)) throw new HttpError(400, 'Invalid amount');
  return { accountId, requestId, amountPaise: body.amountPaise, pin: body.pin };
}

more.post('/self', allow('upi'), async (req, res) => {
  const { accountId, requestId, amountPaise, pin } = transferInput(req.body);
  const toAccountId = str(req.body.toAccountId, 'toAccountId');
  if (toAccountId === accountId) throw new HttpError(400, 'Choose two different accounts');
  const mine = await checkPin(req.user.id, accountId, pin);
  if (!mine.links.some((l) => String(l.account) === toAccountId)) throw new HttpError(404, 'Account is not linked');

  const key = { payer: req.user.id, requestId };
  const earlier = await Payment.findOne(key);
  if (earlier) return send(res, earlier);

  const to = (await bankService.listAccounts(req.user.id)).find((a) => a.id === toAccountId);
  const { name } = await bankService.getCustomer(req.user.id);
  const label = `Own account ${to.bankCode} •• ${to.last4}`;
  const record = { ...key, payee: req.user.id, self: true, payerName: name, payeeName: label, payerUpi: mine.upiId, payeeUpi: '', amountPaise };
  await settle(res, record, (session) => bankService.transfer({
    fromId: accountId, toId: toAccountId, amountPaise, fromNote: `Self transfer to ${label}`, toNote: 'Self transfer received',
  }, session));
});

async function findBankPayee(body, myId) {
  const accountNumber = str(body.accountNumber, 'accountNumber');
  const ifsc = str(body.ifsc, 'ifsc').toUpperCase();
  await attempt(`bank-lookup:${myId}`, 30);
  const account = await bankService.findAccount(accountNumber, ifsc);
  if (!account) throw new HttpError(404, 'No active account with this number and IFSC');
  if (account.customerId === myId) throw new HttpError(400, 'This is your own account. Use To self');
  const { name } = await bankService.getCustomer(account.customerId);
  return { ...account, name, last4: accountNumber.slice(-4) };
}

more.post('/bank-lookup', allow('upi'), async (req, res) => {
  const { name } = await findBankPayee(req.body, req.user.id);
  res.json({ name });
});

more.post('/bank-pay', allow('upi'), async (req, res) => {
  const { accountId, requestId, amountPaise, pin } = transferInput(req.body);
  const mine = await checkPin(req.user.id, accountId, pin);

  const key = { payer: req.user.id, requestId };
  const earlier = await Payment.findOne(key);
  if (earlier) return send(res, earlier);

  const payee = await findBankPayee(req.body, req.user.id);
  const { name } = await bankService.getCustomer(req.user.id);
  const record = { ...key, payee: payee.customerId, payerName: name, payeeName: payee.name, payerUpi: mine.upiId, payeeUpi: '', amountPaise, note: `A/C •• ${payee.last4}` };
  await settle(res, record, (session) => bankService.transfer({
    fromId: accountId, toId: payee.id, amountPaise, fromNote: `Bank transfer to ${payee.name}`, toNote: `Bank transfer from ${name}`,
  }, session));
});

// The statement is private, so it needs the UPI PIN
more.post('/statement', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  await checkPin(req.user.id, accountId, req.body.pin);
  res.json(await bankService.getStatement(req.user.id, accountId));
});

// Everyone this user has paid, been paid by or chatted with, latest first
more.get('/people', allow('upi'), async (req, res) => {
  const me = req.user.id;
  const [payments, messages] = await Promise.all([
    Payment.find({ status: 'success', self: { $ne: true }, payee: { $exists: true }, $or: [{ payer: me }, { payee: me }] }).sort({ createdAt: -1 }).limit(100),
    Message.find({ $or: [{ from: me }, { to: me }] }).sort({ createdAt: -1 }).limit(100),
  ]);
  const contacts = [
    ...payments.map((p) => ({ id: String(String(p.payer) === me ? p.payee : p.payer), at: p.createdAt })),
    ...messages.map((m) => ({ id: String(String(m.from) === me ? m.to : m.from), at: m.createdAt })),
  ].sort((a, b) => b.at - a.at);
  const people = [];
  for (const id of new Set(contacts.map((c) => c.id))) {
    const profile = await UpiProfile.findOne({ customer: id });
    if (profile) people.push({ upiId: profile.upiId, name: (await bankService.getCustomer(id)).name });
    if (people.length === 8) break;
  }
  res.json(people);
});

async function findPeer(upiId, myId) {
  const profile = await UpiProfile.findOne({ upiId: upiId.toLowerCase() });
  if (!profile || String(profile.customer) === myId) throw new HttpError(404, 'Person not found');
  return String(profile.customer);
}

more.get('/chat/:upiId', allow('upi'), async (req, res) => {
  const me = req.user.id;
  const peer = await findPeer(req.params.upiId, me);
  const [messages, payments] = await Promise.all([
    Message.find({ $or: [{ from: me, to: peer }, { from: peer, to: me }] }).sort({ createdAt: -1 }).limit(50),
    Payment.find({ status: 'success', $or: [{ payer: me, payee: peer }, { payer: peer, payee: me }] }).sort({ createdAt: -1 }).limit(50),
  ]);
  res.json([
    ...messages.map((m) => ({ id: m.id, at: m.createdAt, mine: String(m.from) === me, text: m.text })),
    ...payments.map((p) => ({ id: p.id, at: p.createdAt, mine: String(p.payer) === me, amountPaise: p.amountPaise })),
  ].sort((a, b) => a.at - b.at));
});

more.post('/chat/:upiId', allow('upi'), async (req, res) => {
  const text = str(req.body.text, 'text').slice(0, 300);
  const peer = await findPeer(req.params.upiId, req.user.id);
  await attempt(`message:${req.user.id}`, 100);
  await Message.create({ from: req.user.id, to: peer, text });
  res.status(201).json({ ok: true });
});
