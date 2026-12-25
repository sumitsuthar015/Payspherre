import { useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { initialsOf } from './Home.jsx';

export default function SendMoney({ people, onPay, onScan, onTransfer, close }) {
  const [query, setQuery] = useState('');
  const search = useRef(null);
  const text = query.trim();
  // A mobile number may be typed with +91 or spaces
  const digits = text.replace(/\s/g, '').replace(/^\+91/, '');
  const target = /^\d{10}$/.test(digits) ? digits : /^\S+@\S+$/.test(text) ? text : null;
  const shown = people.filter((p) => `${p.name} ${p.upiId}`.toLowerCase().includes(text.toLowerCase()));

  return (
    <div className="send">
      <div className="pay-top">
        <button className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
        <b>Send money</b>
        <button className="round" aria-label="Scan QR" onClick={onScan}><Icon name="scan" /></button>
      </div>
      <div className="body">
        <form className="pay-search" onSubmit={(e) => { e.preventDefault(); if (target) onPay(target); }}>
          <Icon name="search" />
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, +91 number or UPI ID" aria-label="Search" />
          {target && <button>Pay</button>}
        </form>
        <div className="grid three">
          <button className="tile" onClick={() => onTransfer('bank')}><Icon name="bank" />Bank + IFSC</button>
          <button className="tile" onClick={() => onTransfer('self')}><Icon name="swap" />Self transfer</button>
          <button className="tile" onClick={() => { setQuery(''); search.current.focus(); }}><Icon name="at" />New UPI ID</button>
        </div>
        <h2>Recent contacts</h2>
        {shown.length === 0 ? (
          <p className="muted">{target ? 'Press Pay to continue' : 'No contacts yet. Type a mobile number or UPI ID above.'}</p>
        ) : (
          <div className="list">
            {shown.map((p) => (
              <button key={p.upiId} onClick={() => onPay(p.upiId, p.name)}>
                <i className="bubble">{initialsOf(p.name)}</i>
                <span><b>{p.name}</b><small className="mono">{p.upiId}</small></span>
                <Icon name="next" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
