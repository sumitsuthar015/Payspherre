import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  const [reveal, setReveal] = useState(null); // { card, won } while revealing
  const [error, run] = useRun(logout);
  const load = useCallback(async () => setCards(await api('/upi/rewards', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const claim = (id) => run(async () => {
    setBusy(true);
    const card = cards.find((c) => c.id === id);
    setReveal({ card, won: null });
    try {
      await api(`/upi/rewards/${id}/claim`, { token, body: {} });
      const fresh = await api('/upi/rewards', { token });
      setCards(fresh);
      const after = fresh.find((c) => c.id === id);
      setReveal({ card, won: after?.rewardPaise ?? 0 });
    } catch (e) { setReveal(null); throw e; } finally { setBusy(false); }
  });
  const total = cards.reduce((sum, c) => sum + (c.rewardPaise ?? 0), 0);
  const ready = cards.filter((c) => c.rewardPaise === null).length;

  return (
    <div className="rewards">
      <div className="earned">
        <small>Total cashback earned</small>
        <div>
          <b>{rupees(total).replace('.00', '')}</b>
          <em>{ready} {ready === 1 ? 'card' : 'cards'} ready</em>
        </div>
        <small>Credited to your primary account {account.bankCode} •• {account.last4}</small>
      </div>

      <div className="heading"><h2>Your rewards</h2><small>Tap a card to reveal</small></div>
      {cards.length === 0 && <p className="muted">Pay ₹100 or more to earn a scratch card.</p>}
      <div className="cards">
        {cards.map((c) => {
          const opened = c.rewardPaise !== null;
          return (
            <button key={c.id} className={opened ? 'reward opened' : 'reward'} disabled={busy || opened} onClick={() => claim(c.id)}>
              <i className={opened ? 'bubble ok' : 'bubble'}><Icon name={opened ? 'cash' : c.bill ? 'bolt' : 'gift'} /></i>
              <b>{opened ? `${rupees(c.rewardPaise).replace('.00', '')} won` : c.bill ? 'Bill reward' : 'Reward card'}</b>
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
      {reveal && <Reveal reveal={reveal} close={() => setReveal(null)} />}
    </div>
  );
}

// Sleek native modal reward reveal with smooth peel and count-up
function Reveal({ reveal, close }) {
  const { card, won } = reveal;
  const [shown, setShown] = useState(0);
  const dialogRef = useRef(null);
  const done = won !== null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    const onCancel = (e) => { if (!done) e.preventDefault(); };
    const onClose = () => { if (done) close(); };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onClose);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onClose);
      if (dialog.open) dialog.close();
    };
  }, [done, close]);

  useEffect(() => {
    if (!done) return undefined;
    const start = performance.now();
    let frame;
    const tick = (now) => {
      const t = Math.min((now - start) / 700, 1);
      setShown(Math.round(won * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    const wait = setTimeout(() => { frame = requestAnimationFrame(tick); }, 350);
    return () => { clearTimeout(wait); cancelAnimationFrame(frame); };
  }, [done, won]);

  return createPortal(
    <dialog ref={dialogRef} className="reveal" aria-label="Reward reveal">
      <div className={`scratch ${done ? 'open' : ''}`}>
        <div className="scratch-face">
          <span className="scratch-title">{card?.bill ? 'Bill reward' : 'Cashback reward'}</span>
          <div className="foil"><b>{done ? '' : 'Revealing…'}</b></div>
          <div className="prize">
            <small>You earned</small>
            <strong>{rupees(shown).replace('.00', '')}</strong>
            <span>from {card?.from}</span>
          </div>
        </div>
      </div>
      {done && (
        <div className="reveal-foot">
          <p>{won > 0 ? 'Cashback credited to your primary account' : 'Better luck next time'}</p>
          <button type="button" onClick={close} autoFocus>Done</button>
        </div>
      )}
    </dialog>,
    document.body,
  );
}
