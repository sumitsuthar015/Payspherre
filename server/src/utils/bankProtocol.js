import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const RESPONSE_CODES = Object.freeze({
  SUCCESS: '00',
  PENDING: '91',
  DEBIT_FAILED: 'U30',
  INVALID_PIN: 'ZM',
  RISK_BLOCKED: 'U16',
  QR_INVALID: 'XQ',
  ACCOUNT_INACTIVE: 'BR',
  REVERSED: 'RB',
});

export function responseCodeForState(state, reason = '') {
  if (state === 'SUCCESS' || state === 'CREDITED') return RESPONSE_CODES.SUCCESS;
  if (state === 'REVERSED') return RESPONSE_CODES.REVERSED;
  if (state === 'CREDIT_PENDING' || state === 'REVERSAL_PENDING' || state === 'DEBITED') return RESPONSE_CODES.PENDING;
  const text = String(reason || '').toLowerCase();
  if (text.includes('pin')) return RESPONSE_CODES.INVALID_PIN;
  if (text.includes('blocked')) return RESPONSE_CODES.RISK_BLOCKED;
  if (text.includes('qr')) return RESPONSE_CODES.QR_INVALID;
  if (text.includes('active') || text.includes('frozen') || text.includes('closed')) return RESPONSE_CODES.ACCOUNT_INACTIVE;
  return RESPONSE_CODES.DEBIT_FAILED;
}

// 12-digit NPCI-style Retrieval Reference Number (Y + DDD + HH + 6 random digits)
export function generateRrn(date = new Date()) {
  const y = String(date.getUTCFullYear()).slice(-1);
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const doy = String(Math.floor((date.getTime() - start) / 86_400_000)).padStart(3, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const rand = String(randomInt(0, 1_000_000)).padStart(6, '0');
  return `${y}${doy}${hh}${rand}`;
}

export function generateBankRef(prefix = 'BNK') {
  return `${prefix}-${randomBytes(5).toString('hex').toUpperCase()}`;
}

export function generateUtr(bankCode = 'PSHY') {
  const code = String(bankCode || 'PSHY').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 4).padEnd(4, 'X');
  return `${code}${randomBytes(6).toString('hex').toUpperCase()}`;
}

const HEX_64_RE = /^[a-f0-9]{64}$/i;

export function signBankWebhook(rawBody, timestampSec, secret) {
  if (!secret) throw new Error('BANK_WEBHOOK_SECRET or SESSION_SECRET must be set');
  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  return createHmac('sha256', secret).update(`${timestampSec}.${bodyStr}`).digest('hex');
}

export function verifyBankWebhookSignature({
  rawBody,
  timestampHeader,
  signatureHeader,
  secret,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = 300,
}) {
  if (!secret) return { ok: false, error: 'Webhook secret not configured' };
  const ts = Number(timestampHeader);
  if (!Number.isInteger(ts) || ts <= 0) return { ok: false, error: 'Missing or invalid webhook timestamp' };
  if (Math.abs(nowSec - ts) > toleranceSec) return { ok: false, error: 'Webhook timestamp expired or skewed' };
  if (typeof signatureHeader !== 'string' || !HEX_64_RE.test(signatureHeader)) {
    return { ok: false, error: 'Missing or invalid webhook signature' };
  }
  const expected = signBankWebhook(rawBody, ts, secret);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signatureHeader.toLowerCase(), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, error: 'Invalid webhook signature' };
  }
  return { ok: true };
}
