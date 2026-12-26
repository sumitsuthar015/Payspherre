import { ResultMark, CountUp } from '../components/Result.jsx';
import { useEffect, useState } from 'react';
import { api, rupees, useRun, formData, newRequestId } from '../lib/ui.jsx';
import { cachedFetch } from '../lib/cache.js';
import Icon from '../components/Icon.jsx';
import PinPad from '../components/PinPad.jsx';
import NumericKeypad from '../components/NumericKeypad.jsx';
import PaymentSuccess from '../components/PaymentSuccess.jsx';
import Receipt from '../components/Receipt.jsx';

// "preset" comes from the bills screen and skips the steps already chosen there
export default function Bill({ token, type, preset, accounts, logout, close }) {
  const [biller, setBiller] = useState(null);
  const [details, setDetails] = useState(null); // provider and reference number
  const [bill, setBill] = useState(null); // fetched electricity bill
  const [order, setOrder] = useState(null);
  const [pin, setPin] = useState('');
  const [done, setDone] = useState(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [account, setAccount] = useState(accounts[0].id);
  const [billAmount, setBillAmount] = useState('');
  const [error, run] = useRun(logout);
  useEffect(() => {
    run(async () => {
      const found = (await cachedFetch('upi-billers', 3_600_000, () => api('/upi/billers', { token })))[type];
      setBiller(found);
      if (!preset) return;
      const { amountPaise, ...chosen } = preset;
      if (found.mode === 'bill') setBill(await api('/upi/bill-fetch', { token, body: { type, ...chosen } }));
      setDetails(chosen);
      if (amountPaise && found.mode === 'plan') setOrder({ ...chosen, type, amountPaise, accountId: account, requestId: newRequestId() });
    });
  }, [type]);

  const next = (e) => {
    const fields = formData(e);
    const chosen = { provider: fields.provider, reference: fields.reference.toUpperCase() };
    run(async () => {
      if (biller.mode === 'bill') setBill(await api('/upi/bill-fetch', { token, body: { type, ...chosen } }));
      setDetails(chosen);
    });
  };
  const choose = (amountPaise) => {
    setPin('');
    setOrder({ ...details, type, amountPaise, accountId: account, requestId: newRequestId() });
  };
  const confirm = (enteredPin) => {
    run(async () => {
      setBusy(true);
      try {
        const res = await api('/upi/bill', { token, body: { ...order, pin: enteredPin } });
        setDone(res);
        setShowReceipt(res.status !== 'success');
      }
      catch (e) { setPin(''); throw e; }
      finally { setBusy(false); }
    });
  };
  const back = () => (preset ? close() : order ? (setOrder(null), setPin('')) : details ? (setDetails(null), setBill(null)) : close());

  const acct = order ? accounts.find((a) => a.id === order.accountId) : null;

  if (done) {
    if (done.status === 'success' && !showReceipt) {
      return (
        <PaymentSuccess
          amountPaise={done.amountPaise}
          payeeName={done.payeeName || order?.provider || 'Biller'}
          at={done.createdAt || new Date().toISOString()}
          autoAdvanceMs={2800}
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
          name: done.payeeName || order?.provider || 'Biller',
          upiId: '',
          sent: true,
          self: false,
          note: order?.reference || '',
        }}
        token={token}
        accounts={accounts}
        isMerchant={false}
        logout={logout}
        close={close}
      />
    );
  }

  return (
    <div className="pay-screen">
      <div className="pay-top">
        <button className="round" aria-label="Back" disabled={busy} onClick={done ? close : back}><Icon name="back" /></button>
        <b>{biller?.title ?? 'Bill payment'}</b>
        <i className="bubble ok"><Icon name="check" /></i>
      </div>
      <div className="body">
        {done ? (
          <div className="card center">
            <ResultMark ok={done.status === 'success'} />
            <h2>Payment {done.status === 'success' ? 'successful' : 'failed'}</h2>
            <CountUp paise={done.amountPaise} />
            <p>{done.payeeName}</p>
            <p className="muted">{order.reference} · Ref {done.id}</p>
            {done.reason && <p className="error">{done.reason}</p>}
            <button onClick={close}>Done</button>
          </div>
        ) : !biller ? <p>Loading…</p> : !details ? (
          <form className="card" onSubmit={next}>
            <label>Provider<select name="provider">{biller.providers.map((p) => <option key={p}>{p}</option>)}</select></label>
            <input
              name="reference"
              type={/^\\d\{\d+(,\d+)?\}$/.test(biller.pattern) ? 'tel' : 'text'}
              inputMode={/^\\d\{\d+(,\d+)?\}$/.test(biller.pattern) ? 'numeric' : 'text'}
              placeholder={biller.label}
              aria-label={biller.label}
              pattern={biller.pattern}
              onChange={(e) => { e.target.value = e.target.value.toUpperCase(); }}
              required
            />
            <button>{biller.mode === 'bill' ? 'Fetch bill' : 'Continue'}</button>
            <p className="muted">Demo providers. No real bill or recharge happens.</p>
          </form>
        ) : !order ? (
          <>
            <div className="card"><b>{details.provider}</b><p className="muted">{details.reference}</p></div>
            <label>Pay from<select value={account} onChange={(e) => setAccount(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} •••• {a.last4}</option>)}</select></label>
            {biller.mode === 'plan' && (
              <div className="list">
                {biller.plans.map((p) => (
                  <button key={p.id} onClick={() => choose(p.amountPaise)}>
                    <span><b>{rupees(p.amountPaise).replace('.00', '')}</b><small>{p.text}</small></span><Icon name="next" />
                  </button>
                ))}
              </div>
            )}
            {biller.mode === 'bill' && bill && (
              <div className="card center">
                <p className="muted">{bill.name} · {bill.month}</p>
                <p className="balance">{rupees(bill.amountPaise)}</p>
                <p className="muted">{bill.units} units used</p>
                {bill.paid ? <p className="in">✓ Already paid this month</p> : <button onClick={() => choose(bill.amountPaise)}>Pay bill</button>}
              </div>
            )}
            {biller.mode === 'amount' && (
              <div className="card stack">
                <div className="nk-amount-display">
                  <span>₹</span>
                  <input readOnly inputMode="none" placeholder="100 – 10,000" value={billAmount} aria-label="Bill amount in rupees" />
                </div>
                <NumericKeypad
                  compact
                  bare
                  value={billAmount}
                  onChange={setBillAmount}
                  maxLength={5}
                  maxValue={10000}
                  canSubmit={Number(billAmount) >= 100 && Number(billAmount) <= 10000}
                  onSubmit={(val) => choose(Math.round(Number(val) * 100))}
                  footer="Enter ₹100 to ₹10,000"
                  ariaLabel="Bill amount keypad"
                />
                <button type="button" disabled={!(Number(billAmount) >= 100 && Number(billAmount) <= 10000)} onClick={() => choose(Math.round(Number(billAmount) * 100))}>
                  Continue
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="pinpad-screen">
            <PinPad
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={confirm}
              meta={acct ? `${acct.bankName} •••• ${acct.last4}` : 'Bill payment'}
              amount={rupees(order.amountPaise)}
              title="Enter UPI PIN"
              subtitle={`${order.provider} · ${order.reference}`}
              error={error}
              busy={busy}
            />
          </div>
        )}
        {error && !order && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
