import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.NODE_ENV ||= 'test';

const [
  { createApp, jsonCompression },
  { sign },
  { stripDangerousKeys, nosqlSanitize },
  { getLatencyMetrics, recordLatency, resetLatencyMetrics, requestTimeoutMiddleware, resolveTraceContext },
  { parsePagination, setPaginationHeaders },
  { redactValue },
  { clearAllCaches, invalidateCache, memoizeTtl },
  { redis },
  models,
] = await Promise.all([
  import('../src/app.js'),
  import('../src/middleware/auth.js'),
  import('../src/middleware/security.js'),
  import('../src/middleware/observability.js'),
  import('../src/utils/pagination.js'),
  import('../src/utils/logger.js'),
  import('../src/utils/cache.js'),
  import('../src/config/redis.js'),
  import('../src/models/index.js'),
]);

test('stripDangerousKeys and nosqlSanitize block Mongo operator and prototype pollution keys on Express 5', async (t) => {
  const dirty = JSON.parse('{"email":{"$ne":""},"a.b":1,"__proto__":{"polluted":true},"nested":[{"$gt":0,"ok":true}]}');
  stripDangerousKeys(dirty);
  assert.deepEqual(dirty, { email: {}, nested: [{ ok: true }] });

  const app = express();
  app.use(express.json());
  app.use(nosqlSanitize);
  app.post('/echo', (req, res) => res.json({ body: req.body, query: req.query }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));

  const res = await fetch(`http://127.0.0.1:${server.address().port}/echo?ok=1&%24where=1&a.b=2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: 'asha', $ne: 'x' }),
  });
  const data = await res.json();
  assert.deepEqual(data.body, { user: 'asha' });
  assert.deepEqual(data.query, { ok: '1' });
});

test('redactValue masks secrets recursively and preserves safe fields', () => {
  const cleaned = redactValue({
    method: 'POST',
    authorization: 'Bearer secret',
    nested: { pin: '123456', otp: '654321', amountPaise: 5000, cardNumber: '4111' },
  });
  assert.equal(cleaned.method, 'POST');
  assert.equal(cleaned.authorization, '[REDACTED]');
  assert.equal(cleaned.nested.pin, '[REDACTED]');
  assert.equal(cleaned.nested.otp, '[REDACTED]');
  assert.equal(cleaned.nested.cardNumber, '[REDACTED]');
  assert.equal(cleaned.nested.amountPaise, 5000);
});

test('parsePagination and setPaginationHeaders compute bounds and metadata headers', () => {
  assert.deepEqual(parsePagination({ page: '3', limit: '250' }, { defaultLimit: 50, maxLimit: 100 }), {
    page: 3,
    limit: 100,
    skip: 200,
  });
  assert.deepEqual(parsePagination({ page: '0', limit: '-5' }, { defaultLimit: 20, maxLimit: 50 }), {
    page: 1,
    limit: 20,
    skip: 0,
  });
  const headers = {};
  setPaginationHeaders({ setHeader: (k, v) => { headers[k] = v; } }, { page: 1, limit: 25, total: 60, count: 25 });
  assert.deepEqual(headers, {
    'X-Page': '1',
    'X-Limit': '25',
    'X-Total-Count': '60',
    'X-Has-More': 'true',
  });
});

test('observability tracks P95 latency, propagates W3C traceparent, and protects /admin/metrics by manager role', async (t) => {
  resetLatencyMetrics();
  for (const ms of [10, 20, 30, 40, 50, 60, 70, 80, 90, 200]) recordLatency('GET /api/test', ms, 200);
  recordLatency('GET /api/test', 250, 500);
  const snap = getLatencyMetrics();
  assert.equal(snap.totalRequests, 11);
  assert.equal(snap.totalErrors, 1);
  assert.ok(snap.p95Ms >= 200);

  const ctx = resolveTraceContext({ get: (k) => (k === 'traceparent' ? '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01' : '') });
  assert.equal(ctx.traceId, '0123456789abcdef0123456789abcdef');
  assert.match(ctx.traceparent, /^00-0123456789abcdef0123456789abcdef-[a-f0-9]{16}-01$/);

  const p = Promise.resolve({ id: '507f1f77bcf86cd799439009', tokenVersion: 0 });
  p.select = () => p; p.lean = () => p;
  t.mock.method(models.Staff, 'findById', () => p);

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api`;

  const empToken = sign('507f1f77bcf86cd799439009', 'employee', 0);
  const mgrToken = sign('507f1f77bcf86cd799439009', 'manager', 0);

  assert.equal((await fetch(`${base}/admin/metrics`)).status, 401);
  assert.equal((await fetch(`${base}/admin/metrics`, { headers: { Authorization: `Bearer ${empToken}` } })).status, 403);

  const mgrRes = await fetch(`${base}/admin/metrics`, {
    headers: { Authorization: `Bearer ${mgrToken}`, 'Accept-Encoding': 'br' },
  });
  assert.equal(mgrRes.status, 200);
  assert.ok(mgrRes.headers.get('x-request-id'));
  assert.match(mgrRes.headers.get('traceparent') || '', /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
  const body = await mgrRes.json();
  assert.ok(typeof body.p95Ms === 'number');
});

test('Brotli compression activates for JSON >= 1 KB when client sends Accept-Encoding: br and falls back to gzip', async (t) => {
  const big = 'x'.repeat(2048);
  const app = express();
  app.use(jsonCompression);
  app.get('/big', (_req, res) => res.json({ data: big }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://127.0.0.1:${server.address().port}/big`;

  const brRes = await fetch(url, { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(brRes.headers.get('content-encoding'), 'br');
  assert.equal((await brRes.json()).data, big);

  const gzRes = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gzRes.headers.get('content-encoding'), 'gzip');
  assert.equal((await gzRes.json()).data, big);
});

test('requestTimeoutMiddleware returns 504 on slow requests and skips SSE streams', async (t) => {
  const app = express();
  app.use(requestTimeoutMiddleware(40));
  app.get('/slow', () => {});
  app.get('/api/upi/events', (_req, res) => { setTimeout(() => res.json({ ok: true }), 80); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await fetch(`${base}/slow`)).status, 504);
  assert.equal((await fetch(`${base}/api/upi/events`)).status, 200);
});

test('memoizeTtl uses Redis when ready, invalidates Redis keys, and falls back on Redis failure', async (t) => {
  clearAllCaches();
  const store = new Map();
  const prevReady = Object.getOwnPropertyDescriptor(redis, 'isReady');
  const prevGet = redis.get;
  const prevSet = redis.set;
  const prevDel = redis.del;
  Object.defineProperty(redis, 'isReady', { configurable: true, get: () => true });
  redis.get = async (k) => store.get(k) ?? null;
  redis.set = async (k, v) => { store.set(k, v); return 'OK'; };
  redis.del = async (k) => { store.delete(k); return 1; };
  t.after(() => {
    clearAllCaches();
    if (prevReady) Object.defineProperty(redis, 'isReady', prevReady);
    else delete redis.isReady;
    redis.get = prevGet;
    redis.set = prevSet;
    redis.del = prevDel;
  });

  let loads = 0;
  const v1 = await memoizeTtl('menus', 60_000, async () => { loads += 1; return ['a', 'b']; });
  assert.deepEqual(v1, ['a', 'b']);
  assert.equal(loads, 1);
  // Allow async write-back tick
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(store.has('ps:cache:menus'));

  // Simulate a fresh instance with empty local memory hitting shared Redis cache
  clearAllCaches();
  const v2 = await memoizeTtl('menus', 60_000, async () => { loads += 1; return ['c']; });
  assert.deepEqual(v2, ['a', 'b']);
  assert.equal(loads, 1);

  invalidateCache('menus');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.has('ps:cache:menus'), false);

  redis.get = async () => { throw new Error('redis down'); };
  const v3 = await memoizeTtl('menus', 60_000, async () => { loads += 1; return ['fallback']; });
  assert.deepEqual(v3, ['fallback']);
  assert.equal(loads, 2);
});
