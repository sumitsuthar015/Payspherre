// Per-bank circuit breaker (CLOSED -> OPEN -> HALF_OPEN) for the Demo NPCI Switch.
// Fails fast straight to CREDIT_PENDING when a bank node suffers repeated transient outages.
import { BANKS } from '../../utils/lib.js';

export const BREAKER_STATES = Object.freeze({
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
});

export function createCircuitBreaker({
  failureThreshold = 3,
  resetTimeoutMs = 30_000,
  nowFn = () => Date.now(),
} = {}) {
  let state = BREAKER_STATES.CLOSED;
  let consecutiveFailures = 0;
  let openedAt = null;
  let lastError = null;
  let halfOpenProbeInFlight = false;

  function maybeTransitionToHalfOpen(now) {
    if (state === BREAKER_STATES.OPEN && openedAt !== null && now - openedAt >= resetTimeoutMs) {
      state = BREAKER_STATES.HALF_OPEN;
      halfOpenProbeInFlight = false;
    }
  }

  function canAttempt() {
    const now = nowFn();
    maybeTransitionToHalfOpen(now);
    if (state === BREAKER_STATES.CLOSED) return true;
    if (state === BREAKER_STATES.HALF_OPEN) {
      if (halfOpenProbeInFlight) return false;
      halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }

  function recordSuccess() {
    state = BREAKER_STATES.CLOSED;
    consecutiveFailures = 0;
    openedAt = null;
    lastError = null;
    halfOpenProbeInFlight = false;
  }

  function recordFailure(reason = 'Bank node unreachable') {
    const now = nowFn();
    consecutiveFailures += 1;
    lastError = String(reason).slice(0, 160);
    halfOpenProbeInFlight = false;
    if (state === BREAKER_STATES.HALF_OPEN || consecutiveFailures >= failureThreshold) {
      state = BREAKER_STATES.OPEN;
      openedAt = now;
    }
  }

  function reset() {
    recordSuccess();
  }

  function snapshot() {
    const now = nowFn();
    maybeTransitionToHalfOpen(now);
    return {
      state,
      consecutiveFailures,
      openedAt: openedAt ? new Date(openedAt).toISOString() : null,
      retryAfterMs: state === BREAKER_STATES.OPEN && openedAt !== null ? Math.max(0, resetTimeoutMs - (now - openedAt)) : 0,
      lastError,
    };
  }

  return { canAttempt, recordSuccess, recordFailure, reset, snapshot };
}

const breakers = new Map(BANKS.map((b) => [b.code, createCircuitBreaker()]));

function breakerFor(bankCode) {
  const code = String(bankCode || '').toUpperCase();
  let b = breakers.get(code);
  if (!b) {
    b = createCircuitBreaker();
    breakers.set(code, b);
  }
  return b;
}

export const canAttemptBank = (bankCode) => breakerFor(bankCode).canAttempt();
export const recordBankSuccess = (bankCode) => breakerFor(bankCode).recordSuccess();
export const recordBankFailure = (bankCode, reason) => breakerFor(bankCode).recordFailure(reason);

export function getBreakerSnapshot() {
  const out = {};
  for (const [code, breaker] of breakers.entries()) {
    out[code] = breaker.snapshot();
  }
  return out;
}

export function resetBreakers(bankCode) {
  if (bankCode) {
    breakerFor(bankCode).reset();
    return getBreakerSnapshot();
  }
  for (const breaker of breakers.values()) breaker.reset();
  return getBreakerSnapshot();
}
