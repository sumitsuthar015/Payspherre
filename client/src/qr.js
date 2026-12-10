// Same link style that UPI QR codes use
export const makeQrText = (upiId, name, amount = '') => {
  const query = new URLSearchParams({ pa: upiId, pn: name, cu: 'INR' });
  const fixedAmount = Number(amount);
  if (Number.isFinite(fixedAmount) && fixedAmount > 0 && fixedAmount <= 100000) query.set('am', fixedAmount.toFixed(2));
  return `upi://pay?${query.toString()}`;
};

export function readQrText(text) {
  let url;
  try { url = new URL(text); } catch { return null; }
  const to = url.searchParams.get('pa');
  if (url.protocol !== 'upi:' || !to?.toLowerCase().endsWith('@paysphere')) return null;
  const amount = Number(url.searchParams.get('am'));
  return { to, amount: amount > 0 && amount <= 100000 ? String(amount) : '' };
}
