import { HttpError } from './auth.js';

// Talks to the Python OTP service (see otp-service/). Used when OTP_SERVICE_URL is set.
export const otpServiceOn = () => Boolean(process.env.OTP_SERVICE_URL);

async function call(path, body) {
  const base = process.env.OTP_SERVICE_URL.replace(/\/+$/, '');
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': process.env.OTP_SERVICE_KEY || '' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpError(503, 'OTP service is not reachable. Try again in a minute');
  }
  if (res.status === 429) throw new HttpError(429, 'Please wait before asking for another OTP');
  if (!res.ok) {
    const failure = await res.json().catch(() => ({}));
    const detail = typeof failure.detail === 'string' ? failure.detail : '';
    throw new HttpError(503, detail || `OTP service returned HTTP ${res.status}`);
  }
  return res.json();
}

export async function sendOtp(email) {
  const r = await call('/otp/send', { email });
  if (!r.delivered) throw new HttpError(503, 'Email delivery failed. Check the OTP service mail settings');
  return { sent: true, delivered: true };
}

export async function checkOtp(email, otp) {
  return Boolean((await call('/otp/verify', { email, otp })).valid);
}
