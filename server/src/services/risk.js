import { Payment } from '../models/index.js';
import { now as clockNow } from '../utils/clock.js';
import { LIMIT_COUNTED_STATES } from '../utils/paymentStates.js';

export const LARGE_PAYMENT_PAISE = 2_500_000; // Rs 25,000
export const FIRST_TIME_HIGH_PAISE = 500_000; // Rs 5,000
export const RAPID_REPEAT_WINDOW_MS = 5 * 60_000; // 5 minutes
export const RAPID_REPEAT_THRESHOLD = 2; // 2 prior payments to same payee in window -> flag on 3rd+
export const RAPID_BURST_THRESHOLD = 5; // 5 prior payments overall in window -> flag on 6th+
export const REVIEW_SCORE_THRESHOLD = 35;

// Pure risk scoring helper (unit-testable without a DB)
export function evaluatePaymentRisk({
  amountPaise,
  recentSamePayeeCount = 0,
  recentTotalCount = 0,
  isFirstTimePayee = false,
}) {
  const flags = [];
  let score = 0;

  if (amountPaise >= LARGE_PAYMENT_PAISE) {
    flags.push('UNUSUALLY_LARGE');
    score += 40;
  }
  if (recentSamePayeeCount >= RAPID_REPEAT_THRESHOLD || recentTotalCount >= RAPID_BURST_THRESHOLD) {
    flags.push('RAPID_REPEAT');
    score += 35;
  }
  if (isFirstTimePayee && amountPaise >= FIRST_TIME_HIGH_PAISE) {
    flags.push('FIRST_TIME_HIGH_VALUE');
    score += 25;
  }

  return {
    flags,
    score,
    flaggedForReview: score >= REVIEW_SCORE_THRESHOLD,
  };
}

export async function isFirstTimePayeeFor(payerId, payeeId) {
  const prior = await Payment.exists({
    payer: payerId,
    payee: payeeId,
    status: { $in: ['success', 'pending'] },
  });
  return !prior;
}

export async function assessPaymentRisk(payerId, payeeId, amountPaise) {
  const since = new Date(clockNow().getTime() - RAPID_REPEAT_WINDOW_MS);
  const counted = { $or: [{ state: { $in: LIMIT_COUNTED_STATES } }, { state: { $exists: false }, status: 'success' }] };
  const [recentSamePayeeCount, recentTotalCount, firstTime] = await Promise.all([
    Payment.countDocuments({ payer: payerId, payee: payeeId, createdAt: { $gte: since }, ...counted }),
    Payment.countDocuments({ payer: payerId, self: { $ne: true }, createdAt: { $gte: since }, ...counted }),
    isFirstTimePayeeFor(payerId, payeeId),
  ]);
  return evaluatePaymentRisk({
    amountPaise,
    recentSamePayeeCount,
    recentTotalCount,
    isFirstTimePayee: firstTime,
  });
}
