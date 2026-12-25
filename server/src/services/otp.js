import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { redis } from '../config/redis.js';
import { HttpError } from '../middleware/auth.js';
import { emailConfigured, sendEmail } from './email.js';

export const OTP_TTL = 300;    // a code works for 5 minutes
export const MAX_TRIES = 5;    // wrong guesses before the code is thrown away
export const RESEND_WAIT = 30; // seconds between two requests for the same email
export const MAX_PER_HOUR = 5; // codes per email per hour

// Only a keyed hash of the code is stored, never the code itself
const hash = (email, code) => createHmac('sha256', process.env.SESSION_SECRET).update(`${email}:${code}`).digest();

const keys = (email, purpose = 'login') => {
  const prefix = purpose === 'login' ? '' : `${purpose}:`;
  return {
    code: `otp:${prefix}${email}`,
    tries: `otp-tries:${prefix}${email}`,
    wait: `otp-wait:${prefix}${email}`,
    hour: `otp-hour:${prefix}${email}`,
  };
};

export const otpDeliveryReady = () =>
  emailConfigured() || (process.env.OTP_DEV_CONSOLE === 'true' && process.env.NODE_ENV !== 'production');

export async function reserveOtpSlot(email, { store = redis, purpose = 'login' } = {}) {
  const k = keys(email, purpose);
  if (!(await store.set(k.wait, '1', { EX: RESEND_WAIT, NX: true })))
    throw new HttpError(429, 'Please wait 30 seconds before asking for another OTP');
  const count = await store.incr(k.hour);
  if (count === 1) await store.expire(k.hour, 3600);
  if (count > MAX_PER_HOUR) throw new HttpError(429, 'Too many OTPs requested. Try again in an hour');
}

export async function releaseOtpSlot(email, { store = redis, purpose = 'login' } = {}) {
  const k = keys(email, purpose);
  await store.del(k.wait);
  await store.decr(k.hour);
}

export async function issueOtp(email, { store = redis, mail = sendEmail, purpose = 'login', skipLimits = false } = {}) {
  const k = keys(email, purpose);
  // Without a mail setup the code can go to the server console, in development only
  const devConsole = !emailConfigured() && process.env.OTP_DEV_CONSOLE === 'true' && process.env.NODE_ENV !== 'production';
  if (!emailConfigured() && !devConsole) throw new HttpError(503, 'Email is not set up. Add the Brevo settings to server/.env');

  if (!skipLimits) await reserveOtpSlot(email, { store, purpose });

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await store.set(k.code, hash(email, code).toString('hex'), { EX: OTP_TTL });
  await store.del(k.tries);
  if (devConsole) {
    console.log(`[dev only] OTP (${purpose}) for ${email}: ${code}`);
    return;
  }
  const isEmailChange = purpose === 'email-change';
  const isUnfreeze = purpose === 'unfreeze';
  const subject = isEmailChange
    ? 'Confirm your new PaySphere email'
    : isUnfreeze
      ? 'Confirm your PaySphere account unfreeze request'
      : 'Your PaySphere login code';
  const heading = isEmailChange
    ? 'Your PaySphere email verification OTP is'
    : isUnfreeze
      ? 'Your PaySphere account unfreeze OTP is'
      : 'Your PaySphere OTP is';
  try {
    await mail({
      to: email,
      subject,
      text: `${heading} ${code}\n\nIt works for 5 minutes. Do not share it with anyone.\nIf you did not ask for it, ignore this email. (Demo app)`,
      html: `<p>${heading}</p><p style="font-size:28px;letter-spacing:6px;font-weight:700">${code}</p><p>It works for 5 minutes. Do not share it with anyone.<br>If you did not ask for it, ignore this email. <small>(Demo app)</small></p>`,
    });
  } catch (error) {
    await store.del(k.code); // nothing was delivered, so let the person retry at once
    if (!skipLimits) await releaseOtpSlot(email, { store, purpose });
    throw error;
  }
}

export async function verifyOtp(email, code, { store = redis, purpose = 'login' } = {}) {
  const k = keys(email, purpose);
  const saved = await store.get(k.code);
  if (!saved) return false;
  const tries = await store.incr(k.tries);
  if (tries === 1) await store.expire(k.tries, OTP_TTL);
  if (tries > MAX_TRIES) {
    await store.del(k.code);
    return false;
  }
  const ok = timingSafeEqual(Buffer.from(saved, 'hex'), hash(email, code));
  if (ok) await store.del(k.code); // a code works only once
  return ok;
}
