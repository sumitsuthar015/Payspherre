const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;

export function parseAmountToRupeesString(raw) {
  if (raw == null || raw === '') return '';
  const trimmed = String(raw).trim();
  if (!AMOUNT_RE.test(trimmed)) return '';
  const [whole, frac = ''] = trimmed.split('.');
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise) || paise < 100 || paise > 100_000_000) return '';
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;
}

export function paiseToInput(amountPaise) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) return '';
  const whole = Math.floor(amountPaise / 100);
  const frac = amountPaise % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}

// Same link style that UPI QR codes use (server signs authoritative QRs via POST /upi/qr)
export const makeQrText = (upiId, name, amount = '') => {
  const query = new URLSearchParams({ pa: upiId, pn: name, cu: 'INR' });
  const fixedAmount = parseAmountToRupeesString(amount);
  if (fixedAmount) query.set('am', fixedAmount);
  return `upi://pay?${query.toString()}`;
};

// Client-side pre-parse for upi://pay (pa, pn, mc, am, tr, sign).
// Server verification (POST /upi/qr/verify) is ALWAYS authoritative; never trust pn or mc here.
export function readQrText(text) {
  if (typeof text !== 'string') return null;
  const raw = text.trim();
  if (!raw || raw.length > 1000) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  const host = (url.hostname || url.host || '').toLowerCase();
  if (url.protocol !== 'upi:' || host !== 'pay') return null;
  const pa = url.searchParams.get('pa')?.trim().toLowerCase();
  if (!pa || !pa.endsWith('@paysphere')) return null;
  const amRaw = url.searchParams.get('am');
  const amount = amRaw ? parseAmountToRupeesString(amRaw) : '';
  return {
    raw,
    to: pa,
    pn: url.searchParams.get('pn')?.trim() || '',
    mc: url.searchParams.get('mc')?.trim() || '',
    amount,
    tr: url.searchParams.get('tr')?.trim() || '',
    sign: url.searchParams.get('sign')?.trim() || '',
  };
}
