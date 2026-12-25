// Tokenized gift cards & brand vouchers inside chat messages with double-entry escrow ledger.
import { Router } from 'express';
import mongoose from 'mongoose';
import { GiftCard, Message, Notification, UpiProfile, Customer } from '../models/index.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import { attempt } from '../middleware/rateLimit.js';
import { newTxnId } from '../utils/paymentStates.js';
import { assertDailyLimit, checkPin, readIdempotencyKey } from './pay.js';
import * as bankService from '../services/bankService.js';
import {
  GIFT_CARD_AMOUNTS,
  GIFT_CARD_BRANDS,
  GIFT_CARD_MAX_PAISE,
  GIFT_CARD_MIN_PAISE,
  GIFT_CARD_TTL_DAYS,
  formatGiftCard,
  generateGiftCardCode,
  getGiftCardBrand,
} from '../services/giftCards.js';

export const giftCards = Router();

giftCards.get('/gift-cards/brands', allow('upi'), (_req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.json({
    brands: GIFT_CARD_BRANDS,
    amounts: GIFT_CARD_AMOUNTS,
    minPaise: GIFT_CARD_MIN_PAISE,
    maxPaise: GIFT_CARD_MAX_PAISE,
    ttlDays: GIFT_CARD_TTL_DAYS,
  });
});

giftCards.get('/gift-cards', allow('upi'), async (req, res) => {
  const me = req.user.id;
  const rows = await GiftCard.find({ $or: [{ sender: me }, { recipient: me }] })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  res.json(rows.map((card) => formatGiftCard(card, me)));
});

giftCards.post('/gift-cards', allow('upi'), async (req, res) => {
  await attempt(`giftcard-buy:${req.user.id}`, 20);
  const to = str(req.body.to, 'to').toLowerCase();
  const accountId = str(req.body.accountId, 'accountId');
  const brand = getGiftCardBrand(str(req.body.brand, 'brand'));
  if (!brand) throw new HttpError(400, 'Choose a valid gift card brand');
  const amountPaise = req.body.amountPaise;
  if (!Number.isSafeInteger(amountPaise) || amountPaise < GIFT_CARD_MIN_PAISE || amountPaise > GIFT_CARD_MAX_PAISE) {
    throw new HttpError(400, 'Gift card amount must be between ₹100 and ₹10,000');
  }
  const requestId = readIdempotencyKey(req);
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 80) : '';

  await checkPin(req.user.id, accountId, req.body.pin);

  const earlier = await GiftCard.findOne({ sender: req.user.id, requestId }).lean();
  if (earlier) return res.json(formatGiftCard(earlier, req.user.id));

  const peerProfile = await UpiProfile.findOne({ $or: [{ upiId: to }, { aliases: to }] }).select('customer upiId').lean();
  if (!peerProfile || String(peerProfile.customer) === req.user.id) {
    throw new HttpError(404, 'Recipient not found');
  }
  const recipientId = peerProfile.customer;
  const [senderCustomer, recipientCustomer] = await Promise.all([
    Customer.findById(req.user.id).select('name').lean(),
    Customer.findById(recipientId).select('name').lean(),
  ]);
  if (!recipientCustomer) throw new HttpError(404, 'Recipient not found');

  const buyTxnId = newTxnId();
  const expiresAt = new Date(Date.now() + GIFT_CARD_TTL_DAYS * 86_400_000);
  let createdCard = null;
  let createdMsg = null;

  try {
    await mongoose.connection.transaction(async (session) => {
      await assertDailyLimit(req.user.id, amountPaise, session);
      await bankService.debit({
        fromId: accountId,
        customerId: req.user.id,
        amountPaise,
        note: `Gift card: ${brand.name}`,
        txnId: buyTxnId,
        journalPurpose: 'GIFT_CARD_BUY',
        counterSystemCode: 'GIFT_CARD_POOL',
      }, session);

      // Retry only if random voucher code hits a unique collision (extremely rare)
      let code = generateGiftCardCode();
      for (let i = 0; i < 3; i += 1) {
        const exists = await GiftCard.exists({ code }).session(session);
        if (!exists) break;
        code = generateGiftCardCode();
      }

      const [cardDoc] = await GiftCard.create([{
        code,
        brand: brand.id,
        brandName: brand.name,
        amountPaise,
        sender: req.user.id,
        recipient: recipientId,
        senderAccount: accountId,
        note,
        status: 'active',
        buyTxnId,
        requestId,
        expiresAt,
      }], { session });

      const [msgDoc] = await Message.create([{
        from: req.user.id,
        to: recipientId,
        type: 'gift_card',
        text: note || `${brand.name} gift card`,
        giftCard: cardDoc._id,
      }], { session });

      cardDoc.message = msgDoc._id;
      await cardDoc.save({ session });

      await Notification.create([{
        user: recipientId,
        actor: req.user.id,
        type: 'gift_card',
        title: `${brand.name} gift card received`,
        body: `${senderCustomer?.name || 'A friend'} sent you a ₹${(amountPaise / 100).toFixed(0)} ${brand.name} gift card`,
        message: msgDoc._id,
      }], { session });

      createdCard = cardDoc.toObject();
      createdMsg = msgDoc;
    });
  } catch (err) {
    if (err.code === 11000) {
      const existing = await GiftCard.findOne({ sender: req.user.id, requestId }).lean();
      if (existing) return res.json(formatGiftCard(existing, req.user.id));
    }
    throw err;
  }

  return res.status(201).json({
    ...formatGiftCard(createdCard, req.user.id),
    messageId: String(createdMsg._id),
  });
});

