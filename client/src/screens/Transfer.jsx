import { ResultMark, CountUp } from '../components/Result.jsx';
import { useState } from 'react';
import { api, rupees, useRun, formData, newRequestId } from '../lib/ui.jsx';
import Icon from '../components/Icon.jsx';
import PinPad from '../components/PinPad.jsx';
import NumericKeypad from '../components/NumericKeypad.jsx';
import PaymentSuccess from '../components/PaymentSuccess.jsx';
import Receipt from '../components/Receipt.jsx';

// type is "self" (between own accounts) or "bank" (account number + IFSC)
export default function Transfer({ token, type, accounts, logout, close }) {
  const [order, setOrder] = useState(null);
  const [pin, setPin] = useState('');
  const [done, setDone] = useState(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(accounts[0].id);
  const [amount, setAmount] = useState('');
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
      setPin('');
      setOrder({ name, body: { ...fields, accountId: from, amountPaise: Math.round(Number(amount) * 100), requestId: newRequestId() } });
    });
  };
  const confirm = (enteredPin) => {
    run(async () => {
      setBusy(true);
      try {
        const res = await api(self ? '/upi/self' : '/upi/bank-pay', { token, body: { ...order.body, pin: enteredPin } });
        setDone(res);
        setShowReceipt(res.status !== 'success');
      }
      catch (e) { setPin(''); throw e; }
      finally { setBusy(false); }
    });
  };

  const fromAcct = accounts.find((a) => a.id === from);
  const back = () => (order && !done ? (setOrder(null), setPin('')) : close());

  if (done) {
    if (done.status === 'success' && !showReceipt) {
      return (
        <PaymentSuccess
          amountPaise={done.amountPaise}
          payeeName={done.payeeName || order?.name || 'Recipient'}
          label={self ? 'Transferred to' : 'Paid to'}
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
          name: done.payeeName || order?.name || 'Recipient',
          upiId: '',
          sent: true,
          self,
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
        <b>{self ? 'Transfer to self' : 'Pay to bank account'}</b>
        <i className="bubble ok"><Icon name="check" /></i>
      </div>
      <div className="body">
        {done ? (
          <div className="card center">
            <ResultMark ok={done.status === 'success'} />
            <h2>Transfer {done.status === 'success' ? 'successful' : 'failed'}</h2>
            <CountUp paise={done.amountPaise} />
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
                <input name="accountNumber" type="tel" inputMode="numeric" maxLength={12} pattern="[0-9]{12}" placeholder="12-digit account number" required />
                <input name="ifsc" pattern="[A-Za-z]{4}\d{7}" placeholder="IFSC, like SAHY0000001" required />
              </>
            )}
            <div className="nk-amount-display">
              <span>₹</span>
              <input name="amount" type="text" readOnly inputMode="none" placeholder="0" value={amount} onChange={() => {}} required />
            </div>
            <NumericKeypad
              compact
              bare
              decimal
              value={amount}
              onChange={setAmount}
              maxValue={100000}
              maxDecimals={2}
              ariaLabel="Transfer amount keypad"
            />
            <button disabled={!(Number(amount) >= 1)}>Continue</button>
          </form>
        ) : (
          <div className="pinpad-screen">
            <PinPad
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={confirm}
              meta={fromAcct ? label(fromAcct) : 'Bank transfer'}
              amount={rupees(order.body.amountPaise)}
              title="Enter UPI PIN"
              subtitle={`To ${order.name}`}
              error={error}
              busy={busy}
            />
          </div>
        )}
        {error && !order && <p className="error">{error}</p>}
        {!done && !order && <button className="ghost" disabled={busy} onClick={close}>Cancel</button>}
      </div>
    </div>
  );
}
