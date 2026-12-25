import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GIFT_CARD_BRANDS,
  effectiveGiftCardStatus,
  formatGiftCard,
  generateGiftCardCode,
  getGiftCardBrand,
  maskGiftCardCode,
} from '../src/services/giftCards.js';
import { SYSTEM_ACCOUNTS, JOURNAL_PURPOSES, Notification, Message, Payment, GiftCard } from '../src/models/index.js';
import { rollScratchReward, REWARD_GIFT_CARD_AMOUNTS } from '../src/routes/rewards.js';

test('gift card brand catalog and voucher code generator', () => {
  assert.ok(GIFT_CARD_BRANDS.length >= 6);
  assert.equal(getGiftCardBrand('AMAZON')?.name, 'Amazon');
  assert.equal(getGiftCardBrand('spotify')?.id, 'spotify');
  assert.equal(getGiftCardBrand('coffee')?.name, 'Coffee Co.');
  assert.equal(getGiftCardBrand('invalid-brand'), null);

  const seen = new Set();
  for (let i = 0; i < 50; i += 1) {
    const code = generateGiftCardCode();
    assert.match(code, /^GIFT-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    seen.add(code);
  }
  assert.ok(seen.size >= 49);
  assert.equal(maskGiftCardCode('GIFT-8F2K-99L1'), 'GIFT-••••-99L1');
});

test('effectiveGiftCardStatus and formatGiftCard enforce recipient & expiry rules', () => {
  const now = new Date('2026-06-15T10:00:00Z');
  const future = new Date('2026-09-15T10:00:00Z');
  const past = new Date('2026-06-01T10:00:00Z');

  const activeCard = {
    _id: 'gc1',
    code: 'GIFT-8F2K-99L1',
    brand: 'amazon',
    brandName: 'Amazon',
    amountPaise: 50_000,
    sender: 'userA',
    recipient: 'userB',
    note: 'Happy Birthday!',
    status: 'active',
    expiresAt: future,
    createdAt: now,
  };

  assert.equal(effectiveGiftCardStatus(activeCard, now), 'active');
  assert.equal(effectiveGiftCardStatus({ ...activeCard, expiresAt: past }, now), 'expired');
  assert.equal(effectiveGiftCardStatus({ ...activeCard, status: 'redeemed', expiresAt: past }, now), 'redeemed');

  const senderView = formatGiftCard(activeCard, 'userA', now);
  assert.equal(senderView.code, 'GIFT-••••-99L1');
  assert.equal(senderView.codeMasked, true);
  assert.equal(senderView.canRedeem, false);

  const recipientView = formatGiftCard(activeCard, 'userB', now);
  assert.equal(recipientView.code, 'GIFT-8F2K-99L1');
  assert.equal(recipientView.codeMasked, false);
  assert.equal(recipientView.canRedeem, true);

  const expiredView = formatGiftCard({ ...activeCard, expiresAt: past }, 'userB', now);
  assert.equal(expiredView.status, 'expired');
  assert.equal(expiredView.canRedeem, false);

  const redeemedView = formatGiftCard({ ...activeCard, status: 'redeemed', redeemedAt: now }, 'userA', now);
  assert.equal(redeemedView.status, 'redeemed');
  assert.equal(redeemedView.code, 'GIFT-8F2K-99L1');
  assert.equal(redeemedView.codeMasked, false);
  assert.equal(redeemedView.canRedeem, false);
});

test('double-entry escrow accounts, message type, and notification enums include gift cards', () => {
  assert.ok(SYSTEM_ACCOUNTS.includes('GIFT_CARD_POOL'));
  assert.ok(JOURNAL_PURPOSES.includes('GIFT_CARD_BUY'));
  assert.ok(JOURNAL_PURPOSES.includes('GIFT_CARD_REDEEM'));
  assert.ok(Message.schema.path('type').enumValues.includes('gift_card'));
  assert.ok(Notification.schema.path('type').enumValues.includes('gift_card'));
  assert.ok(Notification.schema.path('type').enumValues.includes('gift_card_redeemed'));
  assert.ok(Payment.schema.path('rewardType').enumValues.includes('cash'));
  assert.ok(Payment.schema.path('rewardType').enumValues.includes('gift_card'));
  assert.ok(GiftCard.schema.path('source').enumValues.includes('reward'));
});

test('rollScratchReward randomly returns cashback money or a brand gift card voucher', () => {
  // Deterministic gift card roll (first call < 35)
  const gcSeq = [10, 1, 2]; // roll=10 (gift_card), brand index 1 (spotify), amount index 2 (20000)
  let gi = 0;
  const gcRoll = rollScratchReward(() => gcSeq[gi++]);
  assert.equal(gcRoll.rewardType, 'gift_card');
  assert.equal(gcRoll.brand.id, 'spotify');
  assert.equal(gcRoll.amountPaise, REWARD_GIFT_CARD_AMOUNTS[2]);

  // Deterministic cash roll (first call >= 35)
  const cashSeq = [50, 27]; // roll=50 (cash), Rs 27
  let ci = 0;
  const cashRoll = rollScratchReward((minOrMax, max) => (max !== undefined ? cashSeq[ci++] : cashSeq[ci++]));
  assert.equal(cashRoll.rewardType, 'cash');
  assert.equal(cashRoll.rewardPaise, 2700);
});
