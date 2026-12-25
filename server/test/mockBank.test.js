import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createMockBankServer } from '../src/scripts/mockBankServer.js';
import { createHttpBankAdapter } from '../src/services/providers/httpBank.js';
import { verifyBankWebhookSignature } from '../src/utils/bankProtocol.js';

const SECRET = 'mock-bank-test-hmac-secret-12345';
const API_KEY = 'mock-bank-test-api-key';

async function startEphemeral(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

test('httpBank adapter integrates end-to-end with mockBankServer (signed rails, idempotency, 202 webhook, timeout, freeze)', async (t) => {
  const receivedWebhooks = [];
  let resolveWebhook;
  const webhookPromise = new Promise((resolve) => { resolveWebhook = resolve; });

  const hookApp = express();
  hookApp.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  hookApp.post('/api/upi/webhooks/bank', (req, res) => {
    const check = verifyBankWebhookSignature({
      rawBody: req.rawBody,
      timestampHeader: req.get('X-Webhook-Timestamp'),
      signatureHeader: req.get('X-Bank-Signature'),
      secret: SECRET,
    });
    if (!check.ok) return res.status(401).json({ error: check.error });
    receivedWebhooks.push(req.body);
    resolveWebhook?.(req.body);
    res.json({ ok: true });
  });
  const hookServer = http.createServer(hookApp);
  const hookBase = await startEphemeral(hookServer);

  const mockBank = createMockBankServer({
    bankCode: 'TEST',
    apiKey: API_KEY,
    webhookSecret: SECRET,
    webhookUrl: `${hookBase}/api/upi/webhooks/bank`,
    defaultAsyncDelayMs: 30,
  });
  const bankBase = await startEphemeral(mockBank.server);

  t.after(async () => {
    await mockBank.close();
    await new Promise((r) => hookServer.close(r));
  });

  const adapter = createHttpBankAdapter({
    baseUrl: bankBase,
    apiKey: API_KEY,
    webhookSecret: SECRET,
    timeoutMs: 500,
  });

  // 1. Signed debit + idempotent replay returns same bankRefId
  const debit1 = await adapter.debit({ txnId: 'PS-EXT-1', rrn: '600101000001', fromAccountId: 'acct-1', amountPaise: 50_000 });
  assert.equal(debit1.responseCode, '00');
  assert.equal(debit1.pending, false);
  const debit2 = await adapter.debit({ txnId: 'PS-EXT-1', rrn: '600101000001', fromAccountId: 'acct-1', amountPaise: 50_000 });
  assert.equal(debit2.bankRefId, debit1.bankRefId);
  assert.equal(debit2.replayed, true);

  // 2. Signed credit returning 202 PENDING -> async signed webhook -> status SUCCESS
  const pendingCredit = await adapter.credit({
    txnId: 'PS-EXT-1',
    rrn: '600101000001',
    toAccountId: 'acct-2',
    amountPaise: 50_000,
    simulateMode: 'pending_webhook',
  });
  assert.equal(pendingCredit.pending, true);
  assert.equal(pendingCredit.responseCode, '91');

  const hook = await webhookPromise;
  assert.equal(hook.eventType, 'CREDIT_CONFIRMED');
  assert.equal(hook.txnId, 'PS-EXT-1');
  assert.equal(receivedWebhooks.length, 1);

  const statusAfter = await adapter.checkStatus({ txnId: 'PS-EXT-1', rrn: '600101000001' });
  assert.equal(statusAfter.status, 'SUCCESS');
  assert.equal(statusAfter.responseCode, '00');

  // 3. Reversal succeeds cleanly
  const rev = await adapter.reverse({ txnId: 'PS-EXT-2', rrn: '600101000002', amountPaise: 25_000 });
  assert.equal(rev.responseCode, 'RB');

  // 4. Timeout returns 504 with PENDING responseCode ('91'), never silently failed
  await assert.rejects(
    adapter.debit({ txnId: 'PS-EXT-SLOW', fromAccountId: 'acct-1', amountPaise: 1000, simulateMode: 'delay', delayMs: 750 }),
    (err) => err.status === 504 && err.responseCode === '91',
  );

  // 5. Wrong signature or wrong API key rejected with 401
  const badAdapter = createHttpBankAdapter({ baseUrl: bankBase, apiKey: API_KEY, webhookSecret: 'wrong-secret', timeoutMs: 500 });
  await assert.rejects(
    badAdapter.debit({ txnId: 'PS-EXT-BAD', amountPaise: 1000 }),
    (err) => err.status === 401,
  );

  // 6. Freeze account rejects subsequent debit
  const frozen = await adapter.freezeAccount('cust-9', 'acct-9999');
  assert.equal(frozen.status, 'frozen');
  await assert.rejects(
    adapter.debit({ txnId: 'PS-EXT-FRZ', fromAccountId: 'acct-9999', amountPaise: 1000 }),
    (err) => err.status === 409 && err.responseCode === 'BR',
  );
});
