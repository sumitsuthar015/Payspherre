import helmet from 'helmet';

// Origins allowed to call the API from a browser, for example https://pay.example.com
const allowedOrigins = () => (process.env.ALLOWED_ORIGIN || '').split(',').map((o) => o.trim()).filter(Boolean);

// Blocks state-changing requests that come from another website.
// With ALLOWED_ORIGIN empty (local development) nothing is blocked.
export function originCheck(req, res, next) {
  const list = allowedOrigins();
  const origin = req.get('origin');
  if (list.length === 0 || !origin || ['GET', 'HEAD', 'OPTIONS'].includes(req.method) || list.includes(origin)) return next();
  res.status(403).json({ error: 'Origin not allowed' });
}

export function security(app) {
  app.disable('x-powered-by');
  // Set TRUST_PROXY=1 when nginx or another proxy sits in front, so client IPs are real
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
  app.use(helmet());
  // Payment responses must never be stored by the browser or a proxy
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', originCheck);
}
