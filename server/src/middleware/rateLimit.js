import { redis } from '../config/redis.js';
import { HttpError } from './auth.js';

// Single round-trip INCR + conditional EXPIRE (avoids 2 sequential Redis RTTs per new window)
const INCR_EXPIRE_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return c
`;

async function atomicIncr(key, ttlSeconds) {
  if (redis.isReady && typeof redis.eval === 'function') {
    const count = await redis.eval(INCR_EXPIRE_LUA, { keys: [key], arguments: [String(ttlSeconds)] });
    return Number(count);
  }
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, ttlSeconds);
  return count;
}

// At most 10 attempts per IP and user per 15 minutes
export async function loginLimit(req, res, next) {
  const who = String(req.body.mobile ?? req.body.username ?? '').slice(0, 40);
  const key = `login:${req.ip}:${who}`;
  const [count, all] = await Promise.all([
    atomicIncr(key, 900),
    who ? atomicIncr(`login-acct:${who}`, 900) : Promise.resolve(0),
  ]);
  if (count > 10 || all > 30) throw new HttpError(429, 'Too many attempts, try again later');
  next();
}

// Every API call, per IP: at most 300 a minute (1 Redis RTT)
export async function apiLimit(req, res, next) {
  const count = await atomicIncr(`api:${req.ip}`, 60);
  if (count > 300) throw new HttpError(429, 'Too many requests, slow down');
  next();
}

// Counts an attempt and blocks after "max" within 15 minutes
export async function attempt(key, max) {
  const count = await atomicIncr(key, 900);
  if (count > max) throw new HttpError(429, 'Too many attempts, try again in 15 minutes');
}

// Daily wrong-guess cap on top of the 15-minute window (e.g. for UPI PIN and card verification)
export async function checkSecretAttempt(kind, id, { shortMax = 5, dailyMax = 20 } = {}) {
  const [dayRaw, count] = await Promise.all([
    redis.get(`${kind}-day:${id}`),
    atomicIncr(`${kind}-try:${id}`, 900),
  ]);
  if (Number(dayRaw || 0) >= dailyMax) throw new HttpError(429, 'Daily attempt limit reached. Try again tomorrow');
  if (count > shortMax) throw new HttpError(429, 'Too many attempts, try again in 15 minutes');
}

export async function failSecretAttempt(kind, id) {
  await atomicIncr(`${kind}-day:${id}`, 86400);
}

export async function clearSecretAttempt(kind, id) {
  await Promise.all([
    redis.del(`${kind}-try:${id}`),
    redis.del(`${kind}-day:${id}`),
  ]);
}
