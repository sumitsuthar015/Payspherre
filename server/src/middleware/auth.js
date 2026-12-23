import jwt from 'jsonwebtoken';
import { Customer, Staff } from '../models/index.js';

export const sign = (id, role, tv = 0) => jwt.sign({ id, role, tv }, process.env.SESSION_SECRET, { expiresIn: '2h', algorithm: 'HS256' });

// Kept on the phone after login. It can do one thing only: open the app with the 4-digit app PIN.
// "v" ties it to the current PIN, so changing or removing the PIN cancels old lock tokens.
export const signLock = (id, v) => jwt.sign({ id, role: 'upi-lock', v }, process.env.SESSION_SECRET, { expiresIn: '30d', algorithm: 'HS256' });

export const allow = (...roles) => async (req, res, next) => {
  try {
    req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), process.env.SESSION_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Please log in' });
  }
  if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed' });
  if (req.user.role === 'upi-lock') return next();
  try {
    const Model = ['employee', 'manager'].includes(req.user.role) ? Staff : Customer;
    const query = Model.findById(req.user.id).select('tokenVersion');
    const record = await (typeof query.lean === 'function' ? query.lean() : query);
    if (!record || (record.tokenVersion ?? 0) !== (req.user.tv ?? 0)) {
      return res.status(401).json({ error: 'Session expired. Please log in again' });
    }
  } catch (error) {
    if (error.name === 'CastError') return res.status(401).json({ error: 'Please log in' });
    return next(error);
  }
  next();
};

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Accept only real strings, which also blocks MongoDB operator injection
export const str = (v, field) => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${field} is required`);
  return v.trim();
};
