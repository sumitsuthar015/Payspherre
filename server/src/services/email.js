import { HttpError } from '../middleware/auth.js';

// Sends mail through Brevo's HTTPS API (free plan is enough for a demo).
// Needs BREVO_API_KEY and BREVO_SENDER_EMAIL (a sender you verified inside Brevo).
const ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

export const emailConfigured = () => Boolean(process.env.BREVO_API_KEY && process.env.BREVO_SENDER_EMAIL);

export async function sendEmail({ to, subject, text, html }) {
  if (!emailConfigured()) throw new HttpError(503, 'Email is not set up. Add the Brevo settings to server/.env');
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: process.env.BREVO_SENDER_NAME || 'PaySphere', email: process.env.BREVO_SENDER_EMAIL },
        to: [{ email: to }],
        subject,
        textContent: text,
        ...(html && { htmlContent: html }),
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpError(503, 'Email service is not reachable. Try again in a minute');
  }
  if (!res.ok) {
    // Log upstream details on the server only; never expose provider internals to clients
    const payload = await res.json().catch(() => ({}));
    const detail = typeof payload.message === 'string' ? payload.message.slice(0, 200) : '';
    console.error(`Brevo email failed (HTTP ${res.status}): ${detail || 'no error detail returned'}`);
    if (res.status === 429) throw new HttpError(503, 'Email service is busy. Wait before requesting another email');
    if (res.status === 401 || res.status === 403 || res.status === 400) {
      throw new HttpError(503, 'Email service could not send the message right now');
    }
    throw new HttpError(503, 'Email service is temporarily unavailable');
  }
}

// Best-effort security notification (never blocks the caller if email delivery fails)
export async function sendSecurityAlert({ to, subject, text, mail = sendEmail }) {
  if (!to || !emailConfigured()) return;
  try {
    await mail({ to, subject, text });
  } catch (error) {
    console.error('Security alert email failed:', error.message);
  }
}
