// Referral bonus awarding (double-entry CASHBACK_POOL -> primary linked accounts)
// and daily payment streak calculation (IST calendar days).
import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { Customer, Notification, UpiProfile } from '../models/index.js';
import * as bankService from './bankService.js';

export const REFERRAL_BONUS_PAISE = 2_500; // Rs 25 each to referrer & referee
export const REFERRAL_MIN_PAYMENT_PAISE = 10_000; // First Rs 100+ payment unlocks bonus

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateReferralCode() {
  const bytes = randomBytes(6);
  let out = 'PS';
  for (let i = 0; i < 6; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export async function ensureReferralCode(customerId) {
  const existing = await Customer.findById(customerId).select('referralCode').lean();
  if (existing?.referralCode) return existing.referralCode;
  for (let i = 0; i < 5; i += 1) {
    const candidate = generateReferralCode();
    try {
      const updated = await Customer.findOneAndUpdate(
        { _id: customerId, referralCode: { $exists: false } },
        { $set: { referralCode: candidate } },
        { returnDocument: 'after' },
      ).select('referralCode').lean();
      if (updated?.referralCode) return updated.referralCode;
      const again = await Customer.findById(customerId).select('referralCode').lean();
      if (again?.referralCode) return again.referralCode;
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
  throw new Error('Could not generate referral code');
}

function istDayKey(dateInput) {
  const shifted = new Date(new Date(dateInput).getTime() + 330 * 60_000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

function dayKeyToNum(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

// Pure streak computation from an array of successful payment dates
export function computePaymentStreak(dates = [], now = new Date()) {
  const uniqueNums = [...new Set(dates.map((d) => dayKeyToNum(istDayKey(d))))].sort((a, b) => a - b);
  let longestDays = 0;
  let run = 0;
  for (let i = 0; i < uniqueNums.length; i += 1) {
    if (i === 0 || uniqueNums[i] === uniqueNums[i - 1] + 1) run += 1;
    else run = 1;
    if (run > longestDays) longestDays = run;
  }

  const todayNum = dayKeyToNum(istDayKey(now));
  const numSet = new Set(uniqueNums);
  let currentDays = 0;
  let cursor = numSet.has(todayNum) ? todayNum : numSet.has(todayNum - 1) ? todayNum - 1 : null;
  while (cursor !== null && numSet.has(cursor)) {
    currentDays += 1;
    cursor -= 1;
  }

  const paymentsCount = dates.length;
  return {
    currentDays,
    longestDays,
    paymentsCount,
    badges: [
      { id: 'first_step', label: 'First ₹100+', target: 1, earned: paymentsCount >= 1 },
      { id: 'streak_3', label: '3-day streak', target: 3, earned: longestDays >= 3 },
      { id: 'streak_7', label: '7-day streak', target: 7, earned: longestDays >= 7 },
      { id: 'streak_30', label: '30-day streak', target: 30, earned: longestDays >= 30 },
    ],
  };
}

// Atomic single-award referral payout (never credits twice even under concurrent payments)
export async function awardReferralIfEligible(payerId, paymentId = null, amountPaise = 0) {
  if (!payerId || amountPaise < REFERRAL_MIN_PAYMENT_PAISE) return null;
  const candidate = await Customer.findOne({
    _id: payerId,
    referredBy: { $exists: true, $ne: null },
    referralRewardedAt: { $exists: false },
  }).select('name referredBy').lean();
  if (!candidate?.referredBy) return null;

  const [refereeProfile, referrerProfile] = await Promise.all([
    UpiProfile.findOne({ customer: payerId }).select('links.account').lean(),
    UpiProfile.findOne({ customer: candidate.referredBy }).select('links.account').lean(),
  ]);
  if (!refereeProfile?.links?.length || !referrerProfile?.links?.length) return null;

  let awarded = false;
  await mongoose.connection.transaction(async (session) => {
    const locked = await Customer.findOneAndUpdate(
      { _id: payerId, referredBy: candidate.referredBy, referralRewardedAt: { $exists: false } },
      { $set: { referralRewardedAt: new Date() } },
      { session, returnDocument: 'after' },
    );
    if (!locked) return;

    await bankService.credit({
      toId: refereeProfile.links[0].account,
      amountPaise: REFERRAL_BONUS_PAISE,
      note: 'PaySphere referral welcome bonus',
      txnId: `REF-IN-${String(payerId)}`,
      journalPurpose: 'CASHBACK',
      counterSystemCode: 'CASHBACK_POOL',
    }, session);
    await bankService.credit({
      toId: referrerProfile.links[0].account,
      amountPaise: REFERRAL_BONUS_PAISE,
      note: `Referral bonus (${candidate.name})`,
      txnId: `REF-OUT-${String(payerId)}`,
      journalPurpose: 'CASHBACK',
      counterSystemCode: 'CASHBACK_POOL',
    }, session);
    await Notification.create([
      {
        user: payerId,
        actor: candidate.referredBy,
        type: 'reward',
        title: 'Referral bonus credited',
        body: 'You earned Rs 25.00 referral bonus on your first Rs 100+ payment!',
        ...(paymentId && { payment: paymentId }),
      },
      {
        user: candidate.referredBy,
        actor: payerId,
        type: 'reward',
        title: 'Referral bonus credited',
        body: `${candidate.name} completed their first Rs 100+ payment — Rs 25.00 credited!`,
      },
    ], { session, ordered: true });
    awarded = true;
  });

  return awarded ? { bonusPaise: REFERRAL_BONUS_PAISE } : null;
}
