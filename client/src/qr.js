// Same link style that UPI QR codes use
export const makeQrText = (upiId, name) => `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(name)}&cu=INR`;

export function readQrText(text) {
  let url;
  try { url = new URL(text); } catch { return null; }
  const to = url.searchParams.get('pa');
  if (url.protocol !== 'upi:' || !to?.toLowerCase().endsWith('@paysphere')) return null;
  const amount = Number(url.searchParams.get('am'));
  return { to, amount: amount > 0 && amount <= 100000 ? String(amount) : '' };
}
