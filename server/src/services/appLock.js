import { createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';

export const isAppPin = (v) => typeof v === 'string' && /^\d{4}$/.test(v);

// PINs everybody guesses first
const WEAK = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
  '1234', '2345', '3456', '4567', '5678', '6789', '0123', '4321', '3210', '9876', '8765', '7654', '6543', '5432',
  '1212', '2580', '1004', '2000', '1122']);
export const isWeakPin = (pin) => WEAK.has(pin);

// A 4-digit PIN has only 10,000 possibilities, so a plain hash could be guessed in a second if the
// database leaked. The PIN is first mixed with a secret from the server (APP_PIN_PEPPER, or SESSION_SECRET)
// and the person's id, and that result is then hashed with bcrypt.
const mixed = (customerId, pin) => createHmac('sha256', process.env.APP_PIN_PEPPER || process.env.SESSION_SECRET)
  .update(`${customerId}:${pin}`).digest('hex');

export const hashAppPin = (customerId, pin) => bcrypt.hash(mixed(customerId, pin), 10);
export const checkAppPin = (customerId, pin, hash) => Boolean(hash) && isAppPin(pin) && bcrypt.compare(mixed(customerId, pin), hash);
