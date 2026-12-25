import { useCallback, useEffect, useRef, useState } from 'react';
import { api, rupees, useRun } from '../lib/ui.jsx';
import { useKeyboardInset } from '../lib/useKeyboardInset.js';
import Icon from '../components/Icon.jsx';
import Receipt from '../components/Receipt.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';
import { ScratchCardDialog } from './Rewards.jsx';
import { initialsOf } from './Home.jsx';

const fmtTime = (date) => new Date(date).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const fmtDay = (date) => {
  const d = new Date(date);
  const now = new Date();
  const yest = new Date();
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return fmtTime(d);
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
const displayAmount = (paise) => rupees(paise).replace(/\.00$/, '');

export default function Chat({ token, person, accounts = [], isMerchant = false, logout, onPay, onRequest, onUpdated, close }) {
  useKeyboardInset();
  const [items, setItems] = useState([]);
  const [text, setText] = useState('');
  const [selectedTx, setSelectedTx] = useState(null);
  const [activeReward, setActiveReward] = useState(null);
  const [payingReq, setPayingReq] = useState(null);
  const [payAccountId, setPayAccountId] = useState(accounts[0]?.id || '');
  const [payStep, setPayStep] = useState('confirm'); // confirm | pin
  const [pin, setPin] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  const [payErr, setPayErr] = useState('');
  const [decliningId, setDecliningId] = useState('');
  const [cancellingId, setCancellingId] = useState('');
  const [error, run] = useRun(logout);
  const bottom = useRef(null);
  const path = `/upi/chat/${encodeURIComponent(person.upiId)}`;
  const load = useCallback(async () => setItems(await api(path, { token })), [path, token]);

  useEffect(() => {
    run(load);
    const onLive = (event) => {
      if (['message', 'payment', 'request', 'request_update'].includes(event.detail?.type)) run(load);
    };
    window.addEventListener('paysphere:live', onLive);
    return () => window.removeEventListener('paysphere:live', onLive);
  }, [load, run]);

  useEffect(() => {
    if (!payAccountId && accounts[0]?.id) setPayAccountId(accounts[0].id);
  }, [accounts, payAccountId]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [items.length]);

  const sendMessage = (e) => {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    // Optimistic UI: show bubble immediately and roll back (restoring draft) if the request fails
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimistic = { id: tempId, kind: 'message', at: new Date().toISOString(), mine: true, text: message, pending: true };
    setItems((prev) => [...prev, optimistic]);
    setText('');
    run(async () => {
      try {
        await api(path, { token, body: { text: message } });
        await load();
      } catch (err) {
        setItems((prev) => prev.filter((item) => item.id !== tempId));
        setText(message);
        throw err;
      }
    });
  };

  const openReceipt = (m) => {
    setSelectedTx({
      id: m.id,
      txnId: m.txnId || undefined,
      at: m.at,
      sent: Boolean(m.mine),
      self: false,
      status: m.status || 'success',
      state: m.status === 'success' || !m.status ? 'SUCCESS' : undefined,
      amountPaise: m.amountPaise,
      note: m.note || '',
      name: person.name,
      upiId: person.upiId,
    });
  };

  const openPayRequest = (reqItem) => {
    setPayErr('');
    setPin('');
    setPayStep('confirm');
    setPayAccountId(accounts[0]?.id || '');
    setPayingReq(reqItem);
  };

  const closePayRequest = () => {
    if (payBusy) return;
    setPayingReq(null);
    setPayErr('');
    setPin('');
    setPayStep('confirm');
  };

  const acceptRequest = async (enteredPin) => {
    if (!payingReq) return;
    setPayErr('');
    setPayBusy(true);
    try {
      await api(`/upi/requests/${payingReq.id}/respond`, {
        token,
        body: { action: 'accept', accountId: payAccountId || accounts[0]?.id, pin: enteredPin },
      });
      setPayingReq(null);
      setPin('');
      setPayStep('confirm');
      await load();
      onUpdated?.();
    } catch (err) {
      setPin('');
      if (err.status === 401) { logout?.(); return; }
      setPayErr(err.message || 'Could not pay request');
    } finally {
      setPayBusy(false);
    }
  };

  const declineRequest = (reqItem) => {
    setDecliningId(reqItem.id);
    run(async () => {
      try {
        await api(`/upi/requests/${reqItem.id}/respond`, { token, body: { action: 'decline' } });
        await load();
        onUpdated?.();
      } finally {
        setDecliningId('');
      }
    });
  };

  const cancelRequest = (reqItem) => {
    setCancellingId(reqItem.id);
    run(async () => {
      try {
        await api(`/upi/requests/${reqItem.id}/cancel`, { token, body: {} });
        await load();
        onUpdated?.();
      } finally {
        setCancellingId('');
      }
    });
  };

  const claimReward = useCallback(async (cardId) => {
    const res = await api(`/upi/rewards/${cardId}/claim`, { token, body: {} });
    const rewardPaise = res?.rewardPaise ?? 0;
    setItems((prev) => prev.map((item) => (item.id === cardId ? { ...item, rewardPaise } : item)));
    onUpdated?.();
    return rewardPaise;
  }, [token, onUpdated]);

  const firstName = person.name.split(/\s+/)[0];
  let lastDayKey = '';

  return (
    <div className="chat">
      <header className="pay-top chat-top">
        <button type="button" className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
        <div className="chat-peer">
          <span className="chat-avatar" aria-hidden="true">{initialsOf(person.name)}</span>
          <div className="chat-peer-info">
            <b>{person.name}</b>
            <small className="mono">{person.upiId}</small>
          </div>
        </div>
      </header>

      <div className="messages">
        {items.length === 0 && (
          <div className="chat-empty">
            <span className="chat-empty-avatar" aria-hidden="true">{initialsOf(person.name)}</span>
            <b>{person.name}</b>
            <small className="mono muted">{person.upiId}</small>
            <p className="muted">No payments, requests, or messages yet. Tap Pay or Request below.</p>
          </div>
        )}
        {items.map((m) => {
          const dayKey = new Date(m.at).toDateString();
          const showDay = dayKey !== lastDayKey;
          lastDayKey = dayKey;
          const isRequest = m.kind === 'request';
          const isPayment = !isRequest && m.text == null && typeof m.amountPaise === 'number';
          const reqPending = isRequest && m.status === 'pending';
          const reqAccepted = isRequest && m.status === 'accepted';
          const reqDeclined = isRequest && m.status === 'declined';
          const reqCancelled = isRequest && m.status === 'cancelled';
          const reqStatusLabel = reqAccepted ? 'Paid' : reqDeclined ? 'Declined' : reqCancelled ? 'Cancelled' : (m.mine ? 'Waiting' : 'Pending');
          const reqStatusTone = reqAccepted ? 'ok' : (reqDeclined || reqCancelled) ? 'bad' : 'warn';
          const reqStatusIcon = reqAccepted ? '✓' : (reqDeclined || reqCancelled) ? '✕' : '◷';

          return (
            <div key={`${m.kind || 'item'}-${m.id}`} className="chat-entry">
              {showDay && <div className="chat-day">{fmtDay(m.at)}</div>}
              {isRequest ? (
                <div className={`chat-req-card${m.mine ? ' mine' : ''}`}>
                  <span className="chat-pay-label">
                    {m.mine
                      ? (m.splitGroup ? `Split request to ${firstName}` : `Request to ${firstName}`)
                      : (m.splitGroup ? `Split request from ${firstName}` : `Request from ${firstName}`)}
                  </span>
                  {m.note && <span className="chat-pay-note">{m.note}</span>}
                  <strong className="chat-pay-amount">{displayAmount(m.amountPaise)}</strong>
                  {!m.mine && reqPending && (
                    <span className="pay-warning-pill">
                      You will PAY{m.verifiedMerchant ? ' · Verified merchant' : ''}{m.mcc ? ` · MCC ${m.mcc}` : ''}
                    </span>
                  )}
                  <div className="chat-pay-foot">
                    <span className="chat-pay-status">
                      <i className={`chat-status-dot ${reqStatusTone}`} aria-hidden="true">{reqStatusIcon}</i>
                      {reqStatusLabel} · {fmtTime(m.at)}
                    </span>
                  </div>
                  {m.mine && reqPending && (
                    <div className="chat-req-actions">
                      <button
                        type="button"
                        className="chat-pill-btn ghost chat-req-decline"
                        disabled={cancellingId === m.id}
                        onClick={() => cancelRequest(m)}
                      >
                        {cancellingId === m.id ? 'Cancelling…' : 'Cancel request'}
                      </button>
                    </div>
                  )}
                  {!m.mine && reqPending && (
                    <div className="chat-req-actions">
                      <button
                        type="button"
                        className="chat-pill-btn chat-req-pay"
                        disabled={!accounts.length || decliningId === m.id}
                        onClick={() => openPayRequest(m)}
                      >
                        Pay {displayAmount(m.amountPaise)}
                      </button>
                      <button
                        type="button"
                        className="chat-pill-btn ghost chat-req-decline"
                        disabled={decliningId === m.id}
                        onClick={() => declineRequest(m)}
                      >
                        {decliningId === m.id ? 'Declining…' : 'Decline'}
                      </button>
                    </div>
                  )}
                </div>
              ) : isPayment ? (
                <>
                  <button
                    type="button"
                    className={`chat-pay-card${m.mine ? ' mine' : ''}`}
                    onClick={() => openReceipt(m)}
                  >
                    <span className="chat-pay-label">{m.mine ? `Payment to ${firstName}` : 'Paid you'}</span>
                    {m.note && <span className="chat-pay-note">{m.note}</span>}
                    <strong className="chat-pay-amount">{rupees(m.amountPaise)}</strong>
                    <span className="chat-pay-foot">
                      <span className="chat-pay-status">
                        <i className="chat-status-dot" aria-hidden="true">✓</i>
                        Completed · {fmtTime(m.at)}
                      </span>
                      <Icon name="next" />
                    </span>
                  </button>
                  {m.mine && m.rewardEligible && (
                    <button
                      type="button"
                      className={`chat-reward-card${m.rewardPaise != null ? ' claimed' : ''}`}
                      onClick={() => setActiveReward({
                        id: m.id,
                        from: person.name,
                        bill: false,
                        rewardPaise: m.rewardPaise ?? null,
                        at: m.at,
                      })}
                    >
                      <span className="chat-reward-title">
                        {m.rewardPaise != null
                          ? `You won ${displayAmount(m.rewardPaise)} cashback!`
                          : 'You earned a scratch card!'}
                      </span>
                      <div className={`chat-reward-art${m.rewardPaise != null ? ' claimed' : ''}`} aria-hidden="true">
                        {m.rewardPaise != null ? (
                          <div className="chat-reward-won">
                            <small>Cashback won</small>
                            <b>{displayAmount(m.rewardPaise)}</b>
                          </div>
                        ) : (
                          <svg viewBox="0 0 180 96" preserveAspectRatio="xMidYMid slice">
                            <circle cx="38" cy="28" r="18" fill="#60a5fa" opacity="0.32" />
                            <circle cx="144" cy="70" r="22" fill="#1d4ed8" opacity="0.45" />
                            <path d="M122 18l5 10 11 1-8 8 2 11-10-5-10 5 2-11-8-8 11-1z" fill="#93c5fd" opacity="0.45" />
                            <path d="M36 62l12-8 6 12-12 8z" fill="#bfdbfe" opacity="0.4" />
                            <circle cx="84" cy="30" r="3" fill="#dbeafe" opacity="0.65" />
                            <circle cx="152" cy="24" r="2.5" fill="#dbeafe" opacity="0.55" />
                            <circle cx="62" cy="76" r="3.5" fill="#93c5fd" opacity="0.6" />
                            <circle cx="102" cy="64" r="2.5" fill="#dbeafe" opacity="0.5" />
                          </svg>
                        )}
                      </div>
                      <span className="chat-pay-foot">
                        <span>{m.rewardPaise != null ? 'Claimed · View reward' : 'Tap to view'}</span>
                        <Icon name="next" />
                      </span>
                    </button>
                  )}
                </>
              ) : (
                <div className={m.mine ? `bubble-msg mine${m.pending ? ' pending' : ''}` : 'bubble-msg'}>
                  <span>{m.text}</span>
                  <time>{m.pending ? 'Sending…' : fmtTime(m.at)}</time>
                </div>
              )}
            </div>
          );
        })}
        <span ref={bottom} />
      </div>

      {error && <p className="error center" style={{ paddingInline: 14 }}>{error}</p>}

      <div className="chat-bar">
        <button type="button" className="chat-pill-btn" onClick={onPay}>Pay</button>
        {onRequest && (
          <button type="button" className="chat-pill-btn secondary" onClick={onRequest}>Request</button>
        )}
        <form className="chat-composer" onSubmit={sendMessage}>
          <input
            value={text}
            maxLength={300}
            onChange={(e) => setText(e.target.value)}
            placeholder="Message…"
            aria-label="Message"
          />
          <button type="submit" className="chat-send-btn" aria-label="Send message" disabled={!text.trim()}>
            <Icon name="send" />
          </button>
        </form>
      </div>

      {payingReq && (
        <Sheet title="Pay money request" close={closePayRequest}>
          {payStep === 'pin' ? (
            <PinPad
              compact
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={acceptRequest}
              meta="You will PAY · Money request"
              amount={rupees(payingReq.amountPaise)}
              title="Enter UPI PIN to PAY"
              subtitle={`Paying ${person.name}${payingReq.note ? ` · ${payingReq.note}` : ''}`}
              error={payErr}
              busy={payBusy}
              extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={payBusy} onClick={() => { setPayErr(''); setPin(''); setPayStep('confirm'); }}>Back</button></div>}
            />
          ) : (
            <div className="stack">
              <p className="spoof-alert danger">
                Approving deducts <b>{rupees(payingReq.amountPaise)}</b> from your account to pay <b>{person.name}</b> — <b>You will PAY</b>.
              </p>
              {payingReq.note && <p className="muted">Note: {payingReq.note}</p>}
              {accounts.length > 0 ? (
                <label className="stack">
                  Pay from
                  <select value={payAccountId} onChange={(e) => setPayAccountId(e.target.value)}>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}
                  </select>
                </label>
              ) : (
                <p className="error">Link a bank account before paying this request.</p>
              )}
              {payErr && <p className="error">{payErr}</p>}
              <div className="row">
                <button type="button" disabled={!accounts.length} onClick={() => { setPayErr(''); setPin(''); setPayStep('pin'); }}>
                  Continue to PIN
                </button>
                <button type="button" className="ghost" onClick={closePayRequest}>Cancel</button>
              </div>
            </div>
          )}
        </Sheet>
      )}

      {selectedTx && (
        <Receipt
          transaction={selectedTx}
          token={token}
          accounts={accounts}
          isMerchant={isMerchant}
          logout={logout}
          onPayAgain={() => { setSelectedTx(null); onPay?.(); }}
          onSplit={onRequest ? () => { setSelectedTx(null); onRequest(); } : undefined}
          onUpdated={() => { load(); onUpdated?.(); }}
          close={() => setSelectedTx(null)}
        />
      )}

      {activeReward && (
        <ScratchCardDialog
          card={activeReward}
          onClaim={claimReward}
          onClose={(refreshAfter) => {
            setActiveReward(null);
            if (refreshAfter) run(load);
          }}
        />
      )}
    </div>
  );
}
