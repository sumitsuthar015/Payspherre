import { ResultMark, CountUp } from '../components/Result.jsx';
import { useEffect, useState } from 'react';
import { api, rupees, useRun, formData, newRequestId } from '../lib/ui.jsx';
import { useKeyboardInset } from '../lib/useKeyboardInset.js';
import { paiseToInput } from '../lib/qr.js';
import Icon from '../components/Icon.jsx';
import PinPad from '../components/PinPad.jsx';
import NumericKeypad from '../components/NumericKeypad.jsx';
import Receipt from '../components/Receipt.jsx';
import PaymentSuccess from '../components/PaymentSuccess.jsx';
import { initialsOf } from './Home.jsx';

function PayeeBadges({ payee }) {
  if (!payee) return null;
  const isMerchant = payee.payeeType === 'MERCHANT';
  return (
    <div className="payee-badges center">
      <span className={`badge-pill ${isMerchant ? 'merchant' : 'person'}`}>{payee.payeeType || 'PERSON'}</span>
      {payee.mcc && <span className="badge-pill">MCC {payee.mcc}</span>}
      {payee.verifiedMerchant && <span className="badge-pill verified">Verified merchant</span>}
      <span className="badge-pill account">{payee.accountType || 'SAVINGS'}</span>
      {payee.qrVerified === true && (
        <span className={`badge-pill ${payee.qrMode === 'DYNAMIC' ? 'warn' : 'verified'}`}>
          Signed {payee.qrMode} QR
        </span>
      )}
      {payee.qrVerified === false && (
        <span className="badge-pill warn">Unsigned QR</span>
      )}
    </div>
  );
}

