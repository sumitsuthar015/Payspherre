// The bank page and the UPI app run on the same address, so they share browser storage.
// When the bank session starts or ends, any UPI session left in this browser must go too,
// otherwise the next person would open the previous person's UPI app.
export function clearUpiSession() {
  try { sessionStorage.removeItem('upi'); } catch { /* storage blocked */ }
  try { localStorage.removeItem('upi-lock'); } catch { /* storage blocked */ }
}

// Reads the customer id inside a login token (the token is signed by the server, this only reads it)
export function idInToken(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).id ?? null;
  } catch { return null; }
}

// Each login token belongs to one customer. When this browser has a bank login, any UPI login or
// lock left here by a DIFFERENT customer is removed, so a person only ever reaches their own UPI.
export function reconcileUpiWithBank() {
  let bank = null; let upi = null; let lock = null;
  try { bank = sessionStorage.getItem('customer'); upi = sessionStorage.getItem('upi'); lock = localStorage.getItem('upi-lock'); } catch { return; }
  const bankId = bank && idInToken(bank);
  if (!bankId) return;
  const foreign = [upi, lock].some((t) => t && idInToken(t) !== bankId);
  if (foreign) clearUpiSession();
}
