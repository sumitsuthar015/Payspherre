import express from 'express';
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

export function createApp() {
  const app = express();
  security(app);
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
