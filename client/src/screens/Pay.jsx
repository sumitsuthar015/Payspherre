import { useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';
import Icon from '../components/Icon.jsx';
import { initialsOf } from './Home.jsx';

export default function Pay({ token, accounts, logout, close, scanned }) {
  const [payee, setPayee] = useState(null);
  const [amount, setAmount] = useState(scanned?.amount ?? '');
  const [order, setOrder] = useState(null);
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  const [scheduleMode, setScheduleMode] = useState(false);
  const [scheduled, setScheduled] = useState(null);
  const [error, run] = useRun(logout);

  const minScheduleDate = () => {
    const d = new Date(Date.now() + 10 * 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  // A scanned QR skips the "enter number" screen
  useEffect(() => {
    if (scanned) run(async () => setPayee(await api('/upi/lookup', { token, body: { to: scanned.to } })));
  }, []);
  const find = (e) => {
    const body = formData(e);
    run(async () => setPayee(await api('/upi/lookup', { token, body })));
  };
  const review = (e) => {
    const { accountId, note } = formData(e);
    // One requestId per order, so retrying cannot pay twice
    setOrder({ to: payee.upiId, accountId, note, amountPaise: Math.round(Number(amount) * 100), requestId: `${Date.now()}-${Math.random()}` });
  };
  const confirm = (e) => {
    const { pin } = formData(e);
    run(async () => {
      setBusy(true);
      try { setDone(await api('/upi/pay', { token, body: { ...order, pin } })); }
      finally { setBusy(false); }
    });
  };

  const schedulePayment = (e) => {
    const values = formData(e);
    run(async () => {
      const amountPaise = Math.round(Number(amount) * 100);
      const runAt = new Date(values.runAt);
      if (!Number.isSafeInteger(amountPaise) || amountPaise < 100 || amountPaise > 100_000_000) throw new Error('Enter a valid payment amount');
      if (runAt.getTime() < Date.now() + 60_000) throw new Error('Choose a future date and time');
      setBusy(true);
      try {
        setScheduled(await api('/upi/scheduled-payments', { token, body: {
          to: payee.upiId, accountId: values.accountId, amountPaise,
          note: values.note, runAt: runAt.toISOString(), pin: values.pin,
        } }));
      } finally { setBusy(false); }
    });
  };

  const back = order ? () => setOrder(null) : close;

  return (
    <div className="pay-screen">
      <div className="pay-top">
        <button className="round" aria-label="Back" disabled={busy} onClick={scheduleMode ? () => setScheduleMode(false) : done || scheduled ? close : back}><Icon name="back" /></button>
        <b>{scheduleMode ? 'Schedule payment' : 'Send money'}</b>
        <i className="bubble ok"><Icon name="check" /></i>
      </div>
    <div className="body">
      {scheduled ? (
        <div className="card center">
          <div className="mark ok">✓</div><h2>Payment scheduled</h2>
          <p className="balance">{rupees(Math.round(Number(amount) * 100))}</p>
          <p>To {payee.name}</p><p className="muted">{new Date(scheduled.runAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
          <p className="notice">The demo payment will be attempted at the scheduled time. You can cancel it in Profile.</p>
          <button onClick={close}>Done</button>
        </div>
      ) : done ? (
        <div className="card center">
          <div className={done.status === 'success' ? 'mark ok' : 'mark bad'}>{done.status === 'success' ? '✓' : '✕'}</div>
          <h2>Payment {done.status === 'success' ? 'successful' : 'failed'}</h2>
          <p className="balance">{rupees(done.amountPaise)}</p>
          <p>To {done.payeeName}</p>
          {done.reason && <p className="error">{done.reason}</p>}
          <button onClick={close}>Done</button>
        </div>
      ) : !payee ? (
        <form className="card" onSubmit={find}>
          <h2>Send money</h2>
          <input name="to" placeholder="Mobile number or UPI ID" required />
          <button>Continue</button>
        </form>
      ) : !order && scheduleMode ? (
        <form className="card stack schedule-form" onSubmit={schedulePayment}>
          <h2>Schedule payment to {payee.name}</h2><p className="mono">{payee.upiId}</p>
          <label>Amount (₹)<input type="number" min="1" max="100000" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required readOnly={Boolean(scanned?.amount)} /></label>
          <label>Date and time<input name="runAt" type="datetime-local" min={minScheduleDate()} required /></label>
          <label>Note<input name="note" maxLength="80" placeholder="Optional" /></label>
          <label>Pay from<select name="accountId" defaultValue={accounts[0].id}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}</select></label>
          <label>UPI PIN<input name="pin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="Confirm scheduled payment" required /></label>
          <p className="muted">Your demo account will be debited only if it has enough balance at that time. Cancel from Profile before it runs.</p>
          <button disabled={busy}>{busy ? 'Scheduling…' : `Schedule ${Number(amount) > 0 ? rupees(Math.round(Number(amount) * 100)) : 'payment'}`}</button>
          <button type="button" className="ghost" onClick={() => setScheduleMode(false)}>Back to pay now</button>
        </form>
      ) : !order ? (
        <form className="amount-form" onSubmit={review}>
          <i className="payee-icon">{initialsOf(payee.name)}</i>
          <h2>Paying {payee.name}</h2>
          <p className="mono">{payee.upiId}</p>
          <label className="amount-line">₹
            <input type="number" min="1" max="100000" step="0.01" placeholder="0" value={amount}
              style={{ width: `${Math.max(1, amount.length) + 0.5}ch` }} onChange={(e) => setAmount(e.target.value)} required autoFocus readOnly={Boolean(scanned?.amount)} />
          </label>
          <div className="row mid">
            {[100, 200, 500].map((n) => <button type="button" key={n} className="chip" onClick={() => setAmount(String(Number(amount) + n))}>+₹{n}</button>)}
          </div>
          <input className="note" name="note" maxLength={60} placeholder="Add a note (optional)" />
          <div className="pay-bottom">
            <button type="button" className="ghost" onClick={() => setScheduleMode(true)}>Schedule payment</button>
            <label className="account-pick">
              <i className="bubble"><Icon name="bank" /></i>
              <select name="accountId" defaultValue={accounts[0].id}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} •••• {a.last4}</option>)}
              </select>
            </label>
            <button className="pay-button">Pay{Number(amount) > 0 && ` ₹${Number(amount).toLocaleString('en-IN')}`}</button>
            <small>Demo payment • protected by your UPI PIN</small>
          </div>
        </form>
      ) : (
        <form className="card center" onSubmit={confirm}>
          <h2>Enter UPI PIN</h2>
          <p>{rupees(order.amountPaise)} to {payee.name}</p>
          <input name="pin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="6-digit PIN" required autoFocus />
          <button disabled={busy}>{busy ? 'Paying…' : 'Confirm payment'}</button>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </div>
    </div>
  );
}
