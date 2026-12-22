import { randomBytes } from 'node:crypto';
import { HttpError } from '../middleware/auth.js';

export const PAYMENT_STATES = Object.freeze({
  INITIATED: 'INITIATED',
  DEBITED: 'DEBITED',
  CREDITED: 'CREDITED',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
  CREDIT_PENDING: 'CREDIT_PENDING',
  REVERSAL_PENDING: 'REVERSAL_PENDING',
  REVERSED: 'REVERSED',
});

export const PER_PAYMENT_LIMIT = 10_000_000; // Rs 1,00,000 in paise
export const DAILY_LIMIT = 10_000_000;       // Rs 1,00,000 in paise

// States whose debit holds money and therefore count toward daily sending limits
export const LIMIT_COUNTED_STATES = Object.freeze([
  PAYMENT_STATES.DEBITED,
  PAYMENT_STATES.CREDITED,
  PAYMENT_STATES.CREDIT_PENDING,
  PAYMENT_STATES.REVERSAL_PENDING,
  PAYMENT_STATES.SUCCESS,
]);

export const ALLOWED_TRANSITIONS = Object.freeze({
  [PAYMENT_STATES.INITIATED]: [PAYMENT_STATES.DEBITED, PAYMENT_STATES.FAILED],
  [PAYMENT_STATES.DEBITED]: [PAYMENT_STATES.CREDITED, PAYMENT_STATES.CREDIT_PENDING],
  [PAYMENT_STATES.CREDIT_PENDING]: [PAYMENT_STATES.CREDITED, PAYMENT_STATES.REVERSAL_PENDING],
  [PAYMENT_STATES.CREDITED]: [PAYMENT_STATES.SUCCESS],
  [PAYMENT_STATES.REVERSAL_PENDING]: [PAYMENT_STATES.REVERSED],
  [PAYMENT_STATES.SUCCESS]: [],
  [PAYMENT_STATES.FAILED]: [],
  [PAYMENT_STATES.REVERSED]: [],
});

export function canTransition(fromState, toState) {
  return Boolean(ALLOWED_TRANSITIONS[fromState]?.includes(toState));
}

export function assertTransition(fromState, toState) {
  if (!canTransition(fromState, toState)) {
    throw new HttpError(409, `Invalid payment state transition: ${fromState} -> ${toState}`);
  }
}

export function statusFromState(state) {
  if (state === PAYMENT_STATES.SUCCESS || state === PAYMENT_STATES.CREDITED) return 'success';
  if (state === PAYMENT_STATES.FAILED) return 'failed';
  if (state === PAYMENT_STATES.REVERSED) return 'reversed';
  return 'pending';
}

export function newTxnId(now = new Date()) {
  const ts = now.getTime().toString(36).toUpperCase();
  const rand = randomBytes(6).toString('hex').toUpperCase();
  return `PS${ts}${rand}`;
}

export function isValidIdempotencyKey(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{4,100}$/.test(value.trim());
}

const REDACTED_KEYS = /(pin|password|pass|cvv|cardnumber|card_number|fullcard|otp|secret|token|authorization)/i;

// Strips sensitive keys recursively before writing any audit/timeline metadata
export function sanitizeMeta(input, depth = 0) {
  if (depth > 4 || input == null) return input;
  if (Array.isArray(input)) return input.map((item) => sanitizeMeta(item, depth + 1));
  if (typeof input !== 'object') return input;
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (REDACTED_KEYS.test(key)) continue;
    out[key] = sanitizeMeta(value, depth + 1);
  }
  return out;
}
