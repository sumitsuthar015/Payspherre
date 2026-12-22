// Injectable clock for deterministic T+1 / T+5 reversal and compensation testing.
export const DAY_MS = 86_400_000;

let offsetMs = 0;

export function now() {
  return new Date(Date.now() + offsetMs);
}

export function advanceClockMs(ms) {
  if (!Number.isFinite(ms)) throw new Error('Clock offset must be finite');
  offsetMs += ms;
  return now();
}

export function advanceClockDays(days) {
  if (!Number.isFinite(days)) throw new Error('Days must be finite');
  return advanceClockMs(days * DAY_MS);
}

export function resetClock() {
  offsetMs = 0;
  return now();
}

export function getClockState() {
  return { offsetMs, currentTime: now().toISOString(), simulated: offsetMs !== 0 };
}

// Reversal SLA deadlines: T+1 day for person payments, T+5 days for merchant payments
export function reversalDeadlineFor(createdAt, isMerchantPayment = false) {
  const base = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
  const days = isMerchantPayment ? 5 : 1;
  return new Date(base + days * DAY_MS);
}

// Rs 100 (10,000 paise) per started day after the deadline expires; returns delta to avoid double payment
export const DAILY_COMPENSATION_PAISE = 10_000;

export function calculateLateCompensationPaise(dueAt, currentTime = now(), paidSoFarPaise = 0) {
  if (!dueAt) return { overdueDays: 0, totalDuePaise: 0, deltaPaise: 0 };
  const dueMs = dueAt instanceof Date ? dueAt.getTime() : new Date(dueAt).getTime();
  const curMs = currentTime instanceof Date ? currentTime.getTime() : new Date(currentTime).getTime();
  if (curMs <= dueMs) return { overdueDays: 0, totalDuePaise: 0, deltaPaise: 0 };
  const overdueDays = Math.ceil((curMs - dueMs) / DAY_MS);
  const totalDuePaise = overdueDays * DAILY_COMPENSATION_PAISE;
  const deltaPaise = Math.max(0, totalDuePaise - (paidSoFarPaise || 0));
  return { overdueDays, totalDuePaise, deltaPaise };
}
