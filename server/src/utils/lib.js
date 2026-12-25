import { randomInt } from 'node:crypto';

// Invented banks only: this is a demo
// Date of birth as YYYY-MM-DD. Returns the Date, or null when it is not a real past date.
export function parseDob(value, now = new Date()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return null;
  if (d.getUTCFullYear() < 1900 || d > now) return null;
  return d;
}

// True when the person has turned 18 (UPI and the demo bank are for adults only)
export function isAdult(dob, now = new Date()) {
  if (!(dob instanceof Date) || Number.isNaN(dob.getTime())) return false;
  const eighteen = new Date(Date.UTC(dob.getUTCFullYear() + 18, dob.getUTCMonth(), dob.getUTCDate()));
  return eighteen <= now;
}

export const BANKS = [
  { code: 'SAHY', name: 'Sahyadri Demo Bank' },
  { code: 'KONK', name: 'Konkan Demo Bank' },
  { code: 'NILA', name: 'Nila Demo Bank' },
];

export const digits = (n) => Array.from({ length: n }, () => randomInt(10)).join('');

export function luhnCheckDigit(body) {
  let sum = 0;
  [...body].reverse().forEach((c, i) => {
    let d = Number(c);
    if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  });
  return String((10 - (sum % 10)) % 10);
}

// Starts with 9999 so it is recognisably fake
export function newCard(now = new Date()) {
  const body = '9999' + digits(11);
  return {
    number: body + luhnCheckDigit(body),
    expiry: `${String(now.getMonth() + 1).padStart(2, '0')}/${String((now.getFullYear() + 5) % 100).padStart(2, '0')}`,
    cvv: digits(3),
  };
}

export const newAccountNumber = () => '50' + digits(10);
export const ifscFor = (code) => `${code}0000001`;

// Money is always a whole number of paise; cap is Rs 10,00,000 per request
export const isValidPaise = (v) => Number.isSafeInteger(v) && v > 0 && v <= 100_000_000;

export const makeUpiId = (name, suffix) =>
  `${name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 12) || 'user'}.${suffix}@paysphere`;

export const UPI_HANDLES = Object.freeze(['paysphere', 'sahy', 'konk', 'nila']);
const RESERVED_ALIASES = new Set(['admin', 'support', 'paysphere', 'npci', 'bank', 'staff', 'system', 'official', 'help', 'root']);

export function normalizeCustomUpiId(rawAlias, rawHandle = 'paysphere') {
  const alias = String(rawAlias || '').trim().toLowerCase();
  const handle = String(rawHandle || 'paysphere').trim().toLowerCase().replace(/^@/, '');
  if (!UPI_HANDLES.includes(handle)) return { ok: false, error: `Choose handle: ${UPI_HANDLES.map((h) => `@${h}`).join(', ')}` };
  if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(alias)) {
    return { ok: false, error: 'Alias must be 3–24 letters, digits, dots, hyphens, or underscores' };
  }
  if (RESERVED_ALIASES.has(alias)) return { ok: false, error: 'This alias is reserved' };
  return { ok: true, upiId: `${alias}@${handle}` };
}

export const cardMatches = (card, last6, expiry) => card.number.slice(-6) === last6 && card.expiry === expiry;
export const isPin = (v) => typeof v === 'string' && /^\d{6}$/.test(v);

