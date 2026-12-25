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

// Keeps the two apps apart when they live on different addresses.
// STAFF_HOST    e.g. bank.example.com : the only address that may use /api/admin (employees and managers)
// CUSTOMER_HOST e.g. pay.example.com  : the only address that may use /api/upi and /api/bank (customers)
// Leave both empty in development. nginx must pass the original Host header (proxy_set_header Host $host).
// The address is read from the Host header (nginx on one domain) or from the Origin header
// (frontend on its own address, API somewhere else, e.g. Cloudflare Pages + Render).
// This is an extra fence: the real protection is that staff routes need a staff login token.
export function hostGate(envName) {
  return (req, res, next) => {
    const allowed = (process.env[envName] || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (allowed.length === 0) return next();
    let originHost = '';
    try { originHost = new URL(req.get('origin') || req.get('referer') || '').host.toLowerCase(); } catch { /* no origin */ }
    if (allowed.includes(req.hostname.toLowerCase()) || (originHost && allowed.includes(originHost))) return next();
    res.status(404).json({ error: 'Not found' });
  };
}

// Strips MongoDB operator injection keys (starting with "$" or containing ".").
// Safe on Express 5 where req.query is a fresh getter on each read.
export function stripDangerousKeys(value, depth = 0) {
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) stripDangerousKeys(item, depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      delete value[key];
    } else {
      stripDangerousKeys(value[key], depth + 1);
    }
  }
  return value;
}

export function nosqlSanitize(req, _res, next) {
  if (req.body && typeof req.body === 'object') stripDangerousKeys(req.body);
  if (req.params && typeof req.params === 'object') stripDangerousKeys(req.params);
  if (req.query && typeof req.query === 'object') {
    const cleaned = stripDangerousKeys({ ...req.query });
    Object.defineProperty(req, 'query', { value: cleaned, configurable: true, enumerable: true });
  }
  next();
}

// Lets the website addresses in ALLOWED_ORIGIN call this API from the browser (needed when the site and API are on different addresses)
export function cors(req, res, next) {
  const origin = req.get('origin');
  if (origin && allowedOrigins().includes(origin)) {
    res.set({
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-Request-Id, traceparent',
      'Access-Control-Expose-Headers': 'X-Page, X-Limit, X-Total-Count, X-Has-More, X-Request-Id, traceparent',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Max-Age': '600',
    });
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}

export function security(app) {
  app.disable('x-powered-by');
  // Set TRUST_PROXY=1 when nginx or another proxy sits in front, so client IPs are real
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
  app.use(helmet());
  // Payment responses must never be stored by the browser or a proxy
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', cors);
  app.use('/api', originCheck);
}
