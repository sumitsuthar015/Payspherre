import express from 'express';
import { bank } from './bank.js';
import { admin } from './admin.js';
import { upi } from './upi.js';
import { pay } from './pay.js';
import { rewards } from './rewards.js';
import { more } from './more.js';
import { realtime } from './realtime.js';
import { security } from './security.js';

export function createApp() {
  const app = express();
  security(app);
  app.use(express.json({ limit: '20kb' }));
  app.use((req, res, next) => { req.body ??= {}; next(); });
  app.use('/api/bank', bank);
  app.use('/api/admin', admin);
  app.use('/api/upi', upi);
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