// Made-up providers and plans. "pattern" checks the customer's reference number
const plan = (id, rupees, text) => ({ id, amountPaise: rupees * 100, text });
export const BILLERS = {
  mobile: {
    title: 'Mobile recharge', mode: 'plan', label: '10-digit mobile number', pattern: '\\d{10}',
    providers: ['Airwave Demo', 'BlueCell Demo', 'Indus Demo Mobile'],
    plans: [plan('m199', 199, '28 days · 1.5 GB/day · Unlimited calls'), plan('m299', 299, '28 days · 2 GB/day · Unlimited calls'),
      plan('m719', 719, '84 days · 1.5 GB/day · Unlimited calls'), plan('m99', 99, '14 days · 2 GB data · Talktime')],
  },
  electricity: {
    title: 'Electricity bill', mode: 'bill', label: 'Consumer number (8 to 12 digits)', pattern: '\\d{8,12}',
    providers: ['Sahyadri Demo Power', 'Konkan Demo Electric', 'Metro Demo Energy'],
  },
  fastag: {
    title: 'FASTag recharge', mode: 'amount', label: 'Vehicle number, like MH01AB1234', pattern: '[A-Z]{2}\\d{2}[A-Z]{1,2}\\d{4}',
    providers: ['Highway Demo FASTag', 'Expressway Demo Tag'],
  },
  dth: {
    title: 'DTH recharge', mode: 'amount', label: '10-digit subscriber ID', pattern: '\\d{10}',
    providers: ['SkyDish Demo', 'HomeView Demo TV'],
  },
  water: {
    title: 'Water bill', mode: 'bill', label: 'Connection number (6 to 10 digits)', pattern: '\\d{6,10}',
    providers: ['City Demo Water Board'],
  },
  broadband: {
    title: 'Broadband bill', mode: 'plan', label: 'Account ID (6 to 12 letters or digits)', pattern: '[A-Z0-9]{6,12}',
    providers: ['FiberNest Demo', 'SkyLink Demo Broadband'],
    plans: [plan('b499', 499, '40 Mbps · 1 month'), plan('b799', 799, '100 Mbps · 1 month'), plan('b1199', 1199, '300 Mbps · 1 month')],
  },
};
export const isBillRef = (type, ref) =>
  Object.hasOwn(BILLERS, type) && new RegExp(`^(?:${BILLERS[type].pattern})$`).test(ref);

// Invented bill that stays the same for one consumer number during one month
export function demoBill(provider, reference, now = new Date()) {
  const month = now.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const seed = [...`${provider}${reference}${month}`].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return { month, units: 60 + (seed % 240), amountPaise: (60 + (seed % 240)) * 850 };
}

// Pure BBPS reminder calculator from a user's past successful bill payments
export function computeBillReminders(pastBills = [], paidThisMonthKeys = new Set(), now = new Date()) {
  const providerType = new Map();
  for (const [type, cfg] of Object.entries(BILLERS)) {
    if (!['electricity', 'water', 'broadband', 'mobile', 'dth'].includes(type)) continue;
    for (const p of cfg.providers) providerType.set(p, type);
  }
  const istNow = new Date(now.getTime() + 330 * 60_000);
  const year = istNow.getUTCFullYear();
  const monthIdx = istNow.getUTCMonth();
  const todayDay = istNow.getUTCDate();
  const todayUtcMs = Date.UTC(year, monthIdx, todayDay) - 330 * 60_000;

  const seen = new Set();
  const reminders = [];
  for (const row of pastBills) {
    const provider = row.payeeName;
    const reference = row.note;
    const type = providerType.get(provider);
    if (!type || !reference) continue;
    const dedupKey = `${provider}|${reference}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    if (paidThisMonthKeys.has(dedupKey)) continue;

    // Deterministic monthly due day (1..28) per consumer account
    const seed = [...dedupKey].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 13);
    const dueDay = 1 + (seed % 28);
    const dueUtcMs = Date.UTC(year, monthIdx, dueDay) - 330 * 60_000;
    const daysLeft = Math.round((dueUtcMs - todayUtcMs) / 86_400_000);
    const cfg = BILLERS[type];
    const bill = cfg.mode === 'bill' ? demoBill(provider, reference, now) : null;
    const status = daysLeft < 0 ? 'overdue' : daysLeft === 0 ? 'due_today' : daysLeft <= 7 ? 'due_soon' : 'upcoming';
    reminders.push({
      type,
      title: cfg.title,
      provider,
      reference,
      amountPaise: bill ? bill.amountPaise : row.amountPaise,
      month: bill ? bill.month : istNow.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      dueAt: new Date(dueUtcMs).toISOString(),
      daysLeft,
      status,
    });
  }
  return reminders.sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 5);
}
