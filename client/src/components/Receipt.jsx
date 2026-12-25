import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, rupees, newRequestId } from '../lib/ui.jsx';
import { parseAmountToRupeesString, paiseToInput } from '../lib/qr.js';
import { renderReceiptPngBlob } from '../lib/receiptImage.js';
import Icon from './Icon.jsx';
import PinPad from './PinPad.jsx';

const stamp = (date) => new Date(date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const initialsOf = (name = '') => name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';
const displayAmount = (paise) => rupees(paise).replace(/\.00$/, '');

function toPaise(raw) {
  const formatted = parseAmountToRupeesString(raw);
  if (!formatted) return null;
  const [w, f = '00'] = formatted.split('.');
  return Number(w) * 100 + Number(f);
}

function buildSteps(shown) {
  const state = shown.state || (shown.status === 'success' ? 'SUCCESS' : shown.status === 'reversed' ? 'REVERSED' : shown.status === 'pending' ? 'CREDIT_PENDING' : 'FAILED');
  const failedBeforeDebit = state === 'FAILED';
  const isSuccess = shown.status === 'success';
  const isPending = shown.status === 'pending';
  const isReversed = shown.status === 'reversed';

  return [
    { label: 'Payment started', tone: 'ok', symbol: '✓' },
    {
      label: isReversed
        ? 'Reversal processed by bank'
        : isPending
          ? 'Payment processing by partner bank'
          : failedBeforeDebit
            ? 'Payment declined by bank'
            : 'Processed by partner bank',
      tone: failedBeforeDebit ? 'bad' : isPending ? 'warn' : isReversed ? 'info' : 'ok',
      symbol: failedBeforeDebit ? '!' : isPending ? '…' : isReversed ? '↺' : '✓',
    },
    {
      label: isReversed
        ? 'Amount returned to your bank'
        : isSuccess
          ? (shown.sent ? "Money deposited in recipient's bank" : 'Money deposited in your bank')
          : "Money deposited in recipient's bank",
      tone: isSuccess ? 'ok' : isReversed ? 'info' : 'idle',
      symbol: isSuccess ? '✓' : isReversed ? '↺' : '',
    },
  ];
}

export default function Receipt({
  transaction,
  token,
  accounts = [],
  isMerchant = false,
  inline = false,
  onCheckStatus,
  checkingStatus = false,
  onPayAgain,
  onSplit,
  logout,
  onUpdated,
  close,
}) {
  const dialogRef = useRef(null);
  const closeRef = useRef(close);
  closeRef.current = close;

  const [live, setLive] = useState(null);
  const [mode, setMode] = useState(null); // null | 'WRONG_RECIPIENT' | 'FRAUD' | 'COMPLAINT' | 'BLOCK' | 'REFUND' | 'REFUND_PIN'
  const [menuOpen, setMenuOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [reason, setReason] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundAccountId, setRefundAccountId] = useState(accounts[0]?.id || '');
  const [refundKey, setRefundKey] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (inline) return undefined;
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    const onCancel = (e) => {
      e.preventDefault();
      closeRef.current?.();
    };
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      if (dialog.open) dialog.close();
    };
  }, [inline]);

  const fetchLive = useCallback(() => {
    if (!transaction || !token) return;
    const ref = transaction.txnId || transaction.id;
    if (!ref) return;
    api(`/upi/payments/${encodeURIComponent(ref)}`, { token }).then(setLive).catch(() => {});
  }, [transaction, token]);

  useEffect(() => {
    setLive(null);
    setMode(null);
    setMenuOpen(false);
    setMsg('');
    setErr('');
    setDetailsOpen(true);
    fetchLive();
  }, [fetchLive]);

  if (!transaction) return null;
  const shown = live ? { ...transaction, ...live } : transaction;
  const reference = shown.txnId || `PS-${String(shown.id || '').toUpperCase()}`;
  const partyName = shown.name || shown.payeeName || 'Payee';
  const partyUpi = shown.upiId || (shown.sent ? shown.payeeUpi : shown.payerUpi) || '';
  const direction = shown.self ? 'Self transfer' : shown.sent ? `To ${partyName}` : `From ${partyName}`;
  const statusLabel = shown.status === 'success'
    ? 'Completed'
    : shown.status === 'pending'
      ? 'Payment pending'
      : shown.status === 'reversed'
        ? 'Reversed'
        : 'Payment failed';
  const statusSymbol = shown.status === 'success' ? '✓' : shown.status === 'pending' ? '…' : shown.status === 'reversed' ? '↺' : '!';
  const refundedPaise = shown.refundedPaise || 0;
  const remainingPaise = Math.max(0, (shown.amountPaise || 0) - refundedPaise);
  const canRaise = Boolean(shown.sent && !shown.self && shown.status === 'success');
  const canBlock = Boolean(shown.sent && !shown.self && partyUpi);
  const canRefund = Boolean(!shown.sent && !shown.self && isMerchant && shown.status === 'success' && remainingPaise > 0);
  const steps = buildSteps(shown);
  const showStepper = shown.status !== 'success';
  const matchedAcct = accounts.find((a) => a.bankCode && a.bankCode === shown.remitterBankCode) || accounts[0];
  const bankTitle = matchedAcct?.bankName
    ? `${matchedAcct.bankName} ${matchedAcct.last4}`
    : (shown.remitterBankCode && shown.beneficiaryBankCode ? `${shown.remitterBankCode} → ${shown.beneficiaryBankCode}` : 'PaySphere Bank');
  const switchRoute = shown.remitterBankCode && shown.beneficiaryBankCode
    ? `${shown.remitterBankCode} → ${shown.beneficiaryBankCode}`
    : '';
  const createdDate = shown.at || shown.createdAt || new Date().toISOString();

  const detailsText = [
    'PaySphere receipt (test only)',
    `UPI Transaction ID: ${reference}`,
    shown.switchRefId ? `Switch Ref: ${shown.switchRefId}` : '',
    switchRoute ? `Switch Route: ${switchRoute.replace('→', '->')}` : '',
    shown.rrn ? `RRN: ${shown.rrn}` : '',
    shown.utr ? `UTR: ${shown.utr}` : '',
    shown.responseCode ? `Response Code: ${shown.responseCode}` : '',
    `Status: ${statusLabel} (${shown.state || shown.status})`,
    `Amount: ${rupees(shown.amountPaise)}`,
    refundedPaise > 0 ? `Refunded: ${rupees(refundedPaise)}` : '',
    `${shown.sent ? 'To' : 'From'}: ${partyName}`,
    partyUpi ? `UPI ID: ${partyUpi}` : '',
    shown.mcc ? `MCC: ${shown.mcc}` : '',
    shown.note ? `Note: ${shown.note}` : '',
    shown.reason ? `Reason: ${shown.reason}` : '',
    `Date: ${stamp(createdDate)}`,
    'Test transaction only. Not a real bank or UPI receipt.',
  ].filter(Boolean).join('\n');

  const downloadReceipt = () => {
    const file = URL.createObjectURL(new Blob([detailsText], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = file; link.download = `paysphere-receipt-${reference}.txt`; link.click();
    setTimeout(() => URL.revokeObjectURL(file), 1000);
  };

  const downloadPng = (blob) => {
    const file = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = file; link.download = `paysphere-receipt-${reference}.png`; link.click();
    setTimeout(() => URL.revokeObjectURL(file), 1000);
  };

  const shareOrDownload = async () => {
    setSharing(true);
    try {
      const pngBlob = await renderReceiptPngBlob({
        amountText: displayAmount(shown.amountPaise),
        direction,
        status: shown.status,
        statusLabel,
        dateText: stamp(createdDate),
        bankTitle,
        rows: [
          ['UPI transaction ID', reference],
          [`${shown.sent ? 'To' : 'From'}: ${partyName}`, partyUpi || partyName],
          shown.switchRefId ? ['Switch reference', shown.switchRefId] : null,
          switchRoute ? ['Switch route', switchRoute] : null,
          shown.rrn ? ['RRN', shown.rrn] : null,
          shown.utr ? ['UTR', shown.utr] : null,
          shown.responseCode ? ['Response code / state', `${shown.responseCode} · ${shown.state || shown.status}`] : null,
          shown.note ? ['Note', shown.note] : null,
        ].filter(Boolean),
      });
      const pngFile = new File([pngBlob], `paysphere-receipt-${reference}.png`, { type: 'image/png' });
      if (typeof navigator?.share === 'function' && (!navigator.canShare || navigator.canShare({ files: [pngFile] }))) {
        try {
          await navigator.share({ title: `Receipt ${reference}`, text: detailsText, files: [pngFile] });
          return;
        } catch (e) {
          if (e?.name === 'AbortError') return;
        }
      }
      downloadPng(pngBlob);
    } catch {
      if (typeof navigator?.share === 'function') {
        try {
          await navigator.share({ title: `Receipt ${reference}`, text: detailsText });
          return;
        } catch (e) {
          if (e?.name === 'AbortError') return;
        }
      }
      downloadReceipt();
    } finally {
      setSharing(false);
    }
  };

  const openAction = (nextMode) => {
    setMenuOpen(false);
    setErr('');
    setReason('');
    if (nextMode === 'REFUND') setRefundAmount(paiseToInput(remainingPaise));
    setMode(nextMode);
  };

  const submitDisputeOrBlock = async (e) => {
    e.preventDefault();
    setErr(''); setMsg(''); setBusy(true);
    try {
      if (mode === 'BLOCK') {
        await api('/upi/block', { token, body: { upiId: partyUpi, reason: reason.trim() } });
        setMsg(`Blocked ${partyName}. You can unblock them in Profile → Blocked payees.`);
      } else {
        const res = await api('/upi/disputes', { token, body: { txnId: reference, type: mode, reason: reason.trim() || mode.replaceAll('_', ' ') } });
        setMsg(mode === 'WRONG_RECIPIENT'
          ? `Ticket ${res.ticketId} created. Money returns only with recipient consent.`
          : `Ticket ${res.ticketId} submitted (${res.status}).`);
      }
      setMode(null);
      setReason('');
      fetchLive();
      onUpdated?.();
    } catch (error) {
      if (error.status === 401) { logout?.(); return; }
      setErr(error.message || 'Action failed');
    } finally { setBusy(false); }
  };

  const startRefund = (e) => {
    e.preventDefault();
    setErr(''); setMsg('');
    const paise = toPaise(refundAmount);
    if (!paise || paise > remainingPaise) {
      setErr(`Enter an amount from ₹1 to ${rupees(remainingPaise)}`);
      return;
    }
    setPin('');
    setRefundKey(newRequestId());
    setMode('REFUND_PIN');
  };

  const confirmRefund = async (enteredPin) => {
    const paise = toPaise(refundAmount);
    setErr(''); setBusy(true);
    try {
      const res = await api(`/upi/payments/${encodeURIComponent(reference)}/refund`, {
        token,
        headers: { 'Idempotency-Key': refundKey },
        body: { amountPaise: paise, reason: reason.trim() || 'Merchant refund', accountId: refundAccountId || accounts[0]?.id, pin: enteredPin },
      });
      setMsg(`Refund ${res.refundId} completed (${rupees(res.amountPaise)}).`);
      setMode(null);
      setReason('');
      setRefundAmount('');
      fetchLive();
      onUpdated?.();
    } catch (error) {
      setPin('');
      if (error.status === 401) { logout?.(); return; }
      setErr(error.message || 'Refund failed');
    } finally { setBusy(false); }
  };

  const hasActions = canRaise || canBlock || canRefund;

  const content = (
    <div className="rcp-screen" onClick={() => { if (menuOpen) setMenuOpen(false); }}>
      <header className="rcp-topbar">
        <button type="button" className="rcp-icon-btn" aria-label="Back" disabled={busy} onClick={mode === 'REFUND_PIN' ? () => setMode('REFUND') : close}>
          <Icon name="back" />
        </button>
        <div className="rcp-menu-wrap" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="rcp-icon-btn"
            aria-label="More options"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="12" cy="5" r="2" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="12" cy="19" r="2" />
            </svg>
          </button>
          {menuOpen && (
            <div className="rcp-menu" role="menu">
              {canRefund && <button type="button" role="menuitem" onClick={() => openAction('REFUND')}>Issue refund</button>}
              {canRaise && remainingPaise > 0 && <button type="button" role="menuitem" onClick={() => openAction('WRONG_RECIPIENT')}>Wrong recipient</button>}
              {canRaise && <button type="button" role="menuitem" onClick={() => openAction('COMPLAINT')}>Raise complaint</button>}
              {canRaise && <button type="button" role="menuitem" className="danger" onClick={() => openAction('FRAUD')}>Report fraud</button>}
              {canBlock && <button type="button" role="menuitem" onClick={() => openAction('BLOCK')}>Block payee</button>}
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); downloadReceipt(); }}>Download receipt (.txt)</button>
            </div>
          )}
        </div>
      </header>

      <div className="rcp-scroll">
        {mode === 'REFUND_PIN' ? (
          <div className="rcp-pin-wrap">
            <PinPad
              compact
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={confirmRefund}
              meta="Merchant refund"
              amount={rupees(toPaise(refundAmount) || 0)}
              title="Enter UPI PIN to refund"
              subtitle={`Refunding ${partyName} for ${reference}`}
              error={err}
              busy={busy}
              extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={() => setMode('REFUND')}>Back</button></div>}
            />
          </div>
        ) : (
          <div className="receipt gpay-receipt">
            <div className="rcp-hero">
              <span className="rcp-avatar" aria-hidden="true">{initialsOf(partyName)}</span>
              <p className="rcp-direction">{direction}</p>
              <strong className="rcp-amount">{displayAmount(shown.amountPaise)}</strong>

              {!mode && (
                <div className="rcp-quick-actions">
                  {shown.status === 'pending' && onCheckStatus && (
                    <button type="button" className="chip on" disabled={checkingStatus} onClick={onCheckStatus}>
                      {checkingStatus ? 'Checking…' : 'Check status'}
                    </button>
                  )}
                  {canRefund && (
                    <button type="button" className="chip on" onClick={() => openAction('REFUND')}>
                      Issue refund
                    </button>
                  )}
                  {!inline && shown.status === 'success' && !shown.self && onPayAgain && partyUpi && (
                    <button type="button" className="chip on" onClick={() => onPayAgain(partyUpi, partyName)}>
                      Pay again
                    </button>
                  )}
                  {!inline && shown.status === 'success' && !shown.self && onSplit && partyUpi && (
                    <button type="button" className="chip" onClick={() => onSplit({ upiId: partyUpi, name: partyName })}>
                      Split with friends
                    </button>
                  )}
                  {(inline || !onPayAgain || shown.status !== 'success' || shown.self) && (
                    <button type="button" className={shown.status === 'pending' || canRefund || (shown.status === 'success' && onPayAgain && !inline) ? 'chip' : 'chip on'} onClick={close}>
                      Done
                    </button>
                  )}
                  {hasActions && (
                    <button type="button" className="chip" onClick={(e) => { e.stopPropagation(); setMenuOpen((prev) => !prev); }}>
                      Need help
                    </button>
                  )}
                </div>
              )}

              <div className="rcp-status-row">
                <i className={`rcp-status-dot ${shown.status}`} aria-hidden="true">{statusSymbol}</i>
                <span>{statusLabel}</span>
              </div>
              <small className="rcp-date">{stamp(createdDate)}</small>
            </div>

            {shown.riskFlags?.length > 0 && (
              <p className="spoof-alert rcp-flag-banner" role="status">
                Flagged for safety review: {shown.riskFlags.join(', ').replaceAll('_', ' ')}.
              </p>
            )}

            {showStepper && (
              <div className="rcp-card">
                <div className="rcp-stepper" aria-label="Payment progress">
                  {steps.map((step, i) => (
                    <div className={`rcp-step ${step.tone}`} key={step.label}>
                      <div className="rcp-step-track">
                        <span className={`rcp-step-node ${step.tone}`} aria-hidden="true">{step.symbol}</span>
                        {i < steps.length - 1 && <span className="rcp-step-line" aria-hidden="true" />}
                      </div>
                      <span className="rcp-step-label">{step.label}</span>
                    </div>
                  ))}
                </div>
                {shown.status === 'failed' && (
                  <p className="rcp-status-note bad">
                    {shown.reason || "Error: Can't complete payment. Any amount deducted will be reversed automatically."}
                  </p>
                )}
                {shown.status === 'pending' && (
                  <p className="rcp-status-note warn">
                    {shown.reason || 'Do not pay again. Your bank is still confirming this transaction.'}
                  </p>
                )}
                {shown.status === 'reversed' && (
                  <p className="rcp-status-note info">
                    {shown.reason || 'This transaction was reversed back to the source bank account.'}
                  </p>
                )}
              </div>
            )}

            <div className="rcp-card">
              <button
                type="button"
                className="rcp-card-toggle"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((prev) => !prev)}
              >
                <span className="rcp-bank-head">
                  <i className="rcp-bank-icon" aria-hidden="true"><Icon name="bank" /></i>
                  <b>{bankTitle}</b>
                </span>
                <span className={`rcp-chevron${detailsOpen ? ' open' : ''}`} aria-hidden="true"><Icon name="next" /></span>
              </button>

              {detailsOpen && (
                <div className="rcp-meta-list">
                  <div className="rcp-meta-item">
                    <span>UPI transaction ID</span>
                    <b className="mono">{reference}</b>
                  </div>
                  <div className="rcp-meta-item">
                    <span>{shown.sent ? 'To' : 'From'}: {partyName}</span>
                    {partyUpi && <b className="mono">{partyUpi}</b>}
                  </div>
                  {shown.switchRefId && (
                    <div className="rcp-meta-item">
                      <span>Switch reference</span>
                      <b className="mono">{shown.switchRefId}</b>
                    </div>
                  )}
                  {switchRoute && (
                    <div className="rcp-meta-item">
                      <span>Switch route</span>
                      <b className="mono">{switchRoute}</b>
                    </div>
                  )}
                  {shown.rrn && (
                    <div className="rcp-meta-item">
                      <span>RRN</span>
                      <b className="mono">{shown.rrn}</b>
                    </div>
                  )}
                  {shown.utr && (
                    <div className="rcp-meta-item">
                      <span>UTR</span>
                      <b className="mono">{shown.utr}</b>
                    </div>
                  )}
                  {shown.responseCode && (
                    <div className="rcp-meta-item">
                      <span>Response code / state</span>
                      <b className="mono">{shown.responseCode} · {shown.state || shown.status}</b>
                    </div>
                  )}
                  {shown.mcc && (
                    <div className="rcp-meta-item">
                      <span>Merchant category (MCC)</span>
                      <b className="mono">{shown.mcc}</b>
                    </div>
                  )}
                  {refundedPaise > 0 && (
                    <div className="rcp-meta-item">
                      <span>Refunded</span>
                      <b>{rupees(refundedPaise)} (left: {rupees(remainingPaise)})</b>
                    </div>
                  )}
                  {shown.note && (
                    <div className="rcp-meta-item">
                      <span>Note</span>
                      <b>{shown.note}</b>
                    </div>
                  )}
                </div>
              )}
            </div>

            {msg && <p className="notice">{msg}</p>}
            {err && <p className="error">{err}</p>}

            {mode && mode !== 'REFUND' && (
              <form className="inline-action-box stack" onSubmit={submitDisputeOrBlock}>
                <h3>
                  {mode === 'WRONG_RECIPIENT' ? 'Request return (needs recipient consent)'
                    : mode === 'FRAUD' ? 'Report fraud'
                      : mode === 'BLOCK' ? `Block ${partyName}`
                        : 'Raise complaint ticket'}
                </h3>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={mode === 'BLOCK' ? 160 : 400}
                  placeholder={mode === 'BLOCK' ? 'Optional reason' : 'Describe what happened'}
                  required={mode !== 'BLOCK'}
                />
                <div className="row">
                  <button type="submit" disabled={busy}>{busy ? 'Submitting…' : mode === 'BLOCK' ? 'Block payee' : 'Submit ticket'}</button>
                  <button type="button" className="ghost" disabled={busy} onClick={() => { setMode(null); setErr(''); }}>Cancel</button>
                </div>
              </form>
            )}

            {mode === 'REFUND' && (
              <form className="inline-action-box stack" onSubmit={startRefund}>
                <h3>Issue refund (max {rupees(remainingPaise)})</h3>
                {accounts.length > 0 && (
                  <select value={refundAccountId} onChange={(e) => setRefundAccountId(e.target.value)}>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}
                  </select>
                )}
                <input
                  type="number"
                  min="1"
                  max={remainingPaise / 100}
                  step="0.01"
                  inputMode="decimal"
                  placeholder={`Up to ${paiseToInput(remainingPaise)}`}
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                  required
                />
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Reason (optional)" />
                <div className="row">
                  <button type="button" className="chip" onClick={() => setRefundAmount(paiseToInput(remainingPaise))}>Full amount</button>
                  <button type="submit">Continue to PIN</button>
                  <button type="button" className="ghost" onClick={() => { setMode(null); setErr(''); }}>Cancel</button>
                </div>
              </form>
            )}

            {live?.refunds?.length > 0 && (
              <div className="txn-timeline">
                <h3>Refunds</h3>
                <ul>
                  {live.refunds.map((rf) => (
                    <li key={rf.refundId}>
                      <b>{rupees(rf.amountPaise)} · {rf.refundId}</b>
                      <small>{stamp(rf.at)} · {rf.reason}</small>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {live?.disputes?.length > 0 && (
              <div className="txn-timeline">
                <h3>Tickets &amp; disputes</h3>
                <ul>
                  {live.disputes.map((d) => (
                    <li key={d.ticketId}>
                      <b>{d.ticketId} · {d.type.replaceAll('_', ' ')} ({d.status})</b>
                      <small>{d.reason}{d.returnTxnId ? ` · Return ${d.returnTxnId}` : ''}</small>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {live?.events?.length > 0 && (
              <div className="txn-timeline">
                <h3>Status timeline</h3>
                <ul>
                  {live.events.map((ev, i) => (
                    <li key={`${ev.toState}-${i}`}>
                      <b>{ev.toState}</b>
                      <small>{stamp(ev.at)}{ev.reason ? ` · ${ev.reason}` : ''}</small>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {mode !== 'REFUND_PIN' && (
        <footer className="rcp-footer">
          <span className="rcp-brand-note">PaySphere · Test only</span>
          <button type="button" className="ghost sm-btn rcp-share-btn" disabled={sharing} onClick={shareOrDownload}>
            {sharing ? 'Preparing…' : 'Share receipt'}
          </button>
        </footer>
      )}
    </div>
  );

  if (inline) return content;

  return createPortal(
    <dialog ref={dialogRef} className="rcp-dialog" aria-label="Transaction details">
      {content}
    </dialog>,
    document.body,
  );
}
