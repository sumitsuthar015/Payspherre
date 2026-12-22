import { Router } from 'express';
import { Customer } from '../models/index.js';
import { sign, signLock, allow, str, HttpError } from '../middleware/auth.js';
import { redis } from '../config/redis.js';
import { attempt } from '../middleware/rateLimit.js';
import { isAppPin, isWeakPin, hashAppPin, checkAppPin } from '../services/appLock.js';

// App lock PIN: a 4-digit PIN that opens the app on a phone that is already signed in.
export const appLock = Router();

const MAX_WRONG = 5;

const newPin = (value) => {
  const pin = str(value, 'PIN');
  if (!isAppPin(pin)) throw new HttpError(400, 'App PIN must be exactly 4 digits');
  if (isWeakPin(pin)) throw new HttpError(400, 'That PIN is too easy to guess. Avoid 1234, 0000 and repeated digits');
  return pin;
};

// Counts a wrong guess and blocks after 5 within 15 minutes
async function checkPin(customer, pin) {
  const key = `app-pin-try:${customer.id}`;
  await attempt(key, MAX_WRONG);
  if (!(await checkAppPin(customer.id, pin, customer.appPinHash))) throw new HttpError(401, 'Wrong app PIN');
  await redis.del(key);
}

const withHash = async (id) => {
  const customer = await Customer.findById(id).select('+appPinHash');
  if (!customer) throw new HttpError(404, 'Profile not found');
  return customer;
};

// Opens the app. Only a lock token (from an earlier login) is accepted here.
appLock.post('/unlock', allow('upi-lock'), async (req, res) => {
  const customer = await withHash(req.user.id);
  if (!customer.appPinHash || customer.appPinVersion !== req.user.v)
    throw new HttpError(401, 'The app PIN changed. Please log in with your email again');
  try {
    await checkPin(customer, str(req.body.pin, 'PIN'));
  } catch (error) {
    // A stolen lock token must not be guessable slowly: 15 wrong PINs in a day cancel it and need the email OTP again
    if (error.status === 401) {
      const total = await redis.incr(`app-pin-day:${customer.id}`);
      if (total === 1) await redis.expire(`app-pin-day:${customer.id}`, 86400);
      if (total >= 15) {
        customer.appPinVersion += 1;
        await customer.save();
        await redis.del(`app-pin-day:${customer.id}`);
        throw new HttpError(401, 'Too many wrong PINs. Please log in with your email again');
      }
    }
    throw error;
  }
  await redis.del(`app-pin-day:${customer.id}`);
  res.json({ token: sign(customer.id, 'upi', customer.tokenVersion ?? 0) });
});

appLock.post('/set', allow('upi'), async (req, res) => {
  const pin = newPin(req.body.pin);
  const customer = await withHash(req.user.id);
  if (customer.appPinHash) throw new HttpError(409, 'An app PIN already exists. Use change PIN');
  customer.appPinHash = await hashAppPin(customer.id, pin);
  customer.appPinVersion += 1;
  await customer.save();
  res.json({ lockToken: signLock(customer.id, customer.appPinVersion) });
});

appLock.post('/change', allow('upi'), async (req, res) => {
  const customer = await withHash(req.user.id);
  if (!customer.appPinHash) throw new HttpError(409, 'No app PIN is set yet');
  const pin = newPin(req.body.newPin);
  await checkPin(customer, str(req.body.oldPin, 'Current PIN'));
  if (await checkAppPin(customer.id, pin, customer.appPinHash)) throw new HttpError(400, 'Choose a different PIN');
  customer.appPinHash = await hashAppPin(customer.id, pin);
  customer.appPinVersion += 1;
  await customer.save();
  res.json({ lockToken: signLock(customer.id, customer.appPinVersion) });
});

appLock.post('/remove', allow('upi'), async (req, res) => {
  const customer = await withHash(req.user.id);
  if (!customer.appPinHash) throw new HttpError(409, 'No app PIN is set');
  await checkPin(customer, str(req.body.pin, 'PIN'));
  customer.appPinHash = undefined;
  customer.appPinVersion += 1;
  await customer.save();
  res.json({ ok: true });
});
