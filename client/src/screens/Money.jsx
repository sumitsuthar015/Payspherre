import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';
import Icon from '../components/Icon.jsx';
import { initialsOf } from './Home.jsx';

const paiseFromRupees = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

export default function Money({ token, people, accounts, logout, close, onChanged, initialView = 'request' }) {
  const [view, setView] = useState(initialView);
  const [requests, setRequests] = useState([]);
  const [selected, setSelected] = useState([]);
  const [error, run] = useRun(logout);
  const [message, setMessage] = useState('');
  const [answering, setAnswering] = useState(null);

  const load = useCallback(async () => setRequests(await api('/upi/requests', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const submitRequest = (e) => {
    const values = formData(e);
    run(async () => {
      await api('/upi/requests', { token, body: { to: values.to, amountPaise: paiseFromRupees(values.amount), note: values.note } });
      e.target.reset();
      setMessage('Request sent');
      await load(); onChanged();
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
      setSelected([]); e.target.reset(); setMessage('Split requests sent');
      await load(); onChanged();
    });
  };

  const respond = (item, action, e) => {
    const values = e ? formData(e) : {};
    run(async () => {
      await api(`/upi/requests/${item.id}/respond`, { token, body: { action, accountId: values.accountId, pin: values.pin } });
      setAnswering(null); setMessage(action === 'accept' ? 'Request paid' : 'Request declined');
      await load(); onChanged();
    });
  };

  return <>
    <div className="pay-top">
      <button className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
      <b>Request &amp; split</b><span />
    </div>
    <div className="body money-screen">
      <div className="row start">
        {[['request', 'Request money'], ['split', 'Split bill'], ['activity', 'Activity']].map(([key, label]) =>
          <button key={key} className={`chip ${view === key ? 'on' : ''}`} onClick={() => { setView(key); setMessage(''); }}>{label}</button>)}
      </div>
      {view === 'request' && <form className="card stack" onSubmit={submitRequest}>
        <h2>Ask someone to pay you</h2>
        <label>UPI ID<input name="to" placeholder="name@paysphere" list="money-people" required /></label>
        <datalist id="money-people">{people.map((p) => <option key={p.upiId} value={p.upiId}>{p.name}</option>)}</datalist>
        <div className="money-people">{people.map((p) => <button type="button" key={p.upiId} className="person-button" onClick={(e) => { e.currentTarget.closest('form').elements.to.value = p.upiId; }}><span className="avatar">{initialsOf(p.name)}</span>{p.name.split(' ')[0]}</button>)}</div>
        <label>Amount (₹)<input name="amount" type="number" inputMode="decimal" min="1" step="0.01" placeholder="0.00" required /></label>
        <label>Note (optional)<input name="note" maxLength="80" placeholder="What is this for?" /></label>
        <button>Send request</button>
      </form>}
      {view === 'split' && <form className="card stack" onSubmit={submitSplit}>
        <h2>Split an expense</h2>
        <p className="muted">The total includes your share. We’ll divide it equally among you and your selected friends.</p>
        <label>Total bill (₹)<input name="total" type="number" inputMode="decimal" min="2" step="0.01" placeholder="0.00" required /></label>
        <label>What was it for?<input name="note" maxLength="80" placeholder="Dinner, tickets…" /></label>
        <h3>Choose friends</h3>
        {people.length === 0 ? <p className="muted">Pay or message someone first to add them here.</p> : <div className="list">
          {people.map((p) => <label className="money-check" key={p.upiId}><input type="checkbox" checked={selected.includes(p.upiId)} onChange={(e) => setSelected((old) => e.target.checked ? [...old, p.upiId] : old.filter((id) => id !== p.upiId))} /><i className="bubble">{initialsOf(p.name)}</i><span><b>{p.name}</b><small>{p.upiId}</small></span></label>)}
        </div>}
        <button disabled={!people.length}>Send split requests</button>
      </form>}
      {view === 'activity' && <>
        <h2>Money requests</h2>
        {requests.length === 0 ? <p className="muted">No requests yet</p> : <div className="list">
          {requests.map((r) => <div className="request-row" key={r.id}>
            <i className={`bubble ${r.outgoing ? '' : 'yellow'}`}><Icon name={r.outgoing ? 'up' : 'down'} /></i>
            <span><b>{r.outgoing ? `You asked ${r.name}` : `${r.name} asked you`}</b><small>{r.note || (r.splitGroup ? 'Split bill' : 'Money request')} · {new Date(r.at).toLocaleDateString('en-IN')}</small></span>
            <b>{rupees(r.amountPaise)}</b>
            <small className={`request-status ${r.status}`}>{r.status}</small>
            {!r.outgoing && r.status === 'pending' && <div className="request-actions">
              {answering === r.id ? <form className="stack" onSubmit={(e) => respond(r, 'accept', e)}>
                <select name="accountId" required defaultValue={accounts[0]?.id}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}</select>
                <input name="pin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="6-digit UPI PIN" required />
                <button>Pay request</button><button type="button" className="ghost" onClick={() => setAnswering(null)}>Cancel</button>
              </form> : <><button className="chip on" onClick={() => setAnswering(r.id)}>Pay</button><button className="chip" onClick={() => respond(r, 'decline')}>Decline</button></>}
            </div>}
          </div>)}
        </div>}
      </>}
      {(message || error) && <p className={error ? 'error' : 'notice'}>{error || message}</p>}
    </div>
  </>;
}