giftCards.post('/gift-cards/:id/redeem', allow('upi'), async (req, res) => {
  await attempt(`giftcard-redeem:${req.user.id}`, 30);
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid gift card id');
  const me = req.user.id;
  const myProfile = await UpiProfile.findOne({ customer: me }).select('links.account').lean();
  if (!myProfile?.links?.length) throw new HttpError(404, 'Link a bank account before redeeming');

  const now = new Date();
  const redeemTxnId = newTxnId();
  let redeemedDoc = null;

  await mongoose.connection.transaction(async (session) => {
    const locked = await GiftCard.findOneAndUpdate(
      { _id: req.params.id, recipient: me, status: 'active', expiresAt: { $gt: now } },
      { $set: { status: 'redeemed', redeemedAt: now, redeemTxnId } },
      { session, returnDocument: 'after' },
    );

    if (!locked) {
      const current = await GiftCard.findById(req.params.id).session(session).lean();
      if (!current) throw new HttpError(404, 'Gift card not found');
      if (String(current.recipient) !== me) throw new HttpError(403, 'Only the recipient can redeem this gift card');
      if (current.status === 'redeemed') throw new HttpError(409, 'This gift card has already been redeemed');
      throw new HttpError(409, 'This gift card has expired');
    }

    const brand = getGiftCardBrand(locked.brand);
    const brandName = locked.brandName || brand?.name || locked.brand;
    await bankService.credit({
      toId: myProfile.links[0].account,
      amountPaise: locked.amountPaise,
      note: `Gift card redeemed: ${brandName} (${locked.code})`,
      txnId: redeemTxnId,
      journalPurpose: 'GIFT_CARD_REDEEM',
      counterSystemCode: 'GIFT_CARD_POOL',
    }, session);

    const recipientCustomer = await Customer.findById(me).select('name').session(session).lean();
    const rupeesLabel = `₹${(locked.amountPaise / 100).toFixed(0)}`;
    const notices = [
      {
        user: me,
        actor: locked.sender,
        type: 'gift_card_redeemed',
        title: 'Gift card redeemed',
        body: `${rupeesLabel} ${brandName} gift card credited to your bank account`,
        ...(locked.message && { message: locked.message }),
      },
    ];
    if (String(locked.sender) !== me) {
      notices.push({
        user: locked.sender,
        actor: me,
        type: 'gift_card_redeemed',
        title: 'Gift card redeemed',
        body: `${recipientCustomer?.name || 'Recipient'} redeemed your ${rupeesLabel} ${brandName} gift card`,
        ...(locked.message && { message: locked.message }),
      });
    }
    await Notification.create(notices, { session, ordered: true });
    redeemedDoc = locked.toObject();
  });

  res.json({
    status: 'redeemed',
    card: formatGiftCard(redeemedDoc, me, now),
  });
});
