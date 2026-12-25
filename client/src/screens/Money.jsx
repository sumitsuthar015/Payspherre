import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';
import Icon from '../components/Icon.jsx';
import PinPad from '../components/PinPad.jsx';
import { initialsOf } from './Home.jsx';

const paiseFromRupees = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

export default function Money({ token, people, accounts, isMerchant = false, targetPerson = null, logout, close, onChanged, initialView = 'request' }) {
  const [view, setView] = useState(initialView);
  const [requests, setRequests] = useState([]);
  const [selected, setSelected] = useState(() => (targetPerson?.upiId ? [targetPerson.upiId] : []));
  const [error, run] = useRun(logout);
  const [message, setMessage] = useState('');
  const [answering, setAnswering] = useState(null);
  const [pinOrder, setPinOrder] = useState(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => setRequests(await api('/upi/requests', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const submitRequest = (e) => {
    const values = formData(e);
    const to = targetPerson?.upiId || values.to;
    run(async () => {
      await api('/upi/requests', { token, body: { to, amountPaise: paiseFromRupees(values.amount), note: values.note } });
      e.target.reset();
      await load(); onChanged();
      if (targetPerson) { close(); return; }
      setMessage(`Request sent to ${to}`);
    });
  };

  const submitSplit = (e) => {
    const values = formData(e);
    const total = paiseFromRupees(values.total);
    if (!selected.length) return setMessage('Choose at least one friend');
    const participants = selected.length + 1; // includes the current user
    if (total < participants * 100) return setMessage('Total should give everyone at least ₹1');
    const each = Math.floor(total / participants);
    let remainder = total - each * participants;
    const shares = selected.map((upiId) => {
      const amountPaise = each + (remainder-- > 0 ? 1 : 0);
      return { upiId, amountPaise };
    });
    run(async () => {
      await api('/upi/requests/split', { token, body: { shares, note: values.note || 'Split bill' } });
      setSelected([]); e.target.reset();
      await load(); onChanged();
      if (targetPerson) { close(); return; }
      setMessage('Split requests sent');
    });
  };

  const startPay = (item, e) => {
    const values = formData(e);
    setPin('');
    setPinOrder({ item, accountId: values.accountId });
  };

  const respond = (item, action, extra = {}) => {
    run(async () => {
      setBusy(true);
      try {
        await api(`/upi/requests/${item.id}/respond`, { token, body: { action, ...extra } });
        setAnswering(null); setPinOrder(null); setPin('');
        setMessage(action === 'accept' ? 'Request paid' : 'Request declined');
        await load(); onChanged();
      } catch (e) {
        if (action === 'accept') setPin('');
        throw e;
      } finally {
        setBusy(false);
      }
    });
  };

  if (pinOrder) {
    const acct = accounts.find((a) => a.id === pinOrder.accountId);
    return (
      <div className="pay-screen">
        <div className="pay-top">
          <button className="round" aria-label="Back" disabled={busy} onClick={() => { setPinOrder(null); setPin(''); }}><Icon name="back" /></button>
          <b>Pay request</b>
          <i className="bubble ok"><Icon name="check" /></i>
        </div>
        <div className="body">
          <div className="pinpad-screen">
            <PinPad
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={(enteredPin) => respond(pinOrder.item, 'accept', { accountId: pinOrder.accountId, pin: enteredPin })}
              meta="You will PAY · Money request"
              amount={rupees(pinOrder.item.amountPaise)}
              title="Enter UPI PIN to PAY"
              subtitle={`Paying ${pinOrder.item.name}${pinOrder.item.note ? ` · ${pinOrder.item.note}` : ''}`}
              error={error}
              busy={busy}
            />
          </div>
        </div>
      </div>
    );
  }

  const peopleList = targetPerson && !people.some((p) => p.upiId === targetPerson.upiId)
    ? [targetPerson, ...people]
    : people;
  const targetFirstName = targetPerson?.name?.split(/\s+/)[0] || '';
  const heading = targetPerson
    ? (view === 'split' ? `Split with ${targetFirstName}` : `Request from ${targetFirstName}`)
    : 'Request & split';

  return <>
    <div className="pay-top">
      <button className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
      <b>{heading}</b><span />
    </div>
    <div className="body money-screen">
      <div className="row start">
        {[['request', 'Request money'], ['split', 'Split bill'], ['activity', 'Activity']].map(([key, label]) =>
          <button key={key} className={`chip ${view === key ? 'on' : ''}`} onClick={() => { setView(key); setMessage(''); }}>{label}</button>)}
      </div>
      {view === 'request' && <form className="card stack" onSubmit={submitRequest}>
        <h2>{targetPerson ? `Request from ${targetPerson.name}` : 'Request money'}</h2>
        <p className="muted">
          {targetPerson
            ? `They will see a clear "You will PAY" warning and must enter their UPI PIN to pay you.`
            : 'Request money from a friend or contact. They will see a clear "You will PAY" warning and must approve with their UPI PIN.'}
        </p>
        {targetPerson ? (
          <div className="locked-peer" role="status">
            <span className="chat-avatar" aria-hidden="true">{initialsOf(targetPerson.name)}</span>
            <div className="chat-peer-info">
              <b>{targetPerson.name}</b>
              <small className="mono">{targetPerson.upiId}</small>
            </div>
            <span className="badge-pill verified">Selected</span>
          </div>
        ) : (
          <>
            <label>UPI ID<input name="to" placeholder="name@paysphere" list="money-people" required /></label>
            <datalist id="money-people">{people.map((p) => <option key={p.upiId} value={p.upiId}>{p.name}</option>)}</datalist>
            <div className="money-people">{people.map((p) => <button type="button" key={p.upiId} className="person-button" onClick={(e) => { e.currentTarget.closest('form').elements.to.value = p.upiId; }}><span className="avatar">{initialsOf(p.name)}</span>{p.name.split(' ')[0]}</button>)}</div>
          </>
        )}
        <label>Amount (₹)<input name="amount" type="number" inputMode="decimal" min="1" step="0.01" placeholder="0.00" required /></label>
        <label>Note (optional)<input name="note" maxLength="80" placeholder="What is this for?" /></label>
        <button>{targetPerson ? `Request from ${targetFirstName}` : 'Send request'}</button>
      </form>}
      {view === 'split' && <form className="card stack" onSubmit={submitSplit}>
        <h2>{targetPerson ? `Split bill with ${targetPerson.name}` : 'Split an expense'}</h2>
        <p className="muted">The total includes your share. We’ll divide it equally among you and your selected friends.</p>
        <label>Total bill (₹)<input name="total" type="number" inputMode="decimal" min="2" step="0.01" placeholder="0.00" required /></label>
        <label>What was it for?<input name="note" maxLength="80" placeholder="Dinner, tickets…" /></label>
        <h3>{targetPerson ? 'Participants' : 'Choose friends'}</h3>
        {targetPerson ? (
          <div className="locked-peer" role="status">
            <span className="chat-avatar" aria-hidden="true">{initialsOf(targetPerson.name)}</span>
            <div className="chat-peer-info">
              <b>{targetPerson.name}</b>
              <small className="mono">{targetPerson.upiId}</small>
            </div>
            <span className="badge-pill verified">Locked</span>
          </div>
        ) : peopleList.length === 0 ? <p className="muted">Pay or message someone first to add them here.</p> : <div className="list">
          {peopleList.map((p) => <label className="money-check" key={p.upiId}><input type="checkbox" checked={selected.includes(p.upiId)} onChange={(e) => setSelected((old) => e.target.checked ? [...old, p.upiId] : old.filter((id) => id !== p.upiId))} /><i className="bubble">{initialsOf(p.name)}</i><span><b>{p.name}</b><small>{p.upiId}</small></span></label>)}
        </div>}
        <button disabled={!targetPerson && !peopleList.length}>{targetPerson ? `Send split request to ${targetFirstName}` : 'Send split requests'}</button>
      </form>}
      {view === 'activity' && <>
        <h2>Money requests</h2>
        {requests.length === 0 ? <p className="muted">No requests yet</p> : <div className="list">
          {requests.map((r) => <div className="request-row" key={r.id}>
            <i className={`bubble ${r.outgoing ? '' : 'yellow'}`}><Icon name={r.outgoing ? 'up' : 'down'} /></i>
            <span><b>{r.outgoing ? `You asked ${r.name}` : `${r.name} requested`}</b><small>{r.note || (r.splitGroup ? 'Split bill' : 'Money request')} · {new Date(r.at).toLocaleDateString('en-IN')}</small>{!r.outgoing && r.status === 'pending' && <span className="pay-warning-pill">You will PAY{r.verifiedMerchant ? ' · Verified merchant' : ''}{r.mcc ? ` · MCC ${r.mcc}` : ''}</span>}</span>
            <b>{rupees(r.amountPaise)}</b>
            <small className={`request-status ${r.status}`}>{r.status}</small>
            {r.outgoing && r.status === 'pending' && (
              <div className="request-actions">
                <button
                  type="button"
                  className="chip"
                  onClick={() => run(async () => {
                    await api(`/upi/requests/${r.id}/cancel`, { token, body: {} });
                    setMessage('Request cancelled');
                    await load(); onChanged();
                  })}
                >
                  Cancel request
                </button>
              </div>
            )}
            {!r.outgoing && r.status === 'pending' && <div className="request-actions">
              {answering === r.id ? <form className="stack" onSubmit={(e) => startPay(r, e)}>
                <p className="spoof-alert danger">Approving deducts <b>{rupees(r.amountPaise)}</b> from your account — <b>You will PAY</b>.</p>
                <select name="accountId" required defaultValue={accounts[0]?.id}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}</select>
                <button>Continue to PIN (You will PAY)</button><button type="button" className="ghost" onClick={() => setAnswering(null)}>Cancel</button>
              </form> : <><button className="chip on" onClick={() => setAnswering(r.id)}>Pay {rupees(r.amountPaise)}</button><button className="chip" onClick={() => respond(r, 'decline')}>Decline</button></>}
            </div>}
          </div>)}
        </div>}
      </>}
      {(message || error) && <p className={error ? 'error' : 'notice'}>{error || message}</p>}
    </div>
  </>;
}
