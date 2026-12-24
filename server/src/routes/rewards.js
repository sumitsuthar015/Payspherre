import { Router } from 'express';
import mongoose from 'mongoose';
import { randomInt } from 'node:crypto';
import { Payment, UpiProfile, Notification } from '../models/index.js';
import { allow, HttpError } from '../middleware/auth.js';
import * as bankService from '../services/bankService.js';

export const rewards = Router();
const MIN_PAYMENT = 10_000; // payments of Rs 100 or more earn one card

const eligible = (payer) => ({ payer, status: 'success', self: { $ne: true }, amountPaise: { $gte: MIN_PAYMENT } });

rewards.get('/rewards', allow('upi'), async (req, res) => {
  const rows = await Payment.find(eligible(req.user.id)).sort({ createdAt: -1 }).limit(100).lean();
  res.json(rows.map((p) => ({
    id: String(p._id),
    from: p.payeeName,
    bill: !p.payee,
    rewardPaise: p.rewardPaise ?? null,
    at: p.createdAt,
  })));
});

rewards.post('/rewards/:id/claim', allow('upi'), async (req, res) => {
  const profile = await UpiProfile.findOne({ customer: req.user.id });
  if (!profile?.links.length) throw new HttpError(404, 'Link a bank account first');
  const rewardPaise = randomInt(1, 51) * 100; // Rs 1 to Rs 50

  // The card is marked and the money added together, so it can be claimed only once
  await mongoose.connection.transaction(async (session) => {
    const p = await Payment.findOneAndUpdate(
      { ...eligible(req.user.id), _id: req.params.id, rewardPaise: { $exists: false } },
      { rewardPaise }, { session, returnDocument: 'after' });
    if (!p) throw new HttpError(409, 'This card is not available');
    await bankService.credit({
      toId: profile.links[0].account,
      amountPaise: rewardPaise,
      note: 'PaySphere cashback',
      txnId: `CB-${p.id}`,
      journalPurpose: 'CASHBACK',
      counterSystemCode: 'CASHBACK_POOL',
    }, session);
    await Notification.create([{
      user: req.user.id, actor: req.user.id, type: 'reward',
      title: 'Cashback credited', body: 'Your PaySphere scratch card reward was added to your account', payment: p.id,
    }], { session });
  });
  res.json({ rewardPaise });
});
