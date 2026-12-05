import { useState } from 'react';
import { rupees } from './ui.jsx';
import Icon from './Icon.jsx';

export function Rows({ rows }) {
  if (rows.length === 0) return <p className="muted">No transactions yet</p>;
  return (
    <ul className="card">
      {rows.map((r) => {
        const failed = r.status === 'failed';
        const kind = failed ? 'bad' : r.sent ? '' : 'ok';
        return (
          <li key={r.id}>
            <i className={`bubble ${kind}`}><Icon name={failed ? 'alert' : r.sent ? 'up' : 'down'} /></i>
            <span><b>{r.name}</b><small>{new Date(r.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · {failed ? 'Payment failed' : r.self ? 'Self transfer' : r.sent ? 'Sent' : 'Received'}{r.note && ` · ${r.note}`}</small></span>
            <b className={kind === 'ok' ? 'in' : ''}>{failed ? '' : r.sent ? '-' : '+'}{rupees(r.amountPaise)}</b>
          </li>
        );
      })}
    </ul>
  );
}

const FILTERS = {
  All: () => true,
  Sent: (r) => r.sent && r.status === 'success',
  Received: (r) => !r.sent,
  Failed: (r) => r.status === 'failed',
};

function dayGroup(at) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const day = new Date(at).toDateString();
  if (day === new Date().toDateString()) return 'Today';
  return day === yesterday.toDateString() ? 'Yesterday' : 'Earlier';
}

export default function History({ rows }) {
  const [filter, setFilter] = useState('All');
  const [query, setQuery] = useState('');
  const now = new Date();
  const month = rows.filter((r) => {
    const d = new Date(r.at);
    return r.status === 'success' && !r.self && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  });
  const total = (sent) => month.filter((r) => r.sent === sent).reduce((sum, r) => sum + r.amountPaise, 0);
  const shown = rows.filter(FILTERS[filter]).filter((r) =>
    `${r.name} ${r.upiId} ${r.amountPaise / 100}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <>
      <div className="row"><h2 className="title">Transaction history</h2><span className="chip">{now.toLocaleString('en-IN', { month: 'short', year: 'numeric' })}</span></div>
      <div className="stats">
        <div className="card"><small>Spent this month</small><b>{rupees(total(true))}</b></div>
        <div className="card"><small>Received</small><b className="in">+{rupees(total(false))}</b></div>
      </div>
      <input placeholder="Search name, UPI ID or amount" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="row start">{Object.keys(FILTERS).map((f) => <button key={f} className={f === filter ? 'chip on' : 'chip'} onClick={() => setFilter(f)}>{f}</button>)}</div>
      {shown.length === 0 && <p className="muted">No transactions found</p>}
      {['Today', 'Yesterday', 'Earlier'].map((group) => {
        const list = shown.filter((r) => dayGroup(r.at) === group);
        return list.length > 0 && <section key={group}><h3>{group}</h3><Rows rows={list} /></section>;
      })}
    </>
  );
}
