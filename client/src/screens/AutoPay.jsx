import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';

export default function AutoPay({ token, accounts, logout, close, onCount }) {
  const [mandates, setMandates] = useState([]);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    const rows = await api('/upi/mandates', { token });
    setMandates(rows);
    onCount(rows.filter((m) => m.status === 'active').length);
  }, [token, onCount]);
  useEffect(() => { run(load); }, [load]);

  const review = (e) => {
    const values = formData(e);
    run(async () => {
      setMessage('');
      const amountPaise = Math.round(Number(values.amount) * 100);
      if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) throw new Error('Enter a monthly amount of at least ₹1');
      setPin('');
      setPending({
        accountId: values.accountId, to: values.to, amountPaise,
        note: values.note, dayOfMonth: Number(values.dayOfMonth), consent: values.consent === 'yes',
      });
    });
  };

  const confirm = (enteredPin) => {
    run(async () => {
      setBusy(true);
      try {
        await api('/upi/mandates', { token, body: { ...pending, pin: enteredPin } });
        setPending(null); setPin(''); setCreating(false);
        setMessage('Monthly mandate created');
        await load();
      } catch (e) {
        setPin('');
        throw e;
      } finally { setBusy(false); }
    });
  };

  const changeStatus = (mandate, action) => run(async () => {
    setMessage('');
    const nextStatus = action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : 'active';
    const prev = mandates;
    const optimistic = mandates.map((m) => (m.id === mandate.id ? { ...m, status: nextStatus } : m));
    // Optimistic UI: reflect mandate status & active count immediately, rolling back on failure
    setMandates(optimistic);
    onCount(optimistic.filter((m) => m.status === 'active').length);
    setMessage(action === 'cancel' ? 'Mandate cancelled' : action === 'pause' ? 'Mandate paused' : 'Mandate resumed');
    try {
      await api(`/upi/mandates/${mandate.id}/status`, { token, body: { action } });
      await load();
    } catch (err) {
      setMandates(prev);
      onCount(prev.filter((m) => m.status === 'active').length);
      setMessage('');
      throw err;
    }
  });

  const acct = pending ? accounts.find((a) => a.id === pending.accountId) : null;

  return <Sheet title="AutoPay mandates" close={close}>
    {pending ? (
      <PinPad
        compact
        length={6}
        value={pin}
        onChange={setPin}
        onSubmit={confirm}
        meta={acct ? `${acct.bankName} ···· ${acct.last4}` : 'AutoPay mandate'}
        amount={rupees(pending.amountPaise)}
        title="Enter UPI PIN"
        subtitle={`Monthly to ${pending.to} on day ${pending.dayOfMonth}`}
        error={error}
        busy={busy}
        extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={() => { setPending(null); setPin(''); }}>Back</button></div>}
      />
    ) : <>
      <div className="autopay-info"><b>Monthly demo payments</b><p>Active mandates can debit the selected demo account on their scheduled date. You can pause or cancel them any time.</p></div>
      {mandates.length === 0 ? <p className="muted">No mandates yet</p> : <div className="list mandate-list">
        {mandates.map((m) => <div className="mandate" key={m.id}>
          <div className="mandate-main"><i className="bubble"><span>₹</span></i><span><b>{m.note}</b><small>To {m.payeeName} · {m.account} ···· {m.last4}</small><small>{rupees(m.amountPaise)} monthly · next {new Date(m.nextRunAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</small></span></div>
          <div className="mandate-actions"><span className={`request-status ${m.status}`}>{m.status}</span>
            {m.status === 'active' && <button className="chip" onClick={() => changeStatus(m, 'pause')}>Pause</button>}
            {m.status === 'paused' && <button className="chip on" onClick={() => changeStatus(m, 'resume')}>Resume</button>}
            {m.status !== 'cancelled' && <button className="chip" onClick={() => changeStatus(m, 'cancel')}>Cancel</button>}
          </div>
        </div>)}
      </div>}
      {creating ? <form className="stack mandate-form" onSubmit={review}>
        <h3>New monthly mandate</h3>
        <p className="muted">This will send a recurring payment from your selected account. Choose only a demo recipient you recognize.</p>
        <label>Recipient UPI ID<input name="to" placeholder="name@paysphere" required /></label>
        <label>Pay from<select name="accountId" required defaultValue={accounts[0]?.id}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}</select></label>
        <label>Monthly amount (₹)<input name="amount" type="number" min="1" step="0.01" inputMode="decimal" placeholder="0.00" required /></label>
        <label>Payment note<input name="note" maxLength="80" placeholder="Rent or recharge" /></label>
        <label>Debit every month on<select name="dayOfMonth" defaultValue="1">{Array.from({ length: 28 }, (_, i) => {
          const day = i + 1;
          const ordinal = day % 100 >= 11 && day % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
          return <option key={day} value={day}>{day}{ordinal} of the month</option>;
        })}</select></label>
        <label className="mandate-consent"><input type="checkbox" name="consent" value="yes" required />I authorize this monthly demo payment until I pause or cancel it.</label>
        <div className="row"><button disabled={!accounts.length}>Continue to UPI PIN</button><button type="button" className="ghost" onClick={() => setCreating(false)}>Back</button></div>
      </form> : <button disabled={!accounts.length} onClick={() => { setMessage(''); setCreating(true); }}>Create monthly mandate</button>}
      {error && <p className="error">{error}</p>}
      {message && <p className="notice">{message}</p>}
    </>}
  </Sheet>;
}
