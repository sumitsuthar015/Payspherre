import express from 'express';
import mongoose from 'mongoose';
import { bank } from './bank.js';
import { admin } from './admin.js';
import { upi } from './upi.js';
import { pay } from './pay.js';
import { rewards } from './rewards.js';
import { more } from './more.js';
import { redis } from './redis.js';

for (const k of ['MONGO_URI', 'REDIS_URL', 'SESSION_SECRET']) {
  if (!process.env[k]) throw new Error(`Set ${k} in .env`);
}

const app = express();
app.use(express.json());
app.use((req, res, next) => { req.body ??= {}; next(); });
app.use('/api/bank', bank);
app.use('/api/admin', admin);
app.use('/api/upi', upi);
app.use('/api/upi', pay);
app.use('/api/upi', rewards);
app.use('/api/upi', more);

app.use((err, req, res, next) => {
  if (err.code === 11000) return res.status(409).json({ error: 'Already exists' });
  if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id' });
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Server error' : err.message });
});

await mongoose.connect(process.env.MONGO_URI, { dbName: 'paysphere' });
await redis.connect();
const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`API on http://localhost:${port}`));
