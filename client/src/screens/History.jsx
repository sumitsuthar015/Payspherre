import { useMemo, useState } from 'react';
import { rupees } from '../lib/ui.jsx';
import { useDebouncedValue } from '../lib/useDebounce.js';
import Receipt from '../components/Receipt.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { Rows } from '../components/TransactionRows.jsx';

export { Rows };

const FILTERS = {
  All: () => true,
  Sent: (r) => r.sent && r.status === 'success',
  Received: (r) => !r.sent && r.status === 'success',
  Pending: (r) => r.status === 'pending',
  Reversed: (r) => r.status === 'reversed',
  Flagged: (r) => Boolean(r.escalated || r.riskFlags?.length),
  Failed: (r) => r.status === 'failed',
};

function dayGroup(at) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const day = new Date(at).toDateString();
  if (day === new Date().toDateString()) return 'Today';
  return day === yesterday.toDateString() ? 'Yesterday' : 'Earlier';
}

const categoryOf = (row) => {
  const text = `${row.note || ''} ${row.name || ''}`.toLowerCase();
  if (/bill|recharge|electric|mobile|water|broadband|fastag/.test(text)) return 'Bills & recharges';
  if (/rent|home|house/.test(text)) return 'Home';
  if (/dinner|food|chai|coffee|cafe|restaurant|snack|grocery|grocer/.test(text)) return 'Food & groceries';
  if (/cab|taxi|metro|travel|fuel|bus|train/.test(text)) return 'Travel';
  if (/shop|purchase|store/.test(text)) return 'Shopping';
  return 'Other';
};

export default function History({ rows, token, accounts = [], isMerchant = false, logout, onPayAgain, onSplit, onChanged }) {
  const [filter, setFilter] = useState('All');
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, 200);
  const [selected, setSelected] = useState(null);

  const { monthLabel, spentTotal, receivedTotal, categories, topCategory } = useMemo(() => {
    const now = new Date();
    const month = rows.filter((r) => {
      const d = new Date(r.at);
      return r.status === 'success' && !r.self && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    });
    const spent = month.filter((r) => r.sent);
    const cats = Object.entries(spent.reduce((totals, row) => {
      const category = categoryOf(row);
      totals[category] = (totals[category] || 0) + row.amountPaise;
      return totals;
    }, {})).sort((a, b) => b[1] - a[1]);
    return {
      monthLabel: now.toLocaleString('en-IN', { month: 'short', year: 'numeric' }),
      spentTotal: spent.reduce((s, r) => s + r.amountPaise, 0),
      receivedTotal: month.filter((r) => !r.sent).reduce((s, r) => s + r.amountPaise, 0),
      categories: cats,
      topCategory: Math.max(0, ...cats.map(([, amount]) => amount)),
    };
  }, [rows]);

  const { shownCount, groups } = useMemo(() => {
    const q = debouncedQuery.toLowerCase();
    const shown = rows.filter(FILTERS[filter]).filter((r) =>
      `${r.name} ${r.upiId} ${r.txnId || ''} ${r.rrn || ''} ${r.amountPaise / 100}`.toLowerCase().includes(q));
    return {
      shownCount: shown.length,
      groups: ['Today', 'Yesterday', 'Earlier']
        .map((group) => [group, shown.filter((r) => dayGroup(r.at) === group)])
        .filter(([, list]) => list.length > 0),
    };
  }, [rows, filter, debouncedQuery]);

  return (
    <>
      <div className="row"><h2 className="title">Transaction history</h2><span className="chip">{monthLabel}</span></div>
      <div className="stats">
        <div className="card"><small>Spent this month</small><b>{rupees(spentTotal)}</b></div>
        <div className="card"><small>Received</small><b className="in">+{rupees(receivedTotal)}</b></div>
      </div>
      <section className="spending-summary card">
        <div className="row"><span><b>Spending by category</b><small>This month</small></span><b>{rupees(spentTotal)}</b></div>
        {categories.length === 0 ? <p className="muted">Your spending breakdown will appear here</p> : categories.map(([category, amount]) => (
          <div className="spending-category" key={category}>
            <div><span>{category}</span><b>{rupees(amount)}</b></div>
            <span className="spending-track"><i style={{ width: `${Math.max(4, amount / topCategory * 100)}%` }} /></span>
          </div>
        ))}
      </section>
      <input placeholder="Search name, UPI ID, txn ID or amount" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="row start">{Object.keys(FILTERS).map((f) => <button key={f} className={f === filter ? 'chip on' : 'chip'} onClick={() => setFilter(f)}>{f}</button>)}</div>
      {shownCount === 0 && (
        <EmptyState
          icon="search"
          title="No transactions found"
          description={query || filter !== 'All' ? 'Try clearing your search or switching filters.' : 'Payments you send and receive will appear here.'}
          actionLabel={(query || filter !== 'All') ? 'Reset filters' : undefined}
          onAction={() => { setQuery(''); setFilter('All'); }}
        />
      )}
      {groups.map(([group, list]) => (
        <section key={group}><h3>{group}</h3><Rows rows={list} onSelect={setSelected} /></section>
      ))}
      {selected && (
        <Receipt
          transaction={selected}
          token={token}
          accounts={accounts}
          isMerchant={isMerchant}
          logout={logout}
          onPayAgain={onPayAgain ? (upi, nm) => { setSelected(null); onPayAgain(upi, nm); } : undefined}
          onSplit={onSplit ? () => { setSelected(null); onSplit(); } : undefined}
          onUpdated={onChanged}
          close={() => setSelected(null)}
        />
      )}
    </>
  );
}
