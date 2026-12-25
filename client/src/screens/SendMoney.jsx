import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { api } from '../lib/ui.jsx';
import { initialsOf } from './Home.jsx';

export default function SendMoney({ token, logout, people, onPay, onScan, onTransfer, close }) {
  const [query, setQuery] = useState('');
  const [dirResults, setDirResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const search = useRef(null);
  const text = query.trim();
  // A mobile number may be typed with +91 or spaces
  const digits = text.replace(/\s/g, '').replace(/^\+91/, '');
  const target = /^\d{10}$/.test(digits) ? digits : /^\S+@\S+$/.test(text) ? text : null;
  const shown = people.filter((p) => `${p.name} ${p.upiId}`.toLowerCase().includes(text.toLowerCase()));
  const recentUpis = new Set(shown.map((p) => p.upiId.toLowerCase()));

  useEffect(() => {
    if (!token || text.length < 2 || target) {
      setDirResults([]);
      setSearching(false);
      return undefined;
    }
    let active = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api(`/upi/people/search?q=${encodeURIComponent(text)}`, { token })
        .then((rows) => { if (active && Array.isArray(rows)) setDirResults(rows); })
        .catch((err) => {
          if (err?.status === 401) logout?.();
          if (active) setDirResults([]);
        })
        .finally(() => { if (active) setSearching(false); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [text, target, token, logout]);

  const extraResults = dirResults.filter((p) => !recentUpis.has(p.upiId.toLowerCase()));

  return (
    <div className="send">
      <div className="pay-top">
        <button className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
        <b>Send money</b>
        <button className="round" aria-label="Scan QR" onClick={onScan}><Icon name="scan" /></button>
      </div>
      <div className="body">
        <form className="pay-search" onSubmit={(e) => { e.preventDefault(); if (target) onPay(target); else if (shown[0]) onPay(shown[0].upiId, shown[0].name); else if (extraResults[0]) onPay(extraResults[0].upiId, extraResults[0].name); }}>
          <Icon name="search" />
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, +91 number or UPI ID" aria-label="Search" />
          {target && <button>Pay</button>}
        </form>
        <div className="grid three">
          <button className="tile" onClick={() => onTransfer('bank')}><Icon name="bank" />Bank + IFSC</button>
          <button className="tile" onClick={() => onTransfer('self')}><Icon name="swap" />Self transfer</button>
          <button className="tile" onClick={() => { setQuery(''); search.current.focus(); }}><Icon name="at" />New UPI ID</button>
        </div>

        {text.length >= 2 && !target && (searching || extraResults.length > 0) && (
          <>
            <h2>People on PaySphere</h2>
            {searching && extraResults.length === 0 ? (
              <p className="muted">Searching…</p>
            ) : (
              <div className="list">
                {extraResults.map((p) => (
                  <button key={p.upiId} onClick={() => onPay(p.upiId, p.name)}>
                    <i className="bubble">{initialsOf(p.name)}</i>
                    <span>
                      <b>{p.name}{p.verifiedMerchant ? ' ✓' : ''}</b>
                      <small className="mono">{p.upiId}</small>
                    </span>
                    <Icon name="next" />
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {(shown.length > 0 || (!searching && extraResults.length === 0)) && (
          <>
            <h2>Recent contacts</h2>
            {shown.length === 0 ? (
              <p className="muted">
                {target
                  ? 'Press Pay to continue'
                  : text.length >= 2 && extraResults.length === 0
                    ? `No PaySphere user found for “${text}”. Try a 10-digit mobile number or UPI ID.`
                    : 'No contacts yet. Type a name, mobile number, or UPI ID above.'}
              </p>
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
          </>
        )}
      </div>
    </div>
  );
}
