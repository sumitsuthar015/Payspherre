import jwt from 'jsonwebtoken';

export const sign = (id, role) => jwt.sign({ id, role }, process.env.SESSION_SECRET, { expiresIn: '2h' });

// Kept on the phone after login. It can do one thing only: open the app with the 4-digit app PIN.
// "v" ties it to the current PIN, so changing or removing the PIN cancels old lock tokens.
export const signLock = (id, v) => jwt.sign({ id, role: 'upi-lock', v }, process.env.SESSION_SECRET, { expiresIn: '30d' });

export const allow = (...roles) => (req, res, next) => {
  try {
    req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), process.env.SESSION_SECRET);
  } catch {
    return res.status(401).json({ error: 'Please log in' });
  }
  if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed' });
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
