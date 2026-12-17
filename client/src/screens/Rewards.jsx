import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun } from '../lib/ui.jsx';
import Icon from '../components/Icon.jsx';

// These match what the server really does: one card per payment of Rs 100 or more
const OFFERS = [
  ['electricity', 'bolt', 'Electricity bill', 'Scratch card on bills of ₹100+'],
  ['broadband', 'wifi', 'Broadband bill', 'Scratch card on bills of ₹100+'],
];

export default function Rewards({ token, account, logout, onBill }) {
  const [cards, setCards] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);
  const load = useCallback(async () => setCards(await api('/upi/rewards', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const claim = (id) => run(async () => {
    setBusy(true);
    try {
      await api(`/upi/rewards/${id}/claim`, { token, body: {} });
      await load();
    } finally { setBusy(false); }
  });
  const total = cards.reduce((sum, c) => sum + (c.rewardPaise ?? 0), 0);
  const ready = cards.filter((c) => c.rewardPaise === null).length;

  return (
    <div className="rewards">
      <div className="earned">
        <small>Total cashback earned</small>
        <div><b>{rupees(total).replace('.00', '')}</b><em>{ready} {ready === 1 ? 'card' : 'cards'} ready</em></div>
        <small>Credited to your primary account {account.bankCode} •• {account.last4}</small>
      </div>

      <div className="heading"><h2>Your rewards</h2><small>Tap to reveal</small></div>
      {cards.length === 0 && <p className="muted">Pay ₹100 or more to earn a scratch card.</p>}
      <div className="cards">
        {cards.map((c) => {
          const opened = c.rewardPaise !== null;
          return (
            <button key={c.id} className={opened ? 'reward opened' : 'reward'} disabled={busy || opened} onClick={() => claim(c.id)}>
              <i className={opened ? 'bubble ok' : c.bill ? 'bubble red' : 'bubble dark'}><Icon name={opened ? 'cash' : c.bill ? 'bolt' : 'gift'} /></i>
              <b>{opened ? `${rupees(c.rewardPaise).replace('.00', '')} won` : c.bill ? 'Bill reward' : 'Scratch card'}</b>
              <small>{c.from}</small>
            </button>
          );
        })}
      </div>

      <div className="heading"><h2>Active offers</h2></div>
      <div className="list">
        {OFFERS.map(([type, icon, name, text]) => (
          <button key={type} onClick={() => onBill(type)}>
            <i className="bubble plain"><Icon name={icon} /></i>
            <span><b>{name}</b><small>{text}</small></span>
            <strong>Pay</strong>
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
