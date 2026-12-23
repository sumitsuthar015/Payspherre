import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun } from '../lib/ui.jsx';
import Sheet from '../components/Sheet.jsx';

export default function ScheduledPayments({ token, logout, close }) {
  const [items, setItems] = useState([]);
  const [error, run] = useRun(logout);
  const [message, setMessage] = useState('');
  const load = useCallback(async () => setItems(await api('/upi/scheduled-payments', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const cancel = (item) => run(async () => {
    const prev = items;
    // Optimistic UI: show cancelled immediately and roll back if the server rejects
    setItems((curr) => curr.map((r) => (r.id === item.id ? { ...r, status: 'cancelled' } : r)));
    setMessage('Scheduled payment cancelled');
    try {
      await api(`/upi/scheduled-payments/${item.id}/cancel`, { token, body: {} });
      await load();
    } catch (err) {
      setItems(prev);
      setMessage('');
      throw err;
    }
  });

  return <Sheet title="Scheduled payments" close={close}>
    {items.length === 0 ? <p className="muted">No scheduled payments yet. Choose “Schedule payment” before confirming a payment.</p> : <div className="list scheduled-list">
      {items.map((item) => <div className="scheduled-row" key={item.id}>
        <span><b>{item.payeeName}</b><small>{item.note || 'UPI payment'} · {new Date(item.runAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</small></span>
        <b>{rupees(item.amountPaise)}</b>
        <em className={`request-status ${item.status}`}>{item.status}</em>
        {item.reason && <small className="error">{item.reason}</small>}
        {item.status === 'pending' && <button className="chip" onClick={() => cancel(item)}>Cancel payment</button>}
      </div>)}
    </div>}
    {error && <p className="error">{error}</p>}{message && <p className="notice">{message}</p>}
  </Sheet>;
}
