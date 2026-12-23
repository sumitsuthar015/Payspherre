import express from 'express';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { bank } from './routes/bank.js';
import { admin } from './routes/admin.js';
import { adminOps } from './routes/adminOps.js';
import { upi } from './routes/upi.js';
import { appLock } from './routes/appLock.js';
import { pay } from './routes/pay.js';
import { qr } from './routes/qr.js';
import { safety } from './routes/safety.js';
import { rewards } from './routes/rewards.js';
import { more } from './routes/more.js';
import { realtime } from './routes/realtime.js';
import { webhooks } from './routes/webhooks.js';
import { security, hostGate } from './middleware/security.js';
import { apiLimit } from './middleware/rateLimit.js';

const gzipAsync = promisify(gzip);

// Zero-dependency async gzip compression for JSON payloads >= 1 KB (leaves SSE / tiny responses untouched)
function jsonCompression(req, res, next) {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    const acceptsGzip = (req.headers['accept-encoding'] || '').includes('gzip');
    if (!acceptsGzip || res.headersSent || body === undefined) return originalJson(body);
    let raw;
    try {
      raw = Buffer.from(JSON.stringify(body));
    } catch {
      return originalJson(body);
    }
    if (raw.length < 1024) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(raw);
    }
    gzipAsync(raw)
      .then((compressed) => {
        if (res.headersSent) return;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.end(compressed);
      })
      .catch(() => {
        if (!res.headersSent) originalJson(body);
      });
    return res;
  };
  next();
}

export function createApp() {
  const app = express();
  security(app);
  app.use(jsonCompression);
  app.use(express.json({
    limit: '20kb',
    verify: (req, _res, buf) => {
      if (req.originalUrl?.startsWith('/api/upi/webhooks/')) {
        req.rawBody = buf.toString('utf8');
      }
    },
  }));
  app.use((req, res, next) => { req.body ??= {}; next(); });
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  if (process.env.REDIS_URL) app.use('/api', apiLimit);
  app.use('/api/bank', hostGate('CUSTOMER_HOST'), bank);
  app.use('/api/admin', hostGate('STAFF_HOST'), admin, adminOps);
  // Signed server-to-server bank rail callbacks authenticate via HMAC, not browser host header
  app.use('/api/upi/webhooks', webhooks);
  app.use('/api/upi', hostGate('CUSTOMER_HOST'));
  app.use('/api/upi/app-pin', appLock);
  app.use('/api/upi', upi);
  app.use('/api/upi', qr);
  app.use('/api/upi', safety);
  app.use('/api/upi', pay);
  app.use('/api/upi', rewards);
  app.use('/api/upi', more);
  app.use('/api/upi', realtime);
  app.use((err, req, res, next) => {
    if (err.code === 11000) return res.status(409).json({ error: 'Already exists' });
    if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id' });
    const status = err.status || 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Server error' : err.message });
  });
  return app;
}
