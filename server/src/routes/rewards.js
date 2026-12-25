import { Router } from 'express';
import mongoose from 'mongoose';
import { randomInt } from 'node:crypto';
import { Payment, UpiProfile, Notification, Customer, GiftCard } from '../models/index.js';
import { allow, str, HttpError } from '../middleware/auth.js';
import * as bankService from '../services/bankService.js';
import { postJournal } from '../services/ledger.js';
import {
  GIFT_CARD_BRANDS,
  GIFT_CARD_TTL_DAYS,
  formatGiftCard,
  generateGiftCardCode,
} from '../services/giftCards.js';
import {
  ensureReferralCode,
  computePaymentStreak,
  REFERRAL_BONUS_PAISE,
  REFERRAL_MIN_PAYMENT_PAISE,
} from '../services/referrals.js';

export const rewards = Router();
const MIN_PAYMENT = 10_000; // payments of Rs 100 or more earn one card
const REWARD_GIFT_CARD_CHANCE = 35; // 35% brand gift card, 65% cashback money
export const REWARD_GIFT_CARD_AMOUNTS = Object.freeze([10_000, 15_000, 20_000, 25_000]);

export function rollScratchReward(rng = randomInt) {
  if (rng(100) < REWARD_GIFT_CARD_CHANCE) {
    const brand = GIFT_CARD_BRANDS[rng(GIFT_CARD_BRANDS.length)];
    const amountPaise = REWARD_GIFT_CARD_AMOUNTS[rng(REWARD_GIFT_CARD_AMOUNTS.length)];
    return { rewardType: 'gift_card', brand, amountPaise };
  }
  return { rewardType: 'cash', rewardPaise: rng(1, 51) * 100 }; // Rs 1 to Rs 50
}

const eligible = (payer) => ({ payer, status: 'success', self: { $ne: true }, amountPaise: { $gte: MIN_PAYMENT } });

rewards.get('/rewards', allow('upi'), async (req, res) => {
  const rows = await Payment.find(eligible(req.user.id)).sort({ createdAt: -1 }).limit(100).lean();
  const gcIds = rows.filter((p) => p.rewardGiftCard).map((p) => p.rewardGiftCard);
  const gcs = gcIds.length ? await GiftCard.find({ _id: { $in: gcIds } }).lean() : [];
  const gcById = new Map(gcs.map((gc) => [String(gc._id), formatGiftCard(gc, req.user.id)]));

  res.json(rows.map((p) => {
    const gc = p.rewardGiftCard ? gcById.get(String(p.rewardGiftCard)) || null : null;
    const rewardType = gc ? 'gift_card' : p.rewardType || (p.rewardPaise != null ? 'cash' : null);
    return {
      id: String(p._id),
      from: p.payeeName,
      bill: !p.payee,
      rewardType,
      rewardPaise: rewardType === 'cash' ? (p.rewardPaise ?? null) : (gc ? 0 : (p.rewardPaise ?? null)),
      rewardGiftCard: gc,
      at: p.createdAt,
    };
  }));
});

