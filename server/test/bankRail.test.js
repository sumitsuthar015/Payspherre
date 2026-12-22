import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.BANK_WEBHOOK_SECRET ||= 'test-bank-webhook-secret-123456';
process.env.NODE_ENV ||= 'test';

const [
  { createApp },
  {
    generateBankRef,
    generateRrn,
    generateUtr,
    RESPONSE_CODES,
    responseCodeForState,
    signBankWebhook,
    verifyBankWebhookSignature,
  },
  { createHttpBankAdapter },
] = await Promise.all([
  import('../src/app.js'),
  import('../src/utils/bankProtocol.js'),
  import('../src/services/providers/httpBank.js'),
]);

function serve(t) {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return new Promise((resolve) => server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api`)));
}

test('bank protocol generates valid 12-digit RRN, UTR, refs, and response codes', () => {
  const rrn = generateRrn(new Date('2026-12-22T18:30:00Z'));
  assert.match(rrn, /^\d{12}$/);
  assert.match(generateUtr('SAHY'), /^SAHY[A-F0-9]{12}$/);
  assert.match(generateBankRef('DBT'), /^DBT-[A-F0-9]{10}$/);
  assert.equal(responseCodeForState('SUCCESS'), RESPONSE_CODES.SUCCESS);
  assert.equal(responseCodeForState('CREDIT_PENDING'), RESPONSE_CODES.PENDING);
  assert.equal(responseCodeForState('REVERSED'), RESPONSE_CODES.REVERSED);
  assert.equal(responseCodeForState('FAILED', 'Wrong UPI PIN'), RESPONSE_CODES.INVALID_PIN);
  assert.equal(responseCodeForState('FAILED', 'Account is frozen'), RESPONSE_CODES.ACCOUNT_INACTIVE);
  assert.equal(responseCodeForState('FAILED', 'Insufficient balance'), RESPONSE_CODES.DEBIT_FAILED);
});

test('bank webhook signature verification blocks tampering, wrong secret, and expired timestamps', () => {
  const secret = 'webhook-secret-xyz';
  const raw = JSON.stringify({ eventId: 'evt-1', eventType: 'CREDIT_CONFIRMED', txnId: 'PS-123' });
  const now = 1_700_000_000;
  const sig = signBankWebhook(raw, now, secret);

  assert.equal(verifyBankWebhookSignature({ rawBody: raw, timestampHeader: now, signatureHeader: sig, secret, nowSec: now + 30 }).ok, true);
  assert.equal(verifyBankWebhookSignature({ rawBody: raw + ' ', timestampHeader: now, signatureHeader: sig, secret, nowSec: now }).ok, false);
  assert.equal(verifyBankWebhookSignature({ rawBody: raw, timestampHeader: now, signatureHeader: sig, secret: 'wrong', nowSec: now }).ok, false);
  assert.equal(verifyBankWebhookSignature({ rawBody: raw, timestampHeader: now - 301, signatureHeader: sig, secret, nowSec: now }).ok, false);
  assert.equal(verifyBankWebhookSignature({ rawBody: raw, timestampHeader: 'bad', signatureHeader: sig, secret, nowSec: now }).ok, false);
});

test('httpBank adapter requires BANK_API_URL, signs requests, and maps 202 to pending', async () => {
  assert.throws(() => createHttpBankAdapter({ baseUrl: '' }), /BANK_API_URL/);

  const calls = [];
  const adapter = createHttpBankAdapter({
    baseUrl: 'https://bank-rail.example.test',
    apiKey: 'secret-key',
    webhookSecret: 'hook-secret',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/rails/credit')) {
        return new Response(JSON.stringify({ responseCode: '91', bankRefId: 'EXT-1' }), { status: 202 });
      }
      return new Response(JSON.stringify({ responseCode: '00', bankRefId: 'EXT-2' }), { status: 200 });
    },
  });

  const creditRes = await adapter.credit({ txnId: 'PS-TEST', amountPaise: 500 });
  assert.equal(creditRes.pending, true);
  assert.equal(creditRes.responseCode, '91');
  assert.equal(calls[0].init.headers['Idempotency-Key'], 'PS-TEST:credit');
  assert.match(calls[0].init.headers['X-Bank-Signature'], /^[a-f0-9]{64}$/);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer secret-key');

  const debitRes = await adapter.debit({ txnId: 'PS-TEST', amountPaise: 500 });
  assert.equal(debitRes.pending, false);
  assert.equal(debitRes.responseCode, '00');
});

test('POST /api/upi/webhooks/bank rejects unsigned, tampered, expired, and unsupported events', async (t) => {
  const base = await serve(t);
  const bodyObj = { eventId: 'evt-bad-1', eventType: 'CREDIT_CONFIRMED', txnId: 'PS-MISSING' };
  const raw = JSON.stringify(bodyObj);
  const ts = Math.floor(Date.now() / 1000);
  const secret = process.env.BANK_WEBHOOK_SECRET;

  // Missing signature
  const missing = await fetch(`${base}/upi/webhooks/bank`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw,
  });
  assert.equal(missing.status, 401);

  // Tampered body
  const sig = signBankWebhook(raw, ts, secret);
  const tampered = await fetch(`${base}/upi/webhooks/bank`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': String(ts), 'X-Bank-Signature': sig },
    body: JSON.stringify({ ...bodyObj, txnId: 'PS-TAMPERED' }),
  });
  assert.equal(tampered.status, 401);

  // Expired timestamp
  const oldTs = ts - 600;
  const oldSig = signBankWebhook(raw, oldTs, secret);
  const expired = await fetch(`${base}/upi/webhooks/bank`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': String(oldTs), 'X-Bank-Signature': oldSig },
    body: raw,
  });
  assert.equal(expired.status, 401);

  // Unsupported eventType (valid signature passes auth, then rejected 400)
  const badObj = { eventId: 'evt-bad-2', eventType: 'UNKNOWN_EVENT', txnId: 'PS-MISSING' };
  const badRaw = JSON.stringify(badObj);
  const badSig = signBankWebhook(badRaw, ts, secret);
  const unsupported = await fetch(`${base}/upi/webhooks/bank`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': String(ts), 'X-Bank-Signature': badSig },
    body: badRaw,
  });
  assert.equal(unsupported.status, 400);
});
