import { redis } from '../config/redis.js';
import { HttpError } from './auth.js';

// At most 10 attempts per IP and user per 15 minutes
export async function loginLimit(req, res, next) {
  const who = String(req.body.mobile ?? req.body.username ?? '').slice(0, 40);
  const key = `login:${req.ip}:${who}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 900);
  if (count > 10) throw new HttpError(429, 'Too many attempts, try again later');
  next();
}

// Counts an attempt and blocks after "max" within 15 minutes
export async function attempt(key, max) {
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 900);
  if (count > max) throw new HttpError(429, 'Too many attempts, try again in 15 minutes');
}
