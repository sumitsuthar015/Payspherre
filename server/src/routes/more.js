// Self transfer, pay to bank account, statement, people and messages
import { Router } from 'express';
import mongoose from 'mongoose';
import { Customer, UpiProfile, Payment, Message, MoneyRequest, Notification, BlockedPayee, GiftCard } from '../models/index.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import { attempt } from '../middleware/rateLimit.js';
import { isValidPaise } from '../utils/lib.js';
import { PAYMENT_STATES, PER_PAYMENT_LIMIT, newTxnId } from '../utils/paymentStates.js';
import { recordPaymentEvent } from '../services/ledger.js';
import { formatGiftCard } from '../services/giftCards.js';
import { assertDailyLimit, checkPin, readIdempotencyKey, send, settle } from './pay.js';
import * as bankService from '../services/bankService.js';

export const more = Router();

function transferInput(req) {
  const body = req.body;
  const accountId = str(body.accountId, 'accountId');
  const requestId = readIdempotencyKey(req);
  if (!isValidPaise(body.amountPaise) || body.amountPaise > PER_PAYMENT_LIMIT) throw new HttpError(400, 'Invalid amount');
  return { accountId, requestId, amountPaise: body.amountPaise, pin: body.pin };
}

more.post('/self', allow('upi'), async (req, res) => {
  const { accountId, requestId, amountPaise, pin } = transferInput(req);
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
  const record = { ...key, idempotencyKey: requestId, payerAccount: accountId, payeeAccount: toAccountId, payee: req.user.id, self: true, payerName: name, payeeName: label, payerUpi: mine.upiId, payeeUpi: '', amountPaise };
  await settle(res, record, (session, txnId) => bankService.transfer({
    fromId: accountId, toId: toAccountId, customerId: req.user.id, amountPaise,
    fromNote: `Self transfer to ${label}`, toNote: 'Self transfer received',
    txnId, journalPurpose: 'SELF_TRANSFER',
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
  const { name, accountType } = await findBankPayee(req.body, req.user.id);
  res.json({ name, accountType });
});

more.post('/bank-pay', allow('upi'), async (req, res) => {
  const { accountId, requestId, amountPaise, pin } = transferInput(req);
  const mine = await checkPin(req.user.id, accountId, pin);

  const key = { payer: req.user.id, requestId };
  const earlier = await Payment.findOne(key);
  if (earlier) return send(res, earlier);

  const payee = await findBankPayee(req.body, req.user.id);
  const { name } = await bankService.getCustomer(req.user.id);
  const record = { ...key, idempotencyKey: requestId, payerAccount: accountId, payeeAccount: payee.id, payee: payee.customerId, payerName: name, payeeName: payee.name, payerUpi: mine.upiId, payeeUpi: '', amountPaise, note: `A/C •• ${payee.last4}` };
  await settle(res, record, (session, txnId) => bankService.transfer({
    fromId: accountId, toId: payee.id, customerId: req.user.id, amountPaise,
    fromNote: `Bank transfer to ${payee.name}`, toNote: `Bank transfer from ${name}`,
    txnId, journalPurpose: 'BANK_TRANSFER',
  }, session));
});

// The statement is private, so it needs the UPI PIN
more.post('/statement', allow('upi'), async (req, res) => {
  const accountId = str(req.body.accountId, 'accountId');
  await checkPin(req.user.id, accountId, req.body.pin);
  res.json(await bankService.getStatement(req.user.id, accountId));
});

export async function loadPeople(me) {
  const [payments, messages, requests] = await Promise.all([
    Payment.find({ status: 'success', self: { $ne: true }, payee: { $exists: true }, $or: [{ payer: me }, { payee: me }] }).sort({ createdAt: -1 }).limit(100).lean(),
    Message.find({ $or: [{ from: me }, { to: me }] }).sort({ createdAt: -1 }).limit(100).lean(),
    MoneyRequest.find({ $or: [{ from: me }, { to: me }] }).sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  const contacts = [
    ...payments.map((p) => ({ id: String(String(p.payer) === me ? p.payee : p.payer), at: p.createdAt })),
    ...messages.map((m) => ({ id: String(String(m.from) === me ? m.to : m.from), at: m.createdAt })),
    ...requests.map((r) => ({ id: String(String(r.from) === me ? r.to : r.from), at: r.createdAt })),
  ].sort((a, b) => b.at - a.at);
  const ids = [...new Set(contacts.map((c) => c.id))];
  const [profiles, customers] = ids.length ? await Promise.all([
    UpiProfile.find({ customer: { $in: ids } }).select('customer upiId').lean(),
    Customer.find({ _id: { $in: ids } }).select('name').lean(),
  ]) : [[], []];
  const profileById = new Map(profiles.map((p) => [String(p.customer), p.upiId]));
  const nameById = new Map(customers.map((c) => [String(c._id), c.name]));
  const people = [];
  for (const id of ids) {
    const upiId = profileById.get(id);
    if (upiId) people.push({ upiId, name: nameById.get(id) || 'PaySphere user' });
    if (people.length === 8) break;
  }
  return people;
}

// Everyone this user has paid, been paid by or chatted with, latest first
more.get('/people', allow('upi'), async (req, res) => {
  res.json(await loadPeople(req.user.id));
});

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Privacy-safe directory search by name or UPI ID/alias (never exposes mobile numbers or emails)
more.get('/people/search', allow('upi'), async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
  if (q.length < 2) return res.json([]);
  await attempt(`people-search:${req.user.id}`, 60);
  const rx = new RegExp(escapeRx(q), 'i');

  const [byName, byUpi] = await Promise.all([
    Customer.find({ _id: { $ne: req.user.id }, name: rx })
      .select('_id name isMerchant merchantVerified')
      .limit(12)
      .lean(),
    UpiProfile.find({
      customer: { $ne: req.user.id },
      'links.0': { $exists: true },
      $or: [{ upiId: rx }, { aliases: rx }],
    })
      .select('customer upiId')
      .limit(12)
      .lean(),
  ]);

  const byNameIds = byName.map((c) => c._id);
  const byUpiIds = byUpi.map((p) => p.customer);
  const [nameProfiles, upiCustomers] = await Promise.all([
    byNameIds.length
      ? UpiProfile.find({ customer: { $in: byNameIds }, 'links.0': { $exists: true } }).select('customer upiId').lean()
      : [],
    byUpiIds.length
      ? Customer.find({ _id: { $in: byUpiIds } }).select('_id name isMerchant merchantVerified').lean()
      : [],
  ]);

  const customerMap = new Map([...byName, ...upiCustomers].map((c) => [String(c._id), c]));
  const profileMap = new Map([...nameProfiles, ...byUpi].map((p) => [String(p.customer), p]));

  const results = [];
  for (const [custId, profile] of profileMap.entries()) {
    const cust = customerMap.get(custId);
    if (!cust || custId === req.user.id) continue;
    results.push({
      name: cust.name,
      upiId: profile.upiId,
      isMerchant: Boolean(cust.isMerchant),
      verifiedMerchant: Boolean(cust.isMerchant && cust.merchantVerified),
    });
    if (results.length >= 10) break;
  }
  res.json(results);
});

async function findPeer(upiId, myId) {
  const profile = await UpiProfile.findOne({ upiId: upiId.toLowerCase() });
  if (!profile || String(profile.customer) === myId) throw new HttpError(404, 'Person not found');
  return String(profile.customer);
}

more.get('/chat/:upiId', allow('upi'), async (req, res) => {
  const me = req.user.id;
  const peer = await findPeer(req.params.upiId, me);
  const [messages, payments, requests, peerCustomer] = await Promise.all([
    Message.find({ $or: [{ from: me, to: peer }, { from: peer, to: me }] }).sort({ createdAt: -1 }).limit(50),
    Payment.find({ status: 'success', $or: [{ payer: me, payee: peer }, { payer: peer, payee: me }] }).sort({ createdAt: -1 }).limit(50),
    MoneyRequest.find({ $or: [{ from: me, to: peer }, { from: peer, to: me }] }).sort({ createdAt: -1 }).limit(50),
    Customer.findById(peer).select('isMerchant merchantVerified merchantCode').lean(),
  ]);
  const giftCardIds = [
    ...messages.filter((m) => m.type === 'gift_card' && m.giftCard).map((m) => m.giftCard),
    ...payments.filter((p) => p.rewardGiftCard).map((p) => p.rewardGiftCard),
  ];
  const giftCards = giftCardIds.length
    ? await GiftCard.find({ _id: { $in: giftCardIds } }).lean()
    : [];
  const giftCardById = new Map(giftCards.map((gc) => [String(gc._id), formatGiftCard(gc, me)]));

  res.json([
    ...messages.map((m) => {
      if (m.type === 'gift_card' && m.giftCard) {
        const card = giftCardById.get(String(m.giftCard));
        if (card) {
          return {
            id: m.id,
            kind: 'gift_card',
            at: m.createdAt,
            mine: String(m.from) === me,
            text: m.text || '',
            giftCard: card,
          };
        }
      }
      return { id: m.id, kind: 'message', at: m.createdAt, mine: String(m.from) === me, text: m.text };
    }),
    ...payments.map((p) => {
      const mine = String(p.payer) === me;
      const rewardGc = mine && p.rewardGiftCard ? (giftCardById.get(String(p.rewardGiftCard)) || null) : null;
      const rewardType = mine ? (rewardGc ? 'gift_card' : p.rewardType || (p.rewardPaise != null ? 'cash' : null)) : null;
      return {
        id: p.id,
        kind: 'payment',
        txnId: p.txnId || '',
        at: p.createdAt,
        mine,
        amountPaise: p.amountPaise,
        note: p.note || '',
        status: p.status || 'success',
        rewardEligible: mine && (p.status || 'success') === 'success' && !p.self && p.amountPaise >= 10_000,
        rewardType,
        rewardPaise: mine ? (rewardGc ? 0 : (p.rewardPaise ?? null)) : null,
        rewardGiftCard: rewardGc,
      };
    }),
    ...requests.map((r) => {
      const outgoing = String(r.from) === me;
      return {
        id: r.id,
        kind: 'request',
        at: r.createdAt,
        mine: outgoing,
        amountPaise: r.amountPaise,
        note: r.note || '',
        splitGroup: r.splitGroup || null,
        status: r.status || 'pending',
        verifiedMerchant: !outgoing && Boolean(peerCustomer?.isMerchant && peerCustomer?.merchantVerified),
        mcc: !outgoing ? (peerCustomer?.merchantCode || null) : null,
      };
    }),
  ].sort((a, b) => a.at - b.at));
});

more.post('/chat/:upiId', allow('upi'), async (req, res) => {
  const text = str(req.body.text, 'text').slice(0, 300);
  const peer = await findPeer(req.params.upiId, req.user.id);
  await attempt(`message:${req.user.id}`, 100);
  const message = await Message.create({ from: req.user.id, to: peer, text });
  const { name } = await bankService.getCustomer(req.user.id);
  await Notification.create({ user: peer, actor: req.user.id, type: 'message', title: 'New message', body: `${name} sent you a message`, message: message.id });
  res.status(201).json({ ok: true });
});

more.post('/requests', allow('upi'), async (req, res) => {
  await attempt(`request:${req.user.id}`, 30);
  const requester = await bankService.getCustomer(req.user.id);
  const isVerifiedMerchant = Boolean(requester?.isMerchant && requester?.merchantVerified);
  const upiId = str(req.body.to, 'to').toLowerCase();
  const to = await findPeer(upiId, req.user.id);
  if (await BlockedPayee.exists({ owner: to, blockedCustomer: req.user.id })) {
    throw new HttpError(403, 'Cannot send a money request to this user');
  }
  const amountPaise = req.body.amountPaise;
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Enter an amount of at least Rs 1');
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 80) : '';
  const splitGroup = typeof req.body.splitGroup === 'string' ? req.body.splitGroup.slice(0, 80) : undefined;
  const request = await MoneyRequest.create({ from: req.user.id, to, amountPaise, note, splitGroup });
  await Notification.create({
    user: to,
    actor: req.user.id,
    type: 'request',
    title: isVerifiedMerchant ? 'Collect request — You will PAY' : 'Money request — You will PAY',
    body: `${requester.name}${isVerifiedMerchant ? ' (verified merchant)' : ''} requested Rs ${(amountPaise / 100).toFixed(2)}. Approving means You will PAY.`,
    request: request.id,
  });
  res.status(201).json({ id: request.id });
});

more.post('/requests/split', allow('upi'), async (req, res) => {
  await attempt(`request:${req.user.id}`, 30);
  const shares = req.body.shares;
  if (!Array.isArray(shares) || shares.length < 1 || shares.length > 10) throw new HttpError(400, 'Choose 1 to 10 people');
  const seen = new Set();
  const requested = [];
  for (const share of shares) {
    const upiId = str(share?.upiId, 'person').toLowerCase();
    if (seen.has(upiId)) throw new HttpError(400, 'A person can only be added once');
    seen.add(upiId);
    if (!isValidPaise(share.amountPaise)) throw new HttpError(400, 'Invalid split amount');
    requested.push({ upiId, amountPaise: share.amountPaise });
  }
  // Batch peer lookup into a single query instead of one findOne per participant (fixes N+1)
  const peerProfiles = await UpiProfile.find({ upiId: { $in: requested.map((r) => r.upiId) } })
    .select('customer upiId')
    .lean();
  const peerByUpi = new Map(peerProfiles.map((p) => [p.upiId.toLowerCase(), String(p.customer)]));
  const entries = requested.map(({ upiId, amountPaise }) => {
    const peerId = peerByUpi.get(upiId);
    if (!peerId || peerId === req.user.id) throw new HttpError(404, 'Person not found');
    return { to: peerId, amountPaise };
  });
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 80) : '';
  const splitGroup = `split-${new mongoose.Types.ObjectId()}`;
  const { name } = await bankService.getCustomer(req.user.id);
  const created = await MoneyRequest.create(entries.map((e) => ({ from: req.user.id, to: e.to, amountPaise: e.amountPaise, note, splitGroup })));
  await Notification.create(created.map((r) => ({ user: r.to, actor: req.user.id, type: 'request', title: 'Split bill request', body: `${name} asked you to split a bill`, request: r.id })));
  res.status(201).json({ count: created.length });
});

more.get('/requests', allow('upi'), async (req, res) => {
  const me = req.user.id;
  const rows = await MoneyRequest.find({ $or: [{ from: me }, { to: me }] }).sort({ createdAt: -1 }).limit(100);
  const peerIds = [...new Set(rows.map((r) => String(String(r.from) === me ? r.to : r.from)))];
  const [profiles, customers] = peerIds.length ? await Promise.all([
    UpiProfile.find({ customer: { $in: peerIds } }).select('customer upiId'),
    Customer.find({ _id: { $in: peerIds } }).select('name isMerchant merchantVerified merchantCode'),
  ]) : [[], []];
  const upiById = new Map(profiles.map((p) => [String(p.customer), p.upiId]));
  const customerById = new Map(customers.map((c) => [c.id, c]));
  res.json(rows.map((r) => {
    const outgoing = String(r.from) === me;
    const peerId = String(outgoing ? r.to : r.from);
    const peer = customerById.get(peerId);
    return {
      id: r.id,
      outgoing,
      status: r.status,
      amountPaise: r.amountPaise,
      note: r.note,
      splitGroup: r.splitGroup,
      at: r.createdAt,
      name: peer?.name || 'PaySphere user',
      upiId: upiById.get(peerId) || '',
      isMerchant: Boolean(peer?.isMerchant),
      verifiedMerchant: Boolean(peer?.isMerchant && peer?.merchantVerified),
      mcc: peer?.merchantCode || null,
      collectWarning: !outgoing && r.status === 'pending' ? 'You will PAY' : null,
    };
  }));
});

more.post('/requests/:id/respond', allow('upi'), async (req, res) => {
  const action = str(req.body.action, 'action');
  if (!['accept', 'decline'].includes(action)) throw new HttpError(400, 'Choose accept or decline');
  const request = await MoneyRequest.findOne({ _id: req.params.id, to: req.user.id, status: 'pending' });
  if (!request) throw new HttpError(404, 'This request is no longer pending');
  const pairIds = [req.user.id, request.from];
  const customers = await Customer.find({ _id: { $in: pairIds } }).select('name').lean();
  const nameById = new Map(customers.map((c) => [String(c._id), c.name]));
  const actorName = nameById.get(String(req.user.id));
  const requesterName = nameById.get(String(request.from));

  if (action === 'decline') {
    const updated = await MoneyRequest.findOneAndUpdate({ _id: request.id, to: req.user.id, status: 'pending' }, { status: 'declined' }, { returnDocument: 'after' });
    if (!updated) throw new HttpError(409, 'This request was already answered');
    await Notification.create({ user: request.from, actor: req.user.id, type: 'request_update', title: 'Request declined', body: `${actorName} declined your request`, request: request.id });
    return res.json({ status: 'declined' });
  }

  const accountId = str(req.body.accountId, 'accountId');
  await checkPin(req.user.id, accountId, req.body.pin);
  const profiles = await UpiProfile.find({ customer: { $in: pairIds } }).select('customer upiId links.account').lean();
  const profileByCustomer = new Map(profiles.map((p) => [String(p.customer), p]));
  const mine = profileByCustomer.get(String(req.user.id));
  const requester = profileByCustomer.get(String(request.from));
  if (!requester?.links.length) throw new HttpError(409, "Requester's account is unavailable");
  const requestId = `request:${request.id}`;
  const txnId = newTxnId();
  let payment;
  await mongoose.connection.transaction(async (session) => {
    const locked = await MoneyRequest.findOneAndUpdate(
      { _id: request.id, to: req.user.id, status: 'pending' }, { status: 'accepted' }, { session, returnDocument: 'after' });
    if (!locked) throw new HttpError(409, 'This request was already answered');
    await assertDailyLimit(req.user.id, request.amountPaise, session);
    const { journal } = await bankService.transfer({
      fromId: accountId, toId: requester.links[0].account, customerId: req.user.id, amountPaise: request.amountPaise,
      fromNote: `Request paid to ${requesterName}`, toNote: `Request received from ${actorName}`,
      txnId, journalPurpose: 'BANK_TRANSFER',
    }, session);
    [payment] = await Payment.create([{
      txnId, idempotencyKey: requestId, payerAccount: accountId, payeeAccount: requester.links[0].account,
      payer: req.user.id, payee: request.from, payerName: actorName, payeeName: requesterName,
      payerUpi: mine.upiId, payeeUpi: requester.upiId, amountPaise: request.amountPaise,
      note: request.note, state: PAYMENT_STATES.SUCCESS, status: 'success', requestId,
      debitJournalId: journal.journalId, creditJournalId: journal.journalId,
    }], { session, ordered: true });
    await recordPaymentEvent({ payment: payment._id, txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'customer', actorId: req.user.id, session });
    await recordPaymentEvent({ payment: payment._id, txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.DEBITED, actorType: 'system', session });
    await recordPaymentEvent({ payment: payment._id, txnId, fromState: PAYMENT_STATES.DEBITED, toState: PAYMENT_STATES.CREDITED, actorType: 'system', session });
    await recordPaymentEvent({ payment: payment._id, txnId, fromState: PAYMENT_STATES.CREDITED, toState: PAYMENT_STATES.SUCCESS, actorType: 'system', session });
    await Notification.create([{
      user: request.from, actor: req.user.id, type: 'request_update', title: 'Request paid', body: `${actorName} paid your request`, request: request.id,
    }, {
      user: request.from, actor: req.user.id, type: 'payment', title: 'Money received', body: `${actorName} sent you money`, payment: payment.id,
    }], { session, ordered: true });
  });
  res.json({ status: 'accepted', paymentId: payment.id, txnId });
});

more.post('/requests/:id/cancel', allow('upi'), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid request id');
  const updated = await MoneyRequest.findOneAndUpdate(
    { _id: req.params.id, from: req.user.id, status: 'pending' },
    { $set: { status: 'cancelled' } },
    { returnDocument: 'after' },
  );
  if (!updated) throw new HttpError(404, 'This request is no longer pending');
  const { name } = await bankService.getCustomer(req.user.id);
  await Notification.create({
    user: updated.to,
    actor: req.user.id,
    type: 'request_update',
    title: 'Request cancelled',
    body: `${name} cancelled their money request`,
    request: updated.id,
  });
  res.json({ status: 'cancelled' });
});

export async function loadNotifications(userId) {
  const rows = await Notification.find({ user: userId }).sort({ createdAt: -1 }).limit(40).lean();
  return rows.map((n) => ({ id: String(n._id), type: n.type, title: n.title, body: n.body, requestId: n.request ? String(n.request) : null, read: Boolean(n.readAt), at: n.createdAt }));
}

more.get('/notifications', allow('upi'), async (req, res) => {
  res.json(await loadNotifications(req.user.id));
});

more.post('/notifications/read', allow('upi'), async (req, res) => {
  await Notification.updateMany({ user: req.user.id, readAt: { $exists: false } }, { $set: { readAt: new Date() } });
  res.json({ ok: true });
});
