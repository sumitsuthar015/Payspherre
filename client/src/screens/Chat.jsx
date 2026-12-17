import { useCallback, useEffect, useRef, useState } from 'react';
import { api, rupees, useRun } from '../lib/ui.jsx';
import Icon from '../components/Icon.jsx';

export default function Chat({ token, person, logout, onPay, close }) {
  const [items, setItems] = useState([]);
  const [text, setText] = useState('');
  const [error, run] = useRun(logout);
  const bottom = useRef(null);
  const path = `/upi/chat/${encodeURIComponent(person.upiId)}`;
  const load = useCallback(async () => setItems(await api(path, { token })), [path, token]);

  useEffect(() => {
    run(load);
    const onLive = (event) => { if (event.detail?.type === 'message' || event.detail?.type === 'payment') run(load); };
    window.addEventListener('paysphere:live', onLive);
    return () => window.removeEventListener('paysphere:live', onLive);
  }, [load]);
  useEffect(() => { bottom.current?.scrollIntoView(); }, [items.length]);

  const sendMessage = (e) => {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    run(async () => {
      await api(path, { token, body: { text: message } });
      setText('');
      await load();
    });
  };

  return (
    <div className="chat">
      <div className="pay-top">
        <button className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
        <b>{person.name}</b>
        <button className="chip" onClick={onPay}>Pay</button>
      </div>
      <div className="messages">
        {items.length === 0 && <p className="muted center">Say hello 👋</p>}
        {items.map((m) => (
          <div key={m.id} className={m.mine ? 'bubble-msg mine' : 'bubble-msg'}>
            {m.text ?? <><small>{m.mine ? 'You paid' : 'Paid you'}</small><b>{rupees(m.amountPaise)}</b></>}
            <time>{new Date(m.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</time>
          </div>
        ))}
        <span ref={bottom} />
      </div>
      {error && <p className="error center">{error}</p>}
      <form className="composer" onSubmit={sendMessage}>
        <input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Type a message" aria-label="Message" />
        <button>Send</button>
      </form>
    </div>
  );
}
