import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { PER_PAYMENT_LIMIT } from './paymentStates.js';

export const QR_MIN_PAISE = 100;
const MAX_QR_LENGTH = 1000;
const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const UPI_ID_RE = /^[a-z0-9._-]{2,64}@paysphere$/;
const HEX_64_RE = /^[a-f0-9]{64}$/i;

export function newQrRef() {
  return `QR-${randomBytes(8).toString('hex').toUpperCase()}`;
}

export function formatAmountRupees(amountPaise) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) return '';
  const rupees = Math.floor(amountPaise / 100);
  const paise = String(amountPaise % 100).padStart(2, '0');
  return `${rupees}.${paise}`;
}

// Parse decimal rupee string directly to integer paise (avoids floating-point rounding drift)
export function parseAmountToPaise(raw) {
  if (raw == null || raw === '') return null;
  const trimmed = String(raw).trim();
  if (!AMOUNT_RE.test(trimmed)) return NaN;
  const [whole, frac = ''] = trimmed.split('.');
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise)) return NaN;
  return paise;
}

// Parse upi://pay?pa=...&pn=...&mc=...&am=...&tr=...&sign=...&cu=INR
export function parseUpiQrUri(raw) {
  if (typeof raw !== 'string') return { ok: false, code: 'UNREADABLE', error: 'Unreadable QR code' };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_QR_LENGTH) {
    return { ok: false, code: 'UNREADABLE', error: 'Unreadable QR code' };
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, code: 'UNREADABLE', error: 'Unreadable QR code' };
  }
  const host = (url.hostname || url.host || '').toLowerCase();
  if (url.protocol !== 'upi:' || host !== 'pay') {
    return { ok: false, code: 'UNREADABLE', error: 'Not a valid UPI payment QR code' };
  }
  const paRaw = url.searchParams.get('pa');
  const pa = typeof paRaw === 'string' ? paRaw.trim().toLowerCase() : '';
  if (!UPI_ID_RE.test(pa)) {
    return { ok: false, code: 'UNREADABLE', error: 'This is not a valid PaySphere QR code' };
  }
  const cuRaw = url.searchParams.get('cu');
  const cu = cuRaw ? cuRaw.trim().toUpperCase() : 'INR';
  if (cu !== 'INR') {
    return { ok: false, code: 'UNREADABLE', error: 'Only INR QR codes are supported' };
  }
  const amRaw = url.searchParams.get('am');
  let amountPaise = null;
  if (amRaw !== null && amRaw.trim() !== '') {
    amountPaise = parseAmountToPaise(amRaw);
    if (!Number.isSafeInteger(amountPaise) || amountPaise < QR_MIN_PAISE || amountPaise > PER_PAYMENT_LIMIT) {
      return { ok: false, code: 'UNREADABLE', error: 'QR code contains an invalid payment amount' };
    }
  }
  const pnRaw = url.searchParams.get('pn');
  const mcRaw = url.searchParams.get('mc');
  const trRaw = url.searchParams.get('tr');
  const signRaw = url.searchParams.get('sign');
  return {
    ok: true,
    data: {
      pa,
      pn: pnRaw ? pnRaw.trim().slice(0, 100) : null,
      mc: mcRaw ? mcRaw.trim().slice(0, 10) : null,
      amRaw: amRaw ? amRaw.trim() : null,
      amountPaise,
      tr: trRaw ? trRaw.trim().slice(0, 64) : null,
      sign: signRaw ? signRaw.trim() : null,
      cu,
    },
  };
}

function getSigningSecret(explicitSecret) {
  const secret = explicitSecret || process.env.QR_SIGNING_SECRET || process.env.SESSION_SECRET;
  if (!secret) throw new Error('QR_SIGNING_SECRET or SESSION_SECRET must be set to sign QR codes');
  return secret;
}

// Canonical signed payload covers authoritative server-issued identity & lock fields (never untrusted pn/mc)
export function canonicalQrPayload({ pa, amountPaise = null, tr, mode }) {
  const normalizedPa = String(pa || '').trim().toLowerCase();
  const normalizedAmount = amountPaise == null ? '' : String(amountPaise);
  return `v1|${String(mode || '').toUpperCase()}|${normalizedPa}|${normalizedAmount}|${String(tr || '')}`;
}

export function signQrPayload(fields, explicitSecret) {
  const payload = canonicalQrPayload(fields);
  return createHmac('sha256', getSigningSecret(explicitSecret)).update(payload).digest('hex');
}

export function verifyQrSignature(fields, providedSign, explicitSecret) {
  if (typeof providedSign !== 'string' || !HEX_64_RE.test(providedSign)) return false;
  const expected = signQrPayload(fields, explicitSecret);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(providedSign.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function buildUpiQrUri({ pa, pn, mc, amountPaise = null, tr, sign }) {
  const query = new URLSearchParams({ pa: pa.toLowerCase() });
  if (pn) query.set('pn', pn);
  if (mc) query.set('mc', mc);
  if (amountPaise != null) query.set('am', formatAmountRupees(amountPaise));
  query.set('cu', 'INR');
  if (tr) query.set('tr', tr);
  if (sign) query.set('sign', sign);
  return `upi://pay?${query.toString()}`;
}

export function detectSpoofedQrClaims(parsed, customer) {
  const spoofedFields = [];
  const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (parsed.pn && norm(parsed.pn) !== norm(customer.name)) {
    spoofedFields.push('name');
  }
  const serverMcc = customer.merchantCode ? String(customer.merchantCode).trim() : '';
  if (parsed.mc && String(parsed.mc).trim() !== serverMcc) {
    spoofedFields.push('mcc');
  }
  return spoofedFields;
}
