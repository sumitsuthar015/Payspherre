import mongoose from 'mongoose';
import { createApp } from './app.js';
import { redis } from './config/redis.js';
import { startPubSub } from './config/pubsub.js';
import { runDueMandates } from './services/autopay.js';
import { reconcilePendingPayments } from './services/reconciler.js';
import { startRealtime } from './routes/realtime.js';

for (const k of ['MONGO_URI', 'REDIS_URL', 'SESSION_SECRET']) {
  if (!process.env[k]) throw new Error(`Set ${k} in .env`);
}

if (process.env.NODE_ENV === 'production' && process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
if (process.env.NODE_ENV === 'production' && !process.env.REDIS_URL.startsWith('rediss://')) {
  console.warn('Warning: REDIS_URL does not use TLS (rediss://). Use TLS for Redis in production.');
}
if (process.env.NODE_ENV === 'production' && !process.env.APP_PIN_PEPPER) {
  console.warn('Warning: APP_PIN_PEPPER is not set; falling back to SESSION_SECRET for app PIN hashes.');
}

await mongoose.connect(process.env.MONGO_URI, { dbName: 'paysphere' });
await redis.connect();
await startPubSub();
startRealtime();
const app = createApp();
const runAutoPay = () => runDueMandates().catch((error) => console.error('AutoPay scheduler failed:', error));
const runReconcile = () => reconcilePendingPayments().catch((error) => console.error('Reconciliation job failed:', error));
await runAutoPay();
await runReconcile();
const autoPayTimer = setInterval(() => { runAutoPay(); runReconcile(); }, 60_000);
autoPayTimer.unref();
const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`API on http://localhost:${port}`));
