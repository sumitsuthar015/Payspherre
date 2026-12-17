import mongoose from 'mongoose';
import { createApp } from './app.js';
import { redis } from './config/redis.js';
import { runDueMandates } from './services/autopay.js';
import { startRealtime } from './routes/realtime.js';

for (const k of ['MONGO_URI', 'REDIS_URL', 'SESSION_SECRET']) {
  if (!process.env[k]) throw new Error(`Set ${k} in .env`);
}

await mongoose.connect(process.env.MONGO_URI, { dbName: 'paysphere' });
await redis.connect();
startRealtime();
const app = createApp();
const runAutoPay = () => runDueMandates().catch((error) => console.error('AutoPay scheduler failed:', error));
await runAutoPay();
const autoPayTimer = setInterval(runAutoPay, 60_000);
autoPayTimer.unref();
const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`API on http://localhost:${port}`));
