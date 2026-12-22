import { redis } from '../config/redis.js';
import { HttpError } from './auth.js';

// At most 10 attempts per IP and user per 15 minutes
export async function loginLimit(req, res, next) {
  const who = String(req.body.mobile ?? req.body.username ?? '').slice(0, 40);
  const key = `login:${req.ip}:${who}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 900);
  if (count > 10) throw new HttpError(429, 'Too many attempts, try again later');
  // Same account from many different IPs: stop it as well (a distributed password guess)
  if (who) {
    const all = await redis.incr(`login-acct:${who}`);
    if (all === 1) await redis.expire(`login-acct:${who}`, 900);
    if (all > 30) throw new HttpError(429, 'Too many attempts, try again later');
  }
  next();
}

// Every API call, per IP: at most 300 a minute
export async function apiLimit(req, res, next) {
  const key = `api:${req.ip}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 60);
  if (count > 300) throw new HttpError(429, 'Too many requests, slow down');
  next();
}

// Counts an attempt and blocks after "max" within 15 minutes
export async function attempt(key, max) {
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 900);
  if (count > max) throw new HttpError(429, 'Too many attempts, try again in 15 minutes');
}

// Daily wrong-guess cap on top of the 15-minute window (e.g. for UPI PIN and card verification)
export async function checkSecretAttempt(kind, id, { shortMax = 5, dailyMax = 20 } = {}) {
  const day = Number((await redis.get(`${kind}-day:${id}`)) || 0);
  if (day >= dailyMax) throw new HttpError(429, 'Daily attempt limit reached. Try again tomorrow');
  await attempt(`${kind}-try:${id}`, shortMax);
}

export async function failSecretAttempt(kind, id) {
  const key = `${kind}-day:${id}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 86400);
}

export async function clearSecretAttempt(kind, id) {
  await redis.del(`${kind}-try:${id}`);
  await redis.del(`${kind}-day:${id}`);
}
