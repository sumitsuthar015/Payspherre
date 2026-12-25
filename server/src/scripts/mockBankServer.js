// Standalone test-only external bank server implementing httpBank.js's signed rail contract.
// Usage: BANK_WEBHOOK_SECRET=... BANK_API_KEY=... MOCK_BANK_PORT=4100 node src/scripts/mockBankServer.js
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { generateBankRef, generateUtr, RESPONSE_CODES, signBankWebhook, verifyBankWebhookSignature } from '../utils/bankProtocol.js';

export function createMockBankServer({
  bankCode = process.env.MOCK_BANK_CODE || 'EXTB',
  apiKey = process.env.BANK_API_KEY || '',
  webhookSecret = process.env.BANK_WEBHOOK_SECRET || process.env.SESSION_SECRET || 'dev-webhook-secret',
  webhookUrl = process.env.BANK_WEBHOOK_URL || '',
  defaultAsyncDelayMs = Number(process.env.MOCK_BANK_ASYNC_DELAY_MS || 50),
  fetchImpl = globalThis.fetch,
} = {}) {
  const app = express();
  const idempotency = new Map(); // key -> { status, body }
  const txns = new Map();        // txnId -> { txnId, rrn, debit?, credit?, reverse?, status, responseCode }
  const frozenAccounts = new Set();
  const timers = new Set();

  app.use(express.json({
    limit: '64kb',
    verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); },
  }));

  app.get('/health', (_req, res) => res.json({ ok: true, bankCode, role: 'mock-external-bank' }));

  function authenticate(req, res, next) {
    if (apiKey) {
      const auth = req.get('Authorization') || '';
      if (auth !== `Bearer ${apiKey}`) {
        return res.status(401).json({ error: 'Invalid bank API key', responseCode: RESPONSE_CODES.DEBIT_FAILED });
      }
    }
    const rawBody = req.method === 'GET' ? '' : (req.rawBody ?? JSON.stringify(req.body || {}));
    const check = verifyBankWebhookSignature({
      rawBody,
      timestampHeader: req.get('X-Request-Timestamp'),
      signatureHeader: req.get('X-Bank-Signature'),
      secret: webhookSecret,
    });
    if (!check.ok) {
      return res.status(401).json({ error: check.error, responseCode: RESPONSE_CODES.DEBIT_FAILED });
    }
    next();
  }

  async function dispatchWebhook({ eventId, eventType, txnId, rrn, bankRefId, responseCode, reason, targetUrl = webhookUrl }) {
    if (!targetUrl) return null;
    const payload = {
      eventId,
      eventType,
      txnId,
      ...(rrn && { rrn }),
      ...(bankRefId && { bankRefId }),
      ...(responseCode && { responseCode }),
      ...(reason && { reason }),
    };
    const rawBody = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = signBankWebhook(rawBody, ts, webhookSecret);
    return fetchImpl(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Timestamp': ts,
        'X-Bank-Signature': signature,
      },
      body: rawBody,
    });
  }

  function scheduleWebhook(delayMs, payload, onSent) {
    const timer = setTimeout(async () => {
      timers.delete(timer);
      onSent?.();
      try { await dispatchWebhook(payload); } catch { /* webhook target may be closed during shutdown */ }
    }, Math.max(10, delayMs));
    timer.unref?.();
    timers.add(timer);
  }

  function recordTxn(txnId, rrn) {
    if (!txns.has(txnId)) {
      txns.set(txnId, { txnId, rrn: rrn || null, status: 'INITIATED', responseCode: RESPONSE_CODES.PENDING });
    }
    return txns.get(txnId);
  }

  app.use(authenticate);

  app.post('/rails/debit', async (req, res) => {
    const key = req.get('Idempotency-Key');
    if (key && idempotency.has(key)) {
      const cached = idempotency.get(key);
      return res.status(cached.status).json({ ...cached.body, replayed: true });
    }
    const { txnId, rrn, fromAccountId, amountPaise, simulateMode, delayMs } = req.body || {};
    if (!txnId || !Number.isInteger(amountPaise) || amountPaise <= 0) {
      return res.status(400).json({ error: 'Invalid debit payload', responseCode: RESPONSE_CODES.DEBIT_FAILED });
    }
    if (simulateMode === 'delay' && Number(delayMs) > 0) {
      await new Promise((r) => setTimeout(r, Number(delayMs)));
    }
    if (fromAccountId && frozenAccounts.has(String(fromAccountId))) {
      const out = { status: 409, body: { error: 'Account is frozen', responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE } };
      if (key) idempotency.set(key, out);
      return res.status(out.status).json(out.body);
    }
    if (simulateMode === 'fail') {
      const out = { status: 422, body: { error: 'Simulated debit failure', responseCode: RESPONSE_CODES.DEBIT_FAILED } };
      if (key) idempotency.set(key, out);
      return res.status(out.status).json(out.body);
    }
    const bankRefId = generateBankRef(bankCode);
    const utr = generateUtr(bankCode);
    const rec = recordTxn(txnId, rrn);
    rec.debit = { bankRefId, utr, amountPaise, fromAccountId: fromAccountId ? String(fromAccountId) : null };
    rec.status = 'DEBITED';
    rec.responseCode = RESPONSE_CODES.PENDING;
    const out = { status: 200, body: { ok: true, pending: false, txnId, rrn: rec.rrn, bankRefId, utr, responseCode: RESPONSE_CODES.SUCCESS } };
    if (key) idempotency.set(key, out);
    res.status(out.status).json(out.body);
  });

  app.post('/rails/credit', async (req, res) => {
    const key = req.get('Idempotency-Key');
    if (key && idempotency.has(key)) {
      const cached = idempotency.get(key);
      return res.status(cached.status).json({ ...cached.body, replayed: true });
    }
    const { txnId, rrn, amountPaise, simulateMode, delayMs } = req.body || {};
    if (!txnId || !Number.isInteger(amountPaise) || amountPaise <= 0) {
      return res.status(400).json({ error: 'Invalid credit payload', responseCode: RESPONSE_CODES.DEBIT_FAILED });
    }
    if (simulateMode === 'delay' && Number(delayMs) > 0) {
      await new Promise((r) => setTimeout(r, Number(delayMs)));
    }
    const bankRefId = generateBankRef(bankCode);
    const utr = generateUtr(bankCode);
    const rec = recordTxn(txnId, rrn);

    if (simulateMode === 'pending_webhook') {
      rec.credit = { bankRefId, utr, amountPaise, pending: true };
      rec.status = 'CREDIT_PENDING';
      rec.responseCode = RESPONSE_CODES.PENDING;
      const out = { status: 202, body: { ok: true, pending: true, txnId, rrn: rec.rrn, bankRefId, responseCode: RESPONSE_CODES.PENDING } };
      if (key) idempotency.set(key, out);
      scheduleWebhook(
        Number(delayMs || defaultAsyncDelayMs),
        {
          eventId: `EVT-CR-${txnId}`,
          eventType: 'CREDIT_CONFIRMED',
          txnId,
          rrn: rec.rrn,
          bankRefId,
          responseCode: RESPONSE_CODES.SUCCESS,
        },
        () => {
          rec.credit.pending = false;
          rec.status = 'SUCCESS';
          rec.responseCode = RESPONSE_CODES.SUCCESS;
        },
      );
      return res.status(out.status).json(out.body);
    }

    rec.credit = { bankRefId, utr, amountPaise, pending: false };
    rec.status = 'SUCCESS';
    rec.responseCode = RESPONSE_CODES.SUCCESS;
    const out = { status: 200, body: { ok: true, pending: false, txnId, rrn: rec.rrn, bankRefId, utr, responseCode: RESPONSE_CODES.SUCCESS } };
    if (key) idempotency.set(key, out);
    res.status(out.status).json(out.body);
  });

  app.post('/rails/reverse', (req, res) => {
    const key = req.get('Idempotency-Key');
    if (key && idempotency.has(key)) {
      const cached = idempotency.get(key);
      return res.status(cached.status).json({ ...cached.body, replayed: true });
    }
    const { txnId, rrn, amountPaise, simulateMode } = req.body || {};
    if (!txnId || !Number.isInteger(amountPaise) || amountPaise <= 0) {
      return res.status(400).json({ error: 'Invalid reversal payload', responseCode: RESPONSE_CODES.DEBIT_FAILED });
    }
    const bankRefId = generateBankRef(bankCode);
    const rec = recordTxn(txnId, rrn);
    if (simulateMode === 'pending_webhook') {
      rec.status = 'REVERSAL_PENDING';
      rec.responseCode = RESPONSE_CODES.PENDING;
      const out = { status: 202, body: { ok: true, pending: true, txnId, bankRefId, responseCode: RESPONSE_CODES.PENDING } };
      if (key) idempotency.set(key, out);
      scheduleWebhook(
        defaultAsyncDelayMs,
        { eventId: `EVT-RV-${txnId}`, eventType: 'REVERSAL_CONFIRMED', txnId, rrn: rec.rrn, bankRefId, responseCode: RESPONSE_CODES.REVERSED },
        () => {
          rec.reverse = { bankRefId, amountPaise };
          rec.status = 'REVERSED';
          rec.responseCode = RESPONSE_CODES.REVERSED;
        },
      );
      return res.status(out.status).json(out.body);
    }
    rec.reverse = { bankRefId, amountPaise };
    rec.status = 'REVERSED';
    rec.responseCode = RESPONSE_CODES.REVERSED;
    const out = { status: 200, body: { ok: true, pending: false, txnId, rrn: rec.rrn, bankRefId, responseCode: RESPONSE_CODES.REVERSED } };
    if (key) idempotency.set(key, out);
    res.status(out.status).json(out.body);
  });

  app.get('/rails/status', (req, res) => {
    const txnId = String(req.query.txnId || '').trim();
    if (!txnId) return res.status(400).json({ error: 'txnId required' });
    const rec = txns.get(txnId);
    if (!rec) return res.status(404).json({ error: 'Transaction not found', responseCode: RESPONSE_CODES.DEBIT_FAILED });
    res.json({
      txnId: rec.txnId,
      rrn: rec.rrn,
      status: rec.status,
      pending: rec.status === 'CREDIT_PENDING' || rec.status === 'REVERSAL_PENDING',
      responseCode: rec.responseCode,
      debit: rec.debit || null,
      credit: rec.credit || null,
      reverse: rec.reverse || null,
    });
  });

  app.post('/accounts/:id/freeze', (req, res) => {
    const id = String(req.params.id);
    frozenAccounts.add(id);
    res.json({ ok: true, accountId: id, status: 'frozen', last4: id.slice(-4) });
  });

  const server = http.createServer(app);
  const close = () => new Promise((resolve) => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    server.close(() => resolve());
  });

  return { app, server, close, txns, frozenAccounts, idempotency, dispatchWebhook };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_BANK_PORT || 4100);
  const instance = createMockBankServer();
  instance.server.listen(port, () => {
    console.log(`Mock external bank server listening on http://localhost:${port} (test only)`);
  });
}
