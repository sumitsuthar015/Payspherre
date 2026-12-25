import { useCallback, useEffect, useRef, useState } from 'react';
import { api, newRequestId, rupees, useRun } from '../lib/ui.jsx';
import { cachedFetch } from '../lib/cache.js';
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

const BRAND_STYLES = {
  amazon: { bg: 'linear-gradient(135deg, #1f2937 0%, #374151 58%, #b45309 100%)', monogram: 'A' },
  spotify: { bg: 'linear-gradient(135deg, #052e16 0%, #14532d 55%, #16a34a 100%)', monogram: 'S' },
  coffee: { bg: 'linear-gradient(135deg, #451a03 0%, #78350f 55%, #b45309 100%)', monogram: 'C' },
  foodbox: { bg: 'linear-gradient(135deg, #7c2d12 0%, #c2410c 55%, #ea580c 100%)', monogram: 'F' },
  cinema: { bg: 'linear-gradient(135deg, #2e1065 0%, #581c87 55%, #7c3aed 100%)', monogram: 'P' },
  paysphere: { bg: 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 52%, #2563eb 100%)', monogram: '₹' },
};

const DEFAULT_BRANDS = [
  { id: 'amazon', name: 'Amazon', tagline: 'Shopping voucher', monogram: 'A', accent: '#f59e0b' },
  { id: 'spotify', name: 'Spotify', tagline: 'Music & podcasts', monogram: 'S', accent: '#22c55e' },
  { id: 'coffee', name: 'Coffee Co.', tagline: 'Cafe & bakery', monogram: 'C', accent: '#d97706' },
  { id: 'foodbox', name: 'FoodBox', tagline: 'Dining & delivery', monogram: 'F', accent: '#f97316' },
  { id: 'cinema', name: 'CinePass', tagline: 'Movies & shows', monogram: 'P', accent: '#a855f7' },
  { id: 'paysphere', name: 'PaySphere', tagline: 'Universal gift card', monogram: '₹', accent: '#3b82f6' },
];
const DEFAULT_AMOUNTS = [10_000, 25_000, 50_000, 100_000, 200_000];

function GiftCardSheet({ token, person, accounts, logout, onSent, close }) {
  const [brands, setBrands] = useState(DEFAULT_BRANDS);
  const [presets, setPresets] = useState(DEFAULT_AMOUNTS);
  const [brandId, setBrandId] = useState('amazon');
  const [amountRupees, setAmountRupees] = useState('500');
  const [note, setNote] = useState('');
  const [accountId, setAccountId] = useState(accounts[0]?.id || '');
  const [step, setStep] = useState('compose'); // compose | pin
  const [requestId] = useState(() => newRequestId());
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    cachedFetch('upi-gc-brands', 3_600_000, () => api('/upi/gift-cards/brands', { token }))
      .then((data) => {
        if (Array.isArray(data?.brands) && data.brands.length) setBrands(data.brands);
        if (Array.isArray(data?.amounts) && data.amounts.length) setPresets(data.amounts);
      })
      .catch(() => {});
  }, [token]);

  const parsedNum = Number(amountRupees);
  const amountPaise = Number.isFinite(parsedNum) ? Math.round(parsedNum * 100) : 0;
  const amountValid = Number.isSafeInteger(amountPaise) && amountPaise >= 10_000 && amountPaise <= 1_000_000;
  const selectedBrand = brands.find((b) => b.id === brandId) || brands[0];
  const acct = accounts.find((a) => a.id === accountId) || accounts[0];

  const proceed = (e) => {
    e.preventDefault();
    if (!accounts.length) { setErr('Link a bank account first.'); return; }
    if (!amountValid) { setErr('Enter an amount from ₹100 to ₹10,000.'); return; }
    setErr('');
    setPin('');
    setStep('pin');
  };

  const confirm = async (enteredPin) => {
    setBusy(true);
    setErr('');
    try {
      await api('/upi/gift-cards', {
        token,
        body: {
          to: person.upiId,
          accountId: accountId || accounts[0]?.id,
          brand: brandId,
          amountPaise,
          note: note.trim(),
          pin: enteredPin,
          requestId,
        },
      });
      await onSent?.();
      close();
    } catch (e) {
      setPin('');
      if (e.status === 401) { logout?.(); return; }
      setErr(e.message || 'Could not send gift card');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={`Send gift card to ${person.name.split(/\s+/)[0]}`} close={() => { if (!busy) close(); }}>
      {step === 'pin' ? (
        <PinPad
          compact
          length={6}
          value={pin}
          onChange={setPin}
          onSubmit={confirm}
          meta={acct ? `${acct.bankName} ···· ${acct.last4}` : 'Gift card purchase'}
          amount={displayAmount(amountPaise)}
          title="Enter UPI PIN"
          subtitle={`${selectedBrand?.name} voucher for ${person.name}`}
          error={err}
          busy={busy}
          extra={
            <div className="pinpad-links">
              <button type="button" className="ghost" disabled={busy} onClick={() => { setErr(''); setPin(''); setStep('compose'); }}>
                Back
              </button>
            </div>
          }
        />
      ) : (
        <form className="stack gc-compose" onSubmit={proceed}>
          <div className="gc-brand-grid" role="radiogroup" aria-label="Choose brand">
            {brands.map((b) => {
              const style = BRAND_STYLES[b.id] || BRAND_STYLES.paysphere;
              const selected = b.id === brandId;
              return (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`gc-brand-tile${selected ? ' on' : ''}`}
                  onClick={() => setBrandId(b.id)}
                >
                  <span className="gc-brand-emblem" style={{ background: style.bg }}>{b.monogram || style.monogram}</span>
                  <b>{b.name}</b>
                </button>
              );
            })}
          </div>

          <div className="gc-amount-block">
            <label className="gc-field-label" htmlFor="gc-amount-input">Voucher amount (₹100 – ₹10,000)</label>
            <div className="gc-amount-chips">
              {presets.map((p) => {
                const val = String(Math.round(p / 100));
                return (
                  <button
                    key={p}
                    type="button"
                    className={`chip${amountRupees === val ? ' on' : ''}`}
                    onClick={() => setAmountRupees(val)}
                  >
                    {displayAmount(p)}
                  </button>
                );
              })}
            </div>
            <input
              id="gc-amount-input"
              name="amount"
              type="number"
              inputMode="numeric"
              min="100"
              max="10000"
              step="1"
              value={amountRupees}
              onChange={(e) => setAmountRupees(e.target.value)}
              placeholder="Custom amount (₹)"
              required
            />
          </div>

          <label className="gc-field">
            Personal note (optional)
            <input
              name="gcNote"
              maxLength={80}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Happy Birthday!"
            />
          </label>

          {accounts.length > 0 && (
            <label className="gc-field">
              Pay from
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}
              </select>
            </label>
          )}

          {err && <p className="error">{err}</p>}
          <button type="submit" disabled={!accounts.length || !amountValid}>
            Continue · {amountValid ? displayAmount(amountPaise) : 'Enter amount'}
          </button>
          <small className="muted center">Test-only voucher · Deducted from your demo bank account, redeemed atomically by {person.name.split(/\s+/)[0]}.</small>
        </form>
      )}
    </Sheet>
  );
}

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
  const [plusOpen, setPlusOpen] = useState(false);
  const [gcOpen, setGcOpen] = useState(false);
  const [redeemingId, setRedeemingId] = useState('');
  const [copiedCodeId, setCopiedCodeId] = useState('');
  const [error, run] = useRun(logout);
  const bottom = useRef(null);
  const path = `/upi/chat/${encodeURIComponent(person.upiId)}`;
  const load = useCallback(async () => setItems(await api(path, { token })), [path, token]);

  useEffect(() => {
    run(load);
    const onLive = (event) => {
      if (['message', 'payment', 'request', 'request_update', 'gift_card', 'gift_card_redeemed'].includes(event.detail?.type)) run(load);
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
    const rewardType = res?.rewardType || (res?.rewardGiftCard ? 'gift_card' : 'cash');
    const rewardPaise = rewardType === 'cash' ? (res?.rewardPaise ?? 0) : 0;
    const rewardGiftCard = res?.rewardGiftCard || null;
    setItems((prev) => prev.map((item) => (
      item.id === cardId ? { ...item, rewardType, rewardPaise, rewardGiftCard } : item
    )));
    onUpdated?.();
    return { rewardType, rewardPaise, rewardGiftCard };
  }, [token, onUpdated]);

  const redeemRewardGiftCard = useCallback(async (gcId) => {
    const res = await api(`/upi/gift-cards/${gcId}/redeem`, { token, body: {} });
    const updated = res?.card || null;
    if (updated) {
      setItems((prev) => prev.map((item) => (
        item.rewardGiftCard?.id === gcId ? { ...item, rewardGiftCard: updated } : item
      )));
    }
    onUpdated?.();
    return updated;
  }, [token, onUpdated]);

  const redeemGiftCard = (gc) => {
    setRedeemingId(gc.id);
    run(async () => {
      try {
        const res = await api(`/upi/gift-cards/${gc.id}/redeem`, { token, body: {} });
        const updatedCard = res?.card;
        if (updatedCard) {
          setItems((prev) => prev.map((item) => (
            item.kind === 'gift_card' && item.giftCard?.id === gc.id
              ? { ...item, giftCard: updatedCard }
              : item
          )));
        }
        await load();
        onUpdated?.();
      } finally {
        setRedeemingId('');
      }
    });
  };

  const copyGcCode = (gc) => {
    if (!gc?.code || gc.codeMasked) return;
    navigator.clipboard?.writeText(gc.code).catch(() => {});
    setCopiedCodeId(gc.id);
    setTimeout(() => setCopiedCodeId(''), 1400);
  };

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
          const isGiftCard = m.kind === 'gift_card' && Boolean(m.giftCard);
          const isPayment = !isRequest && !isGiftCard && m.text == null && typeof m.amountPaise === 'number';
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
              {isGiftCard ? (() => {
                const gc = m.giftCard;
                const brandStyle = BRAND_STYLES[gc.brand] || BRAND_STYLES.paysphere;
                const isRedeemed = gc.status === 'redeemed';
                const isExpired = gc.status === 'expired';
                const statusText = isRedeemed ? 'Redeemed' : isExpired ? 'Expired' : 'Active';
                const statusCls = isRedeemed ? 'redeemed' : isExpired ? 'expired' : 'active';
                return (
                  <div className={`chat-gc-card${m.mine ? ' mine' : ''} ${statusCls}`}>
                    <div className="chat-gc-head" style={{ background: brandStyle.bg }}>
                      <span className="chat-gc-emblem" aria-hidden="true">{gc.monogram || brandStyle.monogram}</span>
                      <div className="chat-gc-brand">
                        <b>{gc.brandName}</b>
                        <small>{gc.tagline || 'Gift voucher'}</small>
                      </div>
                      <em className={`chat-gc-pill ${statusCls}`}>
                        {isRedeemed && '✓ '}
                        {statusText}
                      </em>
                    </div>
                    <div className="chat-gc-body">
                      <strong className="chat-gc-amount">{displayAmount(gc.amountPaise)}</strong>
                      {gc.note && <p className="chat-gc-note">{gc.note}</p>}
                      <div className="chat-gc-code-row">
                        <code className="chat-gc-code">{gc.code}</code>
                        {!gc.codeMasked && (
                          <button type="button" className="chat-gc-copy" onClick={() => copyGcCode(gc)}>
                            {copiedCodeId === gc.id ? 'Copied' : 'Copy'}
                          </button>
                        )}
                      </div>
                      {!m.mine && gc.canRedeem && (
                        <button
                          type="button"
                          className="chat-gc-redeem"
                          disabled={redeemingId === gc.id || !accounts.length}
                          onClick={() => redeemGiftCard(gc)}
                        >
                          {redeemingId === gc.id ? 'Redeeming…' : `Redeem ${displayAmount(gc.amountPaise)}`}
                        </button>
                      )}
                      <div className="chat-pay-foot">
                        <span>
                          {isRedeemed
                            ? `Redeemed${gc.redeemedAt ? ` · ${fmtTime(gc.redeemedAt)}` : ''}`
                            : isExpired
                              ? 'Voucher expired'
                              : m.mine
                                ? `Sent · ${fmtTime(m.at)}`
                                : `Gift from ${firstName} · ${fmtTime(m.at)}`}
                        </span>
                        <span className="chat-gc-tag">Test only</span>
                      </div>
                    </div>
                  </div>
                );
              })() : isRequest ? (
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
                      className={`chat-reward-card${m.rewardPaise != null || m.rewardGiftCard ? ' claimed' : ''}`}
                      onClick={() => setActiveReward({
                        id: m.id,
                        from: person.name,
                        bill: false,
                        rewardType: m.rewardType || null,
                        rewardPaise: m.rewardPaise ?? null,
                        rewardGiftCard: m.rewardGiftCard || null,
                        at: m.at,
                      })}
                    >
                      <span className="chat-reward-title">
                        {m.rewardGiftCard
                          ? `You won ${/^[aeiou]/i.test(m.rewardGiftCard.brandName) ? 'an' : 'a'} ${m.rewardGiftCard.brandName} gift card!`
                          : m.rewardPaise != null
                            ? `You won ${displayAmount(m.rewardPaise)} cashback!`
                            : 'You earned a scratch card!'}
                      </span>
                      <div className={`chat-reward-art${m.rewardPaise != null || m.rewardGiftCard ? ' claimed' : ''}`} aria-hidden="true">
                        {m.rewardGiftCard ? (
                          <div className="chat-reward-won">
                            <small>{m.rewardGiftCard.brandName} voucher</small>
                            <b>{displayAmount(m.rewardGiftCard.amountPaise)}</b>
                          </div>
                        ) : m.rewardPaise != null ? (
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
                        <span>
                          {m.rewardGiftCard
                            ? (m.rewardGiftCard.status === 'redeemed' ? 'Redeemed · View voucher' : 'Tap to redeem voucher')
                            : m.rewardPaise != null
                              ? 'Claimed · View reward'
                              : 'Tap to view'}
                        </span>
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
        <button type="button" className="chat-plus-btn" aria-label="More actions" title="More actions" onClick={() => setPlusOpen(true)}>
          <Icon name="plus" />
        </button>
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

      {plusOpen && (
        <Sheet title="Send in chat" close={() => setPlusOpen(false)}>
          <div className="chat-plus-menu">
            <button type="button" className="chat-plus-item" onClick={() => { setPlusOpen(false); setGcOpen(true); }}>
              <i className="menu-icon amber" aria-hidden="true"><Icon name="gift" /></i>
              <span><b>Gift card voucher</b><small>Amazon, Spotify, Coffee Co. &amp; more</small></span>
              <Icon name="next" />
            </button>
            <button type="button" className="chat-plus-item" onClick={() => { setPlusOpen(false); onPay?.(); }}>
              <i className="menu-icon sky" aria-hidden="true"><Icon name="send" /></i>
              <span><b>Pay money</b><small>Instant UPI transfer to {firstName}</small></span>
              <Icon name="next" />
            </button>
            {onRequest && (
              <button type="button" className="chat-plus-item" onClick={() => { setPlusOpen(false); onRequest(); }}>
                <i className="menu-icon teal" aria-hidden="true"><Icon name="down" /></i>
                <span><b>Request money</b><small>Ask {firstName} for a payment</small></span>
                <Icon name="next" />
              </button>
            )}
          </div>
        </Sheet>
      )}

      {gcOpen && (
        <GiftCardSheet
          token={token}
          person={person}
          accounts={accounts}
          logout={logout}
          onSent={async () => { await load(); onUpdated?.(); }}
          close={() => setGcOpen(false)}
        />
      )}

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
          onRedeem={redeemRewardGiftCard}
          onClose={(refreshAfter) => {
            setActiveReward(null);
            if (refreshAfter) run(load);
          }}
        />
      )}
    </div>
  );
}