export default function Pay({ token, accounts, logout, close, scanned }) {
  useKeyboardInset();
  const initialVerified = scanned?.verified ? scanned : null;
  const needsLookup = Boolean(scanned && !scanned.verified && scanned.to);
  const [payee, setPayee] = useState(initialVerified);
  const [lookingUp, setLookingUp] = useState(needsLookup);
  const [amount, setAmount] = useState(() => {
    if (initialVerified?.amountPaise != null) return paiseToInput(initialVerified.amountPaise);
    return scanned?.amount ?? '';
  });
  const [order, setOrder] = useState(null);
  const [pin, setPin] = useState('');
  const [done, setDone] = useState(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scheduleMode, setScheduleMode] = useState(false);
  const [scheduleOrder, setScheduleOrder] = useState(null);
  const [scheduled, setScheduled] = useState(null);
  const [error, run] = useRun(logout);

  const amountLocked = Boolean(payee?.amountLocked || scanned?.amount);

  const minScheduleDate = () => {
    const d = new Date(Date.now() + 10 * 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  // A scanned QR skips the "enter number" screen (already verified via /upi/qr/verify)
  useEffect(() => {
    if (!needsLookup) return undefined;
    let active = true;
    setLookingUp(true);
    run(async () => {
      try {
        const result = await api('/upi/lookup', { token, body: { to: scanned.to } });
        if (active) setPayee(result);
      } finally {
        if (active) setLookingUp(false);
      }
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const find = (e) => {
    const body = formData(e);
    setLookingUp(true);
    run(async () => {
      try { setPayee(await api('/upi/lookup', { token, body })); }
      finally { setLookingUp(false); }
    });
  };
  const review = (e) => {
    if (!payee) { e.preventDefault(); return; }
    const { accountId, note } = formData(e);
    // One requestId per order, so retrying cannot pay twice
    setPin('');
    setOrder({
      to: payee.upiId,
      accountId,
      note,
      amountPaise: Math.round(Number(amount) * 100),
      requestId: newRequestId(),
      ...(payee.qrRef && { qrRef: payee.qrRef }),
    });
  };
  const confirm = (enteredPin) => {
    run(async () => {
      setBusy(true);
      try {
        const result = await api('/upi/pay', {
          token,
          headers: { 'Idempotency-Key': order.requestId },
          body: { ...order, pin: enteredPin },
        });
        setDone(result);
        setShowReceipt(result.status !== 'success');
        try {
          if (result.status === 'pending' && result.txnId) localStorage.setItem('ps-pending-txn', result.txnId);
          else localStorage.removeItem('ps-pending-txn');
        } catch { /* storage blocked */ }
      } catch (e) {
        setPin('');
        throw e;
      } finally {
        setBusy(false);
      }
    });
  };
  const refreshStatus = () => run(async () => {
    if (!done?.txnId) return;
    setBusy(true);
    try {
      const latest = await api(`/upi/payments/${encodeURIComponent(done.txnId)}/verify`, { token, body: {} });
      setDone(latest);
      if (latest.status !== 'pending') {
        try { localStorage.removeItem('ps-pending-txn'); } catch { /* ignore */ }
      }
    } finally {
      setBusy(false);
    }
  });

  const reviewSchedule = (e) => {
    const values = formData(e);
    run(async () => {
      const amountPaise = Math.round(Number(amount) * 100);
      const runAt = new Date(values.runAt);
      if (!Number.isSafeInteger(amountPaise) || amountPaise < 100 || amountPaise > 100_000_000) throw new Error('Enter a valid payment amount');
      if (runAt.getTime() < Date.now() + 60_000) throw new Error('Choose a future date and time');
      setPin('');
      setScheduleOrder({
        to: payee.upiId, accountId: values.accountId, amountPaise,
        note: values.note, runAt: runAt.toISOString(),
      });
    });
  };
  const confirmSchedule = (enteredPin) => {
    run(async () => {
      setBusy(true);
      try {
        setScheduled(await api('/upi/scheduled-payments', {
          token, body: { ...scheduleOrder, pin: enteredPin },
        }));
        setScheduleOrder(null);
      } catch (e) {
        setPin('');
        throw e;
      } finally { setBusy(false); }
    });
  };

  const previewPayee = !payee && lookingUp && scanned?.name
    ? { name: scanned.name, upiId: scanned.to, pendingVerify: true }
    : null;
  const shownPayee = payee || previewPayee;

  const back = scheduleOrder ? () => { setScheduleOrder(null); setPin(''); } : order ? () => setOrder(null) : close;

  if (done) {
    if (done.status === 'success' && !showReceipt) {
      return (
        <PaymentSuccess
          amountPaise={done.amountPaise}
          payeeName={done.payeeName || payee?.name || 'Payee'}
          upiId={done.payeeUpi || payee?.upiId || ''}
          at={done.createdAt || new Date().toISOString()}
          riskFlags={done.riskFlags || []}
          onViewReceipt={() => setShowReceipt(true)}
          onDone={close}
        />
      );
    }
    return (
      <Receipt
        inline
        transaction={{
          ...done,
          at: done.createdAt || new Date().toISOString(),
          name: done.payeeName || payee?.name || 'Payee',
          upiId: done.payeeUpi || payee?.upiId || '',
          sent: true,
          self: false,
          note: order?.note || done.note || '',
        }}
        token={token}
        accounts={accounts}
        isMerchant={false}
        logout={logout}
        onCheckStatus={done.status === 'pending' ? refreshStatus : undefined}
        checkingStatus={busy}
        close={close}
      />
    );
  }

  return (
    <div className="pay-screen">
      <div className="pay-top">
        <button className="round" aria-label="Back" disabled={busy} onClick={done || scheduled ? close : scheduleOrder ? back : scheduleMode ? () => setScheduleMode(false) : back}><Icon name="back" /></button>
        <b>{scheduleMode ? 'Schedule payment' : 'Send money'}</b>
        <i className="bubble ok"><Icon name="check" /></i>
      </div>
      <div className="body">
        {scheduled ? (
          <div className="card center">
            <ResultMark ok /><h2>Payment scheduled</h2>
            <p className="balance">{rupees(Math.round(Number(amount) * 100))}</p>
            <p>To {payee.name}</p><p className="muted">{new Date(scheduled.runAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
            <p className="notice">The demo payment will be attempted at the scheduled time. You can cancel it in Profile.</p>
            <button onClick={close}>Done</button>
          </div>
        ) : !shownPayee && lookingUp ? (
          <div className="amount-form" role="status" aria-live="polite" aria-label="Verifying payee">
            <div className="skeleton" style={{ width: '100%', maxWidth: 280, display: 'grid', justifyItems: 'center', gap: 12 }}>
              <i style={{ width: 64, height: 64, borderRadius: '50%' }} />
              <i style={{ width: '68%', height: 22 }} />
              <i style={{ width: '48%', height: 14 }} />
            </div>
            <p className="muted">Verifying payee details…</p>
          </div>
        ) : !shownPayee ? (
          <form className="card" onSubmit={find}>
            <h2>Send money</h2>
            <input name="to" defaultValue={scanned?.to || ''} placeholder="Mobile number or UPI ID" required />
            <button disabled={lookingUp}>{lookingUp ? 'Checking…' : 'Continue'}</button>
          </form>
        ) : !order && scheduleOrder ? (
          <div className="pinpad-screen">
            <PinPad
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={confirmSchedule}
              meta={(() => {
                const acct = accounts.find((a) => a.id === scheduleOrder.accountId);
                return acct ? `${acct.bankName} •••• ${acct.last4}` : 'Scheduled payment';
              })()}
              amount={rupees(scheduleOrder.amountPaise)}
              title="Enter UPI PIN"
              subtitle={`Schedule to ${payee.name} · ${new Date(scheduleOrder.runAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`}
              error={error}
              busy={busy}
            />
          </div>
        ) : !order && scheduleMode ? (
          <form className="card stack schedule-form" onSubmit={reviewSchedule}>
            <h2>Schedule payment to {payee.name}</h2><p className="mono">{payee.upiId}</p>
            <PayeeBadges payee={payee} />
            <label>Amount (₹)<input type="number" min="1" max="100000" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required readOnly={amountLocked} /></label>
            <label>Date and time<input name="runAt" type="datetime-local" min={minScheduleDate()} required /></label>
            <label>Note<input name="note" maxLength="80" placeholder="Optional" /></label>
            <label>Pay from<select name="accountId" defaultValue={accounts[0].id}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}</select></label>
            <p className="muted">Your demo account will be debited only if it has enough balance at that time. Cancel from Profile before it runs.</p>
            <button disabled={busy}>Continue to UPI PIN</button>
            <button type="button" className="ghost" onClick={() => setScheduleMode(false)}>Back to pay now</button>
          </form>
        ) : !order ? (
          <form className="amount-form" onSubmit={review}>
            <i className="payee-icon">{initialsOf(shownPayee.name)}</i>
            <h2>Paying {shownPayee.name}</h2>
            <p className="mono">{shownPayee.upiId}</p>
            {shownPayee.pendingVerify ? (
              <div className="payee-badges center">
                <span className="badge-pill">Verifying payee…</span>
              </div>
            ) : (
              <PayeeBadges payee={shownPayee} />
            )}
            {payee?.spoofedFields?.length > 0 && (
              <p className="spoof-alert" role="alert">
                QR text claimed a different {payee.spoofedFields.join(' & ')} ({[payee.claimedName, payee.claimedMcc && `MCC ${payee.claimedMcc}`].filter(Boolean).join(', ')}). Showing verified bank details above.
              </p>
            )}
            {payee?.blockedByMe && (
              <p className="error spoof-alert danger" role="alert">
                You have blocked this payee. Unblock them in Profile → Blocked payees to pay.
              </p>
            )}
            {payee && !payee.blockedByMe && payee.isFirstTimePayee && (
              <p className="first-time-alert" role="status">
                First payment to this payee. Verify their name and UPI ID before sending.
              </p>
            )}
            <label className="amount-line">₹
              <input type="text" readOnly inputMode="none" placeholder="0" value={amount}
                style={{ width: `${Math.max(1, amount.length) + 0.5}ch` }} required />
            </label>
            {!amountLocked && (
              <div className="row mid">
                {[100, 200, 500].map((n) => <button type="button" key={n} className="chip" onClick={() => setAmount(String(Math.min(100000, Number(amount || 0) + n)))}>+₹{n}</button>)}
              </div>
            )}
            <input className="note" name="note" maxLength={60} placeholder="Add a note (optional)" />
            <div className="pay-bottom">
              <div className="pay-meta-row">
                <label className="account-pick">
                  <i className="bubble"><Icon name="bank" /></i>
                  <select name="accountId" defaultValue={accounts[0].id}>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{(a.bankName || a.bankCode).replace(/\s*Demo\s*Bank$/i, '')} •••• {a.last4}</option>)}
                  </select>
                </label>
                <button type="button" className="ghost pay-sched-btn" disabled={!payee} onClick={() => setScheduleMode(true)}>Schedule</button>
              </div>
              <button className="pay-button" disabled={!payee || payee.blockedByMe || !(Number(amount) >= 1)}>
                {!payee ? 'Verifying…' : `Pay${Number(amount) > 0 ? ` ₹${Number(amount).toLocaleString('en-IN')}` : ''}`}
              </button>
              {!amountLocked && (
                <NumericKeypad
                  compact
                  bare
                  decimal
                  value={amount}
                  onChange={setAmount}
                  maxValue={100000}
                  maxDecimals={2}
                  showLock
                  footer="Protected by your 6-digit UPI PIN"
                  ariaLabel="Payment amount keypad"
                />
              )}
            </div>
          </form>
        ) : (
          <div className="pinpad-screen">
            <PinPad
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={confirm}
              meta={(() => {
                const acct = accounts.find((a) => a.id === order.accountId);
                return acct ? `${acct.bankName} •••• ${acct.last4}` : 'UPI payment';
              })()}
              amount={rupees(order.amountPaise)}
              title="Enter UPI PIN"
              subtitle={`Paying ${payee.name} (${payee.upiId})`}
              error={error}
              busy={busy}
            />
          </div>
        )}
        {error && !order && !scheduleOrder && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
