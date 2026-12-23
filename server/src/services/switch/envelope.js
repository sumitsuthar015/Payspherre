// Signed inter-service message envelopes for Payer PSP <-> Demo NPCI Switch <-> Bank Nodes.
// Uses per-pair HMAC-SHA256 secrets, ±5 min timestamp freshness, unique msgId, and strict PIN redaction.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sanitizeMeta } from '../../utils/paymentStates.js';

const HEX_64_RE = /^[a-f0-9]{64}$/i;
const DEFAULT_TOLERANCE_SEC = 300;

export const SERVICE_IDS = Object.freeze({
  PAYER_PSP: 'PAYER_PSP',
  NPCI_SWITCH: 'NPCI_SWITCH',
});

export function newMsgId(prefix = 'MSG') {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomBytes(5).toString('hex').toUpperCase()}`;
}

export function newSwitchRefId() {
  return `SW-${Date.now().toString(36).toUpperCase()}-${randomBytes(5).toString('hex').toUpperCase()}`;
}

// Canonical pair secret: prefers explicit env var, falls back to domain-separated derivation from SESSION_SECRET
export function secretForPair(source, target, explicitSecret) {
  if (explicitSecret) return explicitSecret;
  const pair = [String(source).toUpperCase(), String(target).toUpperCase()].sort().join('_');
  const envKey = `${pair}_SECRET`;
  if (process.env[envKey]) return process.env[envKey];
  const base = process.env.SESSION_SECRET;
  if (!base) throw new Error(`${envKey} or SESSION_SECRET must be set to sign inter-service messages`);
  return createHmac('sha256', base).update(`paysphere-svc-pair:${pair}`).digest('hex');
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function canonicalEnvelopeText(env) {
  return [
    'v1',
    env.msgId,
    env.msgType,
    env.source,
    env.target,
    env.txnId,
    env.rrn || '',
    env.idempotencyKey || '',
    String(env.timestamp),
    stableStringify(env.payload ?? {}),
  ].join('|');
}

export function createSignedEnvelope({
  msgType,
  source,
  target,
  txnId,
  rrn = '',
  idempotencyKey = '',
  payload = {},
  msgId = newMsgId(msgType.slice(0, 4).toUpperCase()),
  timestamp = Math.floor(Date.now() / 1000),
  secret,
}) {
  const base = { msgId, msgType, source, target, txnId, rrn, idempotencyKey, timestamp, payload };
  const key = secretForPair(source, target, secret);
  const signature = createHmac('sha256', key).update(canonicalEnvelopeText(base)).digest('hex');
  return { ...base, signature };
}

export function verifyEnvelope(envelope, {
  expectedSource,
  expectedTarget,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = DEFAULT_TOLERANCE_SEC,
  secret,
} = {}) {
  if (!envelope || typeof envelope !== 'object') return { ok: false, error: 'Missing service envelope' };
  const { msgId, msgType, source, target, txnId, timestamp, signature } = envelope;
  if (!msgId || !msgType || !source || !target || !txnId) {
    return { ok: false, error: 'Incomplete service envelope' };
  }
  if (expectedSource && source !== expectedSource) {
    return { ok: false, error: `Unexpected envelope source: ${source}` };
  }
  if (expectedTarget && target !== expectedTarget) {
    return { ok: false, error: `Unexpected envelope target: ${target}` };
  }
  if (!Number.isInteger(timestamp) || Math.abs(nowSec - timestamp) > toleranceSec) {
    return { ok: false, error: 'Service envelope timestamp expired' };
  }
  if (typeof signature !== 'string' || !HEX_64_RE.test(signature)) {
    return { ok: false, error: 'Missing or invalid service signature' };
  }
  const key = secretForPair(source, target, secret);
  const expected = createHmac('sha256', key).update(canonicalEnvelopeText(envelope)).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signature.toLowerCase(), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, error: 'Service envelope signature mismatch' };
  }
  return { ok: true };
}

export function redactEnvelopeMeta(payload) {
  return sanitizeMeta(payload);
}
