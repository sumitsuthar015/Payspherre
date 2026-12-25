// Gift card brand catalog, voucher code generation, and safe projections.
import { randomBytes } from 'node:crypto';

export const GIFT_CARD_MIN_PAISE = 10_000; // Rs 100
export const GIFT_CARD_MAX_PAISE = 1_000_000; // Rs 10,000
export const GIFT_CARD_TTL_DAYS = 90;

export const GIFT_CARD_AMOUNTS = Object.freeze([10_000, 25_000, 50_000, 100_000, 200_000]);

export const GIFT_CARD_BRANDS = Object.freeze([
  { id: 'amazon', name: 'Amazon', tagline: 'Shopping voucher', monogram: 'A', accent: '#f59e0b' },
  { id: 'spotify', name: 'Spotify', tagline: 'Music & podcasts', monogram: 'S', accent: '#22c55e' },
  { id: 'coffee', name: 'Coffee Co.', tagline: 'Cafe & bakery', monogram: 'C', accent: '#d97706' },
  { id: 'foodbox', name: 'FoodBox', tagline: 'Dining & delivery', monogram: 'F', accent: '#f97316' },
  { id: 'cinema', name: 'CinePass', tagline: 'Movies & shows', monogram: 'P', accent: '#a855f7' },
  { id: 'paysphere', name: 'PaySphere', tagline: 'Universal gift card', monogram: '₹', accent: '#3b82f6' },
]);

const BRAND_MAP = new Map(GIFT_CARD_BRANDS.map((b) => [b.id, b]));
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function getGiftCardBrand(brandId) {
  return BRAND_MAP.get(String(brandId || '').trim().toLowerCase()) || null;
}

export function generateGiftCardCode() {
  const bytes = randomBytes(8);
  const chars = [];
  for (let i = 0; i < 8; i += 1) chars.push(CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]);
  return `GIFT-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}

export function effectiveGiftCardStatus(card, now = new Date()) {
  if (!card) return 'expired';
  if (card.status === 'active' && card.expiresAt && new Date(card.expiresAt).getTime() <= now.getTime()) {
    return 'expired';
  }
  return card.status || 'active';
}

export function maskGiftCardCode(code) {
  const raw = String(code || '').toUpperCase();
  const parts = raw.split('-');
  if (parts.length !== 3) return 'GIFT-••••-••••';
  return `${parts[0]}-••••-${parts[2]}`;
}

export function formatGiftCard(card, viewerId, now = new Date()) {
  if (!card) return null;
  const id = String(card._id || card.id);
  const senderId = String(card.sender);
  const recipientId = card.recipient ? String(card.recipient) : null;
  const isSender = viewerId ? senderId === String(viewerId) : false;
  const isRecipient = viewerId && recipientId ? recipientId === String(viewerId) : false;
  const status = effectiveGiftCardStatus(card, now);
  const brandMeta = getGiftCardBrand(card.brand);
  // Reveal full code to the recipient or once redeemed; mask while awaiting redemption for the sender
  const showFullCode = isRecipient || status === 'redeemed';

  return {
    id,
    code: showFullCode ? card.code : maskGiftCardCode(card.code),
    codeMasked: !showFullCode,
    brand: card.brand,
    brandName: card.brandName || brandMeta?.name || card.brand,
    tagline: brandMeta?.tagline || 'Gift voucher',
    monogram: brandMeta?.monogram || 'G',
    accent: brandMeta?.accent || '#3b82f6',
    amountPaise: card.amountPaise,
    note: card.note || '',
    status,
    canRedeem: Boolean(isRecipient && status === 'active'),
    isSender,
    isRecipient,
    messageId: card.message ? String(card.message) : null,
    expiresAt: card.expiresAt,
    redeemedAt: card.redeemedAt || null,
    createdAt: card.createdAt,
  };
}
