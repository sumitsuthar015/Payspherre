import jwt from 'jsonwebtoken';

export const sign = (id, role) => jwt.sign({ id, role }, process.env.SESSION_SECRET, { expiresIn: '2h' });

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
