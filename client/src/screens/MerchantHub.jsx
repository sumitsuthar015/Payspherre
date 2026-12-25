import { useEffect, useMemo, useState } from 'react';
import Icon from '../components/Icon.jsx';
import Receipt from '../components/Receipt.jsx';
import { rupees } from '../lib/ui.jsx';
import { statementCsv } from '../lib/csv.js';

const SOUNDBOX_KEY = 'ps-soundbox-enabled';

const sameIstDay = (dateInput, refDate = new Date()) => {
  const fmt = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return fmt(dateInput) === fmt(refDate);
};

// Keep soundbox speech short and clear (e.g. "1000 rupees received") instead of reading the whole notification
export function formatSoundboxMessage(detail = {}) {
  let amountText = '';
  if (Number.isInteger(detail.amountPaise) && detail.amountPaise > 0) {
    const rs = Math.floor(detail.amountPaise / 100);
    const ps = detail.amountPaise % 100;
    amountText = ps > 0 ? `${rs}.${String(ps).padStart(2, '0')}` : String(rs);
  } else if (typeof detail.body === 'string') {
    const match = detail.body.match(/(?:Rs\.?|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (match) amountText = match[1].replace(/,/g, '').replace(/\.00$/, '');
  }
  return amountText ? `${amountText} rupees received` : 'Payment received';
}

// Dedicated Merchant Sales & Soundbox view inside /upi (server-confirmed received payments only)
export default function MerchantHub({ token, logout, me, accounts, history, onChanged, close }) {
  const [selectedTx, setSelectedTx] = useState(null);
  const [voiceOn, setVoiceOn] = useState(() => {
    try { return localStorage.getItem(SOUNDBOX_KEY) === 'true'; } catch { return false; }
  });
  const [testNotice, setTestNotice] = useState('');

  useEffect(() => {
    try { localStorage.setItem(SOUNDBOX_KEY, String(voiceOn)); } catch { /* ignore */ }
  }, [voiceOn]);

  useEffect(() => {
    const onLive = (ev) => {
      if (!voiceOn || ev.detail?.type !== 'payment') return;
      if (typeof window.speechSynthesis === 'undefined') return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(formatSoundboxMessage(ev.detail));
        utter.lang = 'en-IN';
        utter.rate = 0.96;
        window.speechSynthesis.speak(utter);
      } catch { /* audio blocked */ }
    };
    window.addEventListener('paysphere:live', onLive);
    return () => window.removeEventListener('paysphere:live', onLive);
  }, [voiceOn]);

  const { received, todayCount, grossToday, refundedToday, netToday } = useMemo(() => {
    const allIn = history.filter((r) => !r.sent && !r.self && r.status === 'success');
    const todayRows = allIn.filter((r) => sameIstDay(r.at));
    const gross = todayRows.reduce((s, r) => s + r.amountPaise, 0);
    const refunded = todayRows.reduce((s, r) => s + (r.refundedPaise || 0), 0);
    return {
      received: allIn,
      todayCount: todayRows.length,
      grossToday: gross,
      refundedToday: refunded,
      netToday: Math.max(0, gross - refunded),
    };
  }, [history]);

  const testVoice = () => {
    setTestNotice('');
    if (typeof window.speechSynthesis === 'undefined') {
      setTestNotice('Speech voice alerts are not supported in this browser.');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance('1000 rupees received');
      utter.lang = 'en-IN';
      window.speechSynthesis.speak(utter);
      setTestNotice('Played test alert: "1000 rupees received".');
    } catch {
      setTestNotice('Audio blocked — tap again to allow browser speech.');
    }
  };

  const downloadCsv = () => {
    const rows = received.map((r) => ({
      at: r.at,
      note: `${r.txnId} · ${r.name}${r.note ? ` · ${r.note}` : ''}`,
      type: 'credit',
      amountPaise: Math.max(0, r.amountPaise - (r.refundedPaise || 0)),
      balancePaise: r.refundedPaise || 0,
    }));
    const url = URL.createObjectURL(new Blob(['\ufeff' + statementCsv(rows)], { type: 'text/csv' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: 'merchant-sales.csv' });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="pay-screen">
      <div className="pay-top">
        <button type="button" className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
        <b>Merchant Sales</b>
        <span className="badge ok">Verified</span>
      </div>
      <div className="body">
        <section className="hero bank-card">
          <div className="bc-top">
            <span className="bc-bank">{me.name}</span>
            <span className="bc-badge">{me.merchant?.category || 'MERCHANT'}</span>
          </div>
          <div className="bc-balance" style={{ textAlign: 'left' }}>
            <small>Today&apos;s net sales (server-confirmed)</small>
            <strong>{rupees(netToday)}</strong>
          </div>
          <div className="bc-bottom">
            <span><small>Gross today</small><b>{rupees(grossToday)}</b></span>
            <span className="bc-upi"><small>Payments today</small><b>{todayCount} · Refunded {rupees(refundedToday)}</b></span>
          </div>
        </section>

        <section className="card">
          <div className="bar">
            <div>
              <h2>Live soundbox</h2>
              <small className="muted">Announces server-confirmed payments aloud while this app is open.</small>
            </div>
            <label className="setting-toggle" style={{ border: 0, padding: 0, flexDirection: 'row', alignItems: 'center' }}>
              <input className="setting-switch" type="checkbox" role="switch" checked={voiceOn} onChange={(e) => setVoiceOn(e.target.checked)} aria-label="Enable voice soundbox" />
            </label>
          </div>
          <div className="row start">
            <button type="button" className="ghost sm-btn" onClick={testVoice}>Test soundbox voice</button>
            <button type="button" className="ghost sm-btn" disabled={received.length === 0} onClick={downloadCsv}>Download sales CSV</button>
          </div>
          {testNotice && <small className="muted">{testNotice}</small>}
        </section>

        <div className="heading">
          <h2>Received payments ({received.length})</h2>
          <small className="muted">Tap any row to issue refund</small>
        </div>
        {received.length === 0 ? (
          <p className="muted">No verified customer payments yet.</p>
        ) : (
          <ul className="card">
            {received.map((r) => (
              <li
                key={r.id}
                className="transaction-row clickable"
                role="button"
                tabIndex={0}
                onClick={() => setSelectedTx(r)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedTx(r); } }}
              >
                <i className="bubble ok"><Icon name="down" /></i>
                <span>
                  <b>{r.name}</b>
                  <small>{new Date(r.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · {r.txnId}{r.refundedPaise > 0 ? ` · Refunded ${rupees(r.refundedPaise)}` : ''}</small>
                </span>
                <b className="in">+{rupees(r.amountPaise)}</b>
                <span className="tx-arrow" aria-hidden="true"><Icon name="next" /></span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {selectedTx && (
        <Receipt
          transaction={selectedTx}
          token={token}
          accounts={accounts}
          isMerchant
          logout={logout}
          onUpdated={onChanged}
          close={() => setSelectedTx(null)}
        />
      )}
    </div>
  );
}
