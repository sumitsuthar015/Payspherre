import mongoose from 'mongoose';
import { createApp } from './app.js';
import { redis } from './config/redis.js';
import { startPubSub } from './config/pubsub.js';
import { runDueMandates } from './services/autopay.js';
import { reconcilePendingPayments } from './services/reconciler.js';
import { startRealtime } from './routes/realtime.js';
import { logger } from './utils/logger.js';

for (const k of ['MONGO_URI', 'REDIS_URL', 'SESSION_SECRET']) {
  if (!process.env[k]) throw new Error(`Set ${k} in .env`);
}

if (process.env.NODE_ENV === 'production' && process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
if (process.env.NODE_ENV === 'production' && !process.env.REDIS_URL.startsWith('rediss://')) {
  logger.warn('startup.redis_no_tls', { msg: 'REDIS_URL does not use TLS (rediss://). Use TLS for Redis in production.' });
}
if (process.env.NODE_ENV === 'production' && !process.env.APP_PIN_PEPPER) {
  logger.warn('startup.pepper_fallback', { msg: 'APP_PIN_PEPPER is not set; falling back to SESSION_SECRET for app PIN hashes.' });
}

await mongoose.connect(process.env.MONGO_URI, {
  dbName: 'paysphere',
  maxPoolSize: 20,
  minPoolSize: 2,
  serverSelectionTimeoutMS: 5000,
});
await redis.connect();
await startPubSub();
startRealtime();
const app = createApp();
const runAutoPay = () => runDueMandates().catch((error) => logger.error('scheduler.autopay_failed', { message: error.message }));
const runReconcile = () => reconcilePendingPayments().catch((error) => logger.error('scheduler.reconcile_failed', { message: error.message }));
const autoPayTimer = setInterval(() => { runAutoPay(); runReconcile(); }, 60_000);
autoPayTimer.unref();
const port = process.env.PORT || 4000;
app.listen(port, () => {
  logger.info('startup.listening', { url: `http://localhost:${port}`, env: process.env.NODE_ENV || 'development' });
  // Run initial background sweeps without delaying Render's startup port bind / health check
  setImmediate(() => { runAutoPay(); runReconcile(); });
});