rewards.post('/rewards/:id/claim', allow('upi'), async (req, res) => {
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  if (!profile?.links.length) throw new HttpError(404, 'Link a bank account first');

  const roll = rollScratchReward();
  let giftCardReply = null;

  // The card is marked and the cash/voucher escrow is posted atomically so it can only be claimed once
  await mongoose.connection.transaction(async (session) => {
    if (roll.rewardType === 'gift_card') {
      let code = generateGiftCardCode();
      for (let i = 0; i < 3; i += 1) {
        const exists = await GiftCard.exists({ code }).session(session);
        if (!exists) break;
        code = generateGiftCardCode();
      }
      const p = await Payment.findOneAndUpdate(
        { ...eligible(req.user.id), _id: req.params.id, rewardPaise: { $exists: false }, rewardGiftCard: { $exists: false } },
        { $set: { rewardPaise: 0, rewardType: 'gift_card' } },
        { session, returnDocument: 'after' },
      );
      if (!p) throw new HttpError(409, 'This card is not available');

      const expiresAt = new Date(Date.now() + GIFT_CARD_TTL_DAYS * 86_400_000);
      const buyTxnId = `CB-GC-${p.id}`;
      await postJournal({
        txnId: buyTxnId,
        purpose: 'CASHBACK',
        note: `Scratch card gift voucher: ${roll.brand.name}`,
        lines: [
          { accountKind: 'system', systemCode: 'CASHBACK_POOL', side: 'debit', amountPaise: roll.amountPaise },
          { accountKind: 'system', systemCode: 'GIFT_CARD_POOL', side: 'credit', amountPaise: roll.amountPaise },
        ],
        session,
      });

      const [cardDoc] = await GiftCard.create([{
        code,
        brand: roll.brand.id,
        brandName: roll.brand.name,
        amountPaise: roll.amountPaise,
        sender: req.user.id,
        recipient: req.user.id,
        source: 'reward',
        note: `Won from PaySphere scratch card`,
        status: 'active',
        buyTxnId,
        requestId: `reward:${p.id}`,
        expiresAt,
      }], { session });

      p.rewardGiftCard = cardDoc._id;
      await p.save({ session });

      await Notification.create([{
        user: req.user.id,
        actor: req.user.id,
        type: 'gift_card',
        title: `${roll.brand.name} gift card won!`,
        body: `Your scratch card unlocked a ₹${(roll.amountPaise / 100).toFixed(0)} ${roll.brand.name} gift card`,
        payment: p.id,
      }], { session });

      giftCardReply = formatGiftCard(cardDoc.toObject(), req.user.id);
    } else {
      const p = await Payment.findOneAndUpdate(
        { ...eligible(req.user.id), _id: req.params.id, rewardPaise: { $exists: false }, rewardGiftCard: { $exists: false } },
        { $set: { rewardPaise: roll.rewardPaise, rewardType: 'cash' } },
        { session, returnDocument: 'after' },
      );
      if (!p) throw new HttpError(409, 'This card is not available');
      await bankService.credit({
        toId: profile.links[0].account,
        amountPaise: roll.rewardPaise,
        note: 'PaySphere cashback',
        txnId: `CB-${p.id}`,
        journalPurpose: 'CASHBACK',
        counterSystemCode: 'CASHBACK_POOL',
      }, session);
      await Notification.create([{
        user: req.user.id, actor: req.user.id, type: 'reward',
        title: 'Cashback credited', body: 'Your PaySphere scratch card reward was added to your account', payment: p.id,
      }], { session });
    }
  });

  if (giftCardReply) {
    return res.json({ rewardType: 'gift_card', rewardPaise: 0, rewardGiftCard: giftCardReply });
  }
  res.json({ rewardType: 'cash', rewardPaise: roll.rewardPaise, rewardGiftCard: null });
});

rewards.get('/referrals', allow('upi'), async (req, res) => {
  const [referralCode, me, invited, eligibleDates] = await Promise.all([
    ensureReferralCode(req.user.id),
    Customer.findById(req.user.id).select('referredBy referralRewardedAt').lean(),
    Customer.find({ referredBy: req.user.id }).select('referralRewardedAt').lean(),
    Payment.find(eligible(req.user.id)).sort({ createdAt: -1 }).limit(365).select('createdAt').lean(),
  ]);
  const referredByDoc = me?.referredBy
    ? await Customer.findById(me.referredBy).select('referralCode').lean()
    : null;
  const invitedCount = invited.length;
  const rewardedCount = invited.filter((row) => Boolean(row.referralRewardedAt)).length;
  res.json({
    referralCode,
    bonusPaise: REFERRAL_BONUS_PAISE,
    minPaymentPaise: REFERRAL_MIN_PAYMENT_PAISE,
    invitedCount,
    rewardedCount,
    earnedPaise: rewardedCount * REFERRAL_BONUS_PAISE,
    referredByCode: referredByDoc?.referralCode || null,
    referralRewardedAt: me?.referralRewardedAt || null,
    canRedeem: !me?.referredBy && eligibleDates.length === 0,
    streak: computePaymentStreak(eligibleDates.map((d) => d.createdAt)),
  });
});

rewards.post('/referrals/redeem', allow('upi'), async (req, res) => {
  const code = str(req.body.code, 'code').toUpperCase();
  if (!/^PS[A-Z2-9]{6}$/.test(code)) {
    throw new HttpError(400, 'Enter a valid 8-character PaySphere referral code');
  }
  const [referrer, me, hasPaid100] = await Promise.all([
    Customer.findOne({ referralCode: code }).select('_id referralCode').lean(),
    Customer.findById(req.user.id).select('referredBy').lean(),
    Payment.exists(eligible(req.user.id)),
  ]);
  if (!referrer) throw new HttpError(404, 'Referral code not found');
  if (String(referrer._id) === req.user.id) throw new HttpError(400, 'You cannot use your own referral code');
  if (me?.referredBy) throw new HttpError(409, 'You have already applied a referral code');
  if (hasPaid100) throw new HttpError(409, 'Referral codes can only be applied before your first ₹100+ payment');
  const updated = await Customer.findOneAndUpdate(
    { _id: req.user.id, referredBy: { $exists: false } },
    { $set: { referredBy: referrer._id } },
    { returnDocument: 'after' },
  ).select('referredBy').lean();
  if (!updated) throw new HttpError(409, 'You have already applied a referral code');
  res.json({ ok: true, referredByCode: referrer.referralCode, bonusPaise: REFERRAL_BONUS_PAISE });
});
