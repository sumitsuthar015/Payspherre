import { useState } from 'react';
import { rupees } from '../lib/ui.jsx';
import { statementCsv } from '../lib/csv.js';

// Full-screen statement used by customers and bank staff. "ledger" comes newest first
export default function StatementView({ title, subtitle, ledger, close }) {
  const [type, setType] = useState('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const rows = ledger
    .map((r) => ({ id: r._id, at: r.createdAt, note: r.note, type: r.type, amountPaise: r.amountPaise, balancePaise: r.balanceAfterPaise }))
    .filter((r) => {
      const day = new Date(r.at).toLocaleDateString('en-CA'); // YYYY-MM-DD
      return (type === 'all' || r.type === type) && (!from || day >= from) && (!to || day <= to);
    });
  const total = (t) => rows.filter((r) => r.type === t).reduce((sum, r) => sum + r.amountPaise, 0);
  const download = () => {
    const url = URL.createObjectURL(new Blob(['﻿' + statementCsv(rows)], { type: 'text/csv' }));
    Object.assign(document.createElement('a'), { href: url, download: 'statement.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="statement-page">
      <div className="statement-inner">
        <div className="bar"><div><h2>{title}</h2><p className="muted">{subtitle}</p></div><button className="ghost no-print" onClick={close}>Close</button></div>
        <div className="filters no-print">
          <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type">
            <option value="all">All</option><option value="credit">Money in</option><option value="debit">Money out</option>
          </select>
          <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div className="stat-row">
          <div className="stat"><small>Money in</small><b className="in">{rupees(total('credit'))}</b></div>
          <div className="stat"><small>Money out</small><b>{rupees(total('debit'))}</b></div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Details</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{new Date(r.at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}</td>
                  <td>{r.note}</td>
                  <td>{r.type === 'debit' && rupees(r.amountPaise)}</td>
                  <td className="in">{r.type === 'credit' && rupees(r.amountPaise)}</td>
                  <td>{rupees(r.balancePaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 0 && <p className="muted">No transactions found</p>}
        <p className="muted">Demo statement. Not a real bank document. Shows the latest 200 entries at most.</p>
        <div className="bar no-print">
          <button onClick={download} disabled={rows.length === 0}>Download CSV</button>
          <button className="ghost" onClick={() => window.print()}>Print / Save PDF</button>
        </div>
      </div>
    </div>
  );
}
