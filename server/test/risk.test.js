import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePaymentRisk,
  FIRST_TIME_HIGH_PAISE,
  LARGE_PAYMENT_PAISE,
  RAPID_BURST_THRESHOLD,
  RAPID_REPEAT_THRESHOLD,
} from '../src/services/risk.js';

test('risk evaluator leaves small repeat payment unflagged', () => {
  const res = evaluatePaymentRisk({
    amountPaise: 50_000,
    recentSamePayeeCount: 0,
    recentTotalCount: 0,
    isFirstTimePayee: false,
  });
  assert.deepEqual(res, { flags: [], score: 0, flaggedForReview: false });
});

test('risk evaluator flags unusually large payments for review', () => {
  const res = evaluatePaymentRisk({
    amountPaise: LARGE_PAYMENT_PAISE,
    recentSamePayeeCount: 0,
    recentTotalCount: 0,
    isFirstTimePayee: false,
  });
  assert.ok(res.flags.includes('UNUSUALLY_LARGE'));
  assert.equal(res.flaggedForReview, true);
});

test('risk evaluator flags rapid repeated payments to same payee or overall burst', () => {
  const samePayee = evaluatePaymentRisk({
    amountPaise: 10_000,
    recentSamePayeeCount: RAPID_REPEAT_THRESHOLD,
    recentTotalCount: 2,
    isFirstTimePayee: false,
  });
  assert.ok(samePayee.flags.includes('RAPID_REPEAT'));
  assert.equal(samePayee.flaggedForReview, true);

  const burst = evaluatePaymentRisk({
    amountPaise: 10_000,
    recentSamePayeeCount: 0,
    recentTotalCount: RAPID_BURST_THRESHOLD,
    isFirstTimePayee: false,
  });
  assert.ok(burst.flags.includes('RAPID_REPEAT'));
  assert.equal(burst.flaggedForReview, true);
});

test('risk evaluator notes first-time high-value payments and combines scores', () => {
  const firstOnly = evaluatePaymentRisk({
    amountPaise: FIRST_TIME_HIGH_PAISE,
    recentSamePayeeCount: 0,
    recentTotalCount: 0,
    isFirstTimePayee: true,
  });
  assert.deepEqual(firstOnly.flags, ['FIRST_TIME_HIGH_VALUE']);
  assert.equal(firstOnly.score, 25);
  assert.equal(firstOnly.flaggedForReview, false);

  const combined = evaluatePaymentRisk({
    amountPaise: LARGE_PAYMENT_PAISE,
    recentSamePayeeCount: RAPID_REPEAT_THRESHOLD,
    recentTotalCount: 3,
    isFirstTimePayee: true,
  });
  assert.deepEqual(combined.flags, ['UNUSUALLY_LARGE', 'RAPID_REPEAT', 'FIRST_TIME_HIGH_VALUE']);
  assert.equal(combined.score, 100);
  assert.equal(combined.flaggedForReview, true);
});
