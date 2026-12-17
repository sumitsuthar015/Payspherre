import { useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';

// type is "self" (between own accounts) or "bank" (account number + IFSC)
export default function Transfer({ token, type, accounts, logout, close }) {
  const [order, setOrder] = useState(null);
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(accounts[0].id);
  const [error, run] = useRun(logout);
  const self = type === 'self';
  const others = accounts.filter((a) => a.id !== from);
  const label = (a) => `${a.bankName} •••• ${a.last4}`;

  const review = (e) => {
    const { amount, ...fields } = formData(e);
    run(async () => {
      const name = self
        ? label(accounts.find((a) => a.id === fields.toAccountId))
        : (await api('/upi/bank-lookup', { token, body: fields })).name;
      setOrder({ name, body: { ...fields, accountId: from, amountPaise: Math.round(Number(amount) * 100), requestId: `${Date.now()}-${Math.random()}` } });
    });
  };
  const confirm = (e) => {
    const { pin } = formData(e);
    run(async () => {
      setBusy(true);
      try { setDone(await api(self ? '/upi/self' : '/upi/bank-pay', { token, body: { ...order.body, pin } })); }
      finally { setBusy(false); }
    });
  };

  return (
    <div className="body">
      {done ? (
        <div className="card center">
          <div className={done.status === 'success' ? 'mark ok' : 'mark bad'}>{done.status === 'success' ? '✓' : '✕'}</div>
          <h2>Transfer {done.status === 'success' ? 'successful' : 'failed'}</h2>
          <p className="balance">{rupees(done.amountPaise)}</p>
          <p>{done.payeeName}</p>
          {done.reason && <p className="error">{done.reason}</p>}
          <button onClick={close}>Done</button>
        </div>
      ) : self && accounts.length < 2 ? (
        <div className="card"><h2>To self</h2><p>Link a second bank account first: Profile → Add bank.</p></div>
      ) : !order ? (
        <form className="card" onSubmit={review}>
          <h2>{self ? 'Transfer to self' : 'Pay to bank account'}</h2>
          <label>From
            <select value={from} onChange={(e) => setFrom(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}</select>
          </label>
          {self ? (
            <label>To
              <select name="toAccountId" key={from}>{others.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}</select>
            </label>
          ) : (
            <>
              <input name="accountNumber" inputMode="numeric" pattern="\d{12}" placeholder="12-digit account number" required />
              <input name="ifsc" pattern="[A-Za-z]{4}\d{7}" placeholder="IFSC, like SAHY0000001" required />
            </>
          )}
          <input name="amount" type="number" min="1" max="100000" step="0.01" placeholder="Amount in rupees" required />
          <button>Continue</button>
        </form>
      ) : (
        <form className="card center" onSubmit={confirm}>
          <h2>Enter UPI PIN</h2>
          <p>{rupees(order.body.amountPaise)} to {order.name}</p>
          <input name="pin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="6-digit PIN" required autoFocus />
          <button disabled={busy}>{busy ? 'Paying…' : 'Confirm'}</button>
        </form>
      )}
      {error && <p className="error">{error}</p>}
      {!done && <button className="ghost" disabled={busy} onClick={close}>Cancel</button>}
    </div>
  );
}
