// External HTTP bank/PSP rail adapter (activated with BANK_PROVIDER=http).
// Sends HMAC-signed JSON requests with Idempotency-Key and handles 202 Accepted (PENDING) responses.
import { HttpError } from '../../middleware/auth.js';
import { RESPONSE_CODES, signBankWebhook } from '../../utils/bankProtocol.js';

export const providerName = 'http';

export function createHttpBankAdapter({
  baseUrl = process.env.BANK_API_URL,
  apiKey = process.env.BANK_API_KEY,
  webhookSecret = process.env.BANK_WEBHOOK_SECRET || process.env.SESSION_SECRET,
  timeoutMs = Number(process.env.BANK_API_TIMEOUT_MS || 8000),
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!baseUrl) {
    throw new Error('BANK_API_URL must be configured when BANK_PROVIDER=http');
  }
  const normalizedBase = baseUrl.replace(/\/$/, '');

  async function callBank(path, { method = 'POST', body = null, idempotencyKey = null } = {}) {
    const rawBody = body === null ? '' : JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      'Content-Type': 'application/json',
      'X-Request-Timestamp': ts,
      ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
      ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
      ...(webhookSecret && { 'X-Bank-Signature': signBankWebhook(rawBody, ts, webhookSecret) }),
    };

    let response;
    try {
      response = await fetchImpl(`${normalizedBase}${path}`, {
        method,
        headers,
        body: method === 'GET' ? undefined : rawBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // Timeout or network failure MUST be treated as PENDING by callers, never silently failed after debit
      const error = new HttpError(504, err?.name === 'TimeoutError' ? 'Bank rail timed out; status pending' : 'Bank rail unreachable');
      error.responseCode = RESPONSE_CODES.PENDING;
      throw error;
    }

    const data = await response.json().catch(() => ({}));
    if (response.status === 202) {
      return { pending: true, responseCode: data.responseCode || RESPONSE_CODES.PENDING, ...data };
    }
    if (!response.ok) {
      const error = new HttpError(response.status, data.error || 'Bank rail rejected request');
      error.responseCode = data.responseCode || RESPONSE_CODES.DEBIT_FAILED;
      throw error;
    }
    return { pending: false, responseCode: data.responseCode || RESPONSE_CODES.SUCCESS, ...data };
  }

  return {
    providerName: 'http',
    callBank,
    debit: (payload) => callBank('/rails/debit', { body: payload, idempotencyKey: `${payload.txnId}:debit` }),
    credit: (payload) => callBank('/rails/credit', { body: payload, idempotencyKey: `${payload.txnId}:credit` }),
    reverse: (payload) => callBank('/rails/reverse', { body: payload, idempotencyKey: `${payload.txnId}:reverse` }),
    checkStatus: ({ txnId, rrn }) =>
      callBank(`/rails/status?txnId=${encodeURIComponent(txnId)}${rrn ? `&rrn=${encodeURIComponent(rrn)}` : ''}`, { method: 'GET' }),
    freezeAccount: (customerId, accountId) =>
      callBank(`/accounts/${encodeURIComponent(accountId)}/freeze`, { body: { customerId } }),
  };
}
