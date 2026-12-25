// Lightweight observability middleware: W3C traceparent/request-id correlation,
// sliding-window P50/P95/P99 latency tracking, structured access logs, and API request timeouts.
import { randomBytes } from 'node:crypto';
import { logger } from '../utils/logger.js';

const MAX_SAMPLES_PER_ROUTE = 200;
const TRACEPARENT_RE = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/i;

const routeBuckets = new Map(); // "METHOD /normalized/route" -> { samples: number[], count, errors }

function normalizePath(req) {
  const raw = (req.baseUrl || '') + (req.route?.path || req.path || req.originalUrl || '');
  return raw
    .split('?')[0]
    .replace(/\/[a-f0-9]{24}(?=\/|$)/gi, '/:id')
    .replace(/\/PS-[A-Z0-9-]+(?=\/|$)/gi, '/:txnId')
    .replace(/\/(SAHY|KONK|NILA|EXTB)(?=\/|$)/gi, '/:bankCode') || '/';
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export function recordLatency(key, durationMs, statusCode) {
  let bucket = routeBuckets.get(key);
  if (!bucket) {
    bucket = { samples: [], count: 0, errors: 0 };
    routeBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (statusCode >= 500) bucket.errors += 1;
  bucket.samples.push(durationMs);
  if (bucket.samples.length > MAX_SAMPLES_PER_ROUTE) bucket.samples.shift();
}

export function getLatencyMetrics() {
  const allSamples = [];
  let totalRequests = 0;
  let totalErrors = 0;
  const routes = [];

  for (const [route, bucket] of routeBuckets.entries()) {
    const sorted = [...bucket.samples].sort((a, b) => a - b);
    allSamples.push(...sorted);
    totalRequests += bucket.count;
    totalErrors += bucket.errors;
    routes.push({
      route,
      count: bucket.count,
      errors: bucket.errors,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      p99Ms: percentile(sorted, 99),
    });
  }

  allSamples.sort((a, b) => a - b);
  routes.sort((a, b) => b.p95Ms - a.p95Ms);

  return {
    windowSizePerRoute: MAX_SAMPLES_PER_ROUTE,
    totalRequests,
    totalErrors,
    errorRate: totalRequests ? Number((totalErrors / totalRequests).toFixed(4)) : 0,
    p50Ms: percentile(allSamples, 50),
    p95Ms: percentile(allSamples, 95),
    p99Ms: percentile(allSamples, 99),
    routes: routes.slice(0, 50),
  };
}

export function resetLatencyMetrics() {
  routeBuckets.clear();
}

export function resolveTraceContext(req) {
  const incomingTp = req.get?.('traceparent') || '';
  const match = TRACEPARENT_RE.exec(incomingTp);
  const traceId = match ? match[1].toLowerCase() : randomBytes(16).toString('hex');
  const parentSpanId = match ? match[2].toLowerCase() : null;
  const spanId = randomBytes(8).toString('hex');
  const flags = match ? match[3].toLowerCase() : '01';
  const requestId = req.get?.('x-request-id') || traceId;
  return {
    traceId,
    spanId,
    parentSpanId,
    requestId: String(requestId).slice(0, 128),
    traceparent: `00-${traceId}-${spanId}-${flags}`,
  };
}

export function observabilityMiddleware({ silent = process.env.NODE_ENV === 'test' } = {}) {
  return (req, res, next) => {
    const startNs = process.hrtime.bigint();
    const ctx = resolveTraceContext(req);
    req.traceId = ctx.traceId;
    req.spanId = ctx.spanId;
    req.requestId = ctx.requestId;

    res.setHeader('X-Request-Id', ctx.requestId);
    res.setHeader('traceparent', ctx.traceparent);

    res.once('finish', () => {
      // Exclude long-lived SSE streams from latency buckets so they don't skew P95
      const rawUrl = req.originalUrl || req.url || '';
      if (rawUrl.includes('/upi/events')) return;

      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const routeKey = `${req.method} ${normalizePath(req)}`;
      recordLatency(routeKey, durationMs, res.statusCode);
      if (!silent) {
        logger.info('http.request', {
          traceId: ctx.traceId,
          spanId: ctx.spanId,
          requestId: ctx.requestId,
          method: req.method,
          route: normalizePath(req),
          status: res.statusCode,
          durationMs: Number(durationMs.toFixed(2)),
        });
      }
    });
    next();
  };
}

// Per-request timeout guard (skips SSE event stream endpoints)
export function requestTimeoutMiddleware(timeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || 15_000)) {
  return (req, res, next) => {
    const rawUrl = req.originalUrl || req.url || '';
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || rawUrl.includes('/upi/events')) {
      return next();
    }
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.status(504).json({ error: 'Request timed out', requestId: req.requestId });
      }
    }, timeoutMs);
    timer.unref?.();
    const clear = () => clearTimeout(timer);
    res.once('finish', clear);
    res.once('close', clear);
    next();
  };
}
