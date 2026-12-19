import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { answer, SUGGESTIONS } from '../lib/assistant.js';
import { Cat } from '../components/Mascots.jsx';
import Icon from '../components/Icon.jsx';

// Chat panel with the PaySphere helper. Messages stay only in memory.
export default function Assistant({ me, history, people, go, close }) {
  const [items, setItems] = useState([{ from: 'bot', text: `Hi ${me.name.split(' ')[0]}! 👋 Ask me anything about payments, safety or your spending.` }]);
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const bottom = useRef(null);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [items.length, typing]);

  const ask = (question) => {
    const q = question.trim();
    if (!q || typing) return;
    setItems((rows) => [...rows, { from: 'me', text: q }]);
    setText('');
    setTyping(true);
    // A short pause makes the helper feel like it is thinking
    setTimeout(() => {
      const reply = answer(q, { me, history, people, go });
      setItems((rows) => [...rows, { from: 'bot', ...reply }]);
      setTyping(false);
    }, 550);
  };
  const run = (action) => { close(); action.run(); };

  return createPortal(
    <div className="ai-panel" role="dialog" aria-label="PaySphere helper">
      <div className="ai-head">
        <span className="ai-orb"><Cat size={34} /></span>
        <span><b>PaySphere Helper</b><small>Quick answers · works offline</small></span>
        <button className="ai-close" aria-label="Close helper" onClick={close}>✕</button>
      </div>
      <div className="ai-feed">
        {items.map((m, i) => (
          <div key={i} className={`ai-msg ${m.from}`}>
            <p>{m.text}</p>
            {m.actions?.length > 0 && <div className="ai-actions">{m.actions.map((a) => <button key={a.label} onClick={() => run(a)}>{a.label}</button>)}</div>}
          </div>
        ))}
        {typing && <div className="ai-msg bot"><p className="ai-typing"><i /><i /><i /></p></div>}
        <div ref={bottom} />
      </div>
      <div className="ai-chips">{SUGGESTIONS.map((s) => <button key={s} onClick={() => ask(s)}>{s}</button>)}</div>
      <form className="ai-input" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask anything…" aria-label="Ask the helper" maxLength={200} />
        <button disabled={!text.trim() || typing} aria-label="Send">➤</button>
      </form>
    </div>,
    document.body,
  );
}
