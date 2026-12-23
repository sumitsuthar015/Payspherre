import { useCallback, useEffect, useState } from 'react';
import { api, rupees, newRequestId } from '../lib/ui.jsx';
import { parseAmountToRupeesString, paiseToInput } from '../lib/qr.js';
import Sheet from './Sheet.jsx';
import PinPad from './PinPad.jsx';

const stamp = (date) => new Date(date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

function toPaise(raw) {
  const formatted = parseAmountToRupeesString(raw);
  if (!formatted) return null;
  const [w, f = '00'] = formatted.split('.');
  return Number(w) * 100 + Number(f);
}

export default function Receipt({ transaction, token, accounts = [], isMerchant = false, logout, onUpdated, close }) {
  const [live, setLive] = useState(null);
  const [mode, setMode] = useState(null); // null | 'WRONG_RECIPIENT' | 'FRAUD' | 'COMPLAINT' | 'BLOCK' | 'REFUND' | 'REFUND_PIN'
  const [reason, setReason] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundAccountId, setRefundAccountId] = useState(accounts[0]?.id || '');
  const [refundKey, setRefundKey] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const fetchLive = useCallback(() => {
    if (!transaction || !token) return;
    const ref = transaction.txnId || transaction.id;
    api(`/upi/payments/${encodeURIComponent(ref)}`, { token }).then(setLive).catch(() => {});
  }, [transaction, token]);

  useEffect(() => {
    setLive(null);
    setMode(null);
    setMsg('');
    setErr('');
    fetchLive();
  }, [fetchLive]);

  if (!transaction) return null;
  const shown = live ? { ...transaction, ...live } : transaction;
  const reference = shown.txnId || `PS-${shown.id.toUpperCase()}`;
  const direction = shown.self ? 'Self transfer' : shown.sent ? 'Payment sent' : 'Payment received';
  const symbol = shown.status === 'success' ? '✓' : shown.status === 'pending' ? '…' : shown.status === 'reversed' ? '↺' : '!';
  const refundedPaise = shown.refundedPaise || 0;
  const remainingPaise = Math.max(0, shown.amountPaise - refundedPaise);
  const canRaise = shown.sent && !shown.self && shown.status === 'success';
  const canBlock = shown.sent && !shown.self && Boolean(shown.upiId);
  const canRefund = !shown.sent && !shown.self && isMerchant && shown.status === 'success' && remainingPaise > 0;

  const details = [
    'PaySphere demo receipt',
    `Transaction ID: ${reference}`,
    shown.switchRefId ? `Switch Ref: ${shown.switchRefId}` : '',
    shown.remitterBankCode && shown.beneficiaryBankCode ? `Switch Route: ${shown.remitterBankCode} -> ${shown.beneficiaryBankCode}` : '',
    shown.rrn ? `RRN: ${shown.rrn}` : '',
    shown.utr ? `UTR: ${shown.utr}` : '',
    shown.responseCode ? `Response Code: ${shown.responseCode}` : '',
    `State: ${shown.state || shown.status}`,
    `Status: ${shown.status}`,
    `Type: ${direction}`,
    `Amount: ${rupees(shown.amountPaise)}`,
    refundedPaise > 0 ? `Refunded: ${rupees(refundedPaise)}` : '',
    `${shown.sent ? 'Paid to' : 'Received from'}: ${shown.name}`,
    shown.upiId ? `UPI ID: ${shown.upiId}` : '',
    shown.mcc ? `MCC: ${shown.mcc}` : '',
    shown.note ? `Note: ${shown.note}` : '',
    shown.reason ? `Reason: ${shown.reason}` : '',
    `Date: ${stamp(shown.at || shown.createdAt)}`,
    'Demo transaction only. Not a real bank or UPI receipt.',
  ].filter(Boolean).join('\n');

  const download = () => {
    const file = URL.createObjectURL(new Blob([details], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = file; link.download = `paysphere-receipt-${reference}.txt`; link.click();
    setTimeout(() => URL.revokeObjectURL(file), 1000);
  };

  const submitDisputeOrBlock = async (e) => {
    e.preventDefault();
    setErr(''); setMsg(''); setBusy(true);
    try {
      if (mode === 'BLOCK') {
        await api('/upi/block', { token, body: { upiId: shown.upiId, reason: reason.trim() } });
        setMsg(`Blocked ${shown.name}. You can unblock them in Profile → Blocked payees.`);
      } else {
        const res = await api('/upi/disputes', { token, body: { txnId: reference, type: mode, reason: reason.trim() || `${mode.replaceAll('_', ' ')}` } });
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

  return (
    <Sheet title="Transaction details" close={close}>
      {mode === 'REFUND_PIN' ? (
        <PinPad
          compact
          length={6}
          value={pin}
          onChange={setPin}
          onSubmit={confirmRefund}
          meta="Merchant refund"
          amount={rupees(toPaise(refundAmount) || 0)}
          title="Enter UPI PIN to refund"
          subtitle={`Refunding ${shown.name} for ${reference}`}
          error={err}
          busy={busy}
          extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={() => setMode('REFUND')}>Back</button></div>}
        />
      ) : (
        <div className="receipt">
          <span className={`receipt-mark ${shown.status}`}>{symbol}</span>
          <b>{direction}</b>
          <strong>{rupees(shown.amountPaise)}</strong>
          <p>{shown.name}</p>
          <small>{stamp(shown.at || shown.createdAt)}</small>
          <dl>
            <div><dt>Status</dt><dd>{shown.status}{shown.state && ` (${shown.state})`}</dd></div>
            <div><dt>Transaction ID</dt><dd className="mono">{reference}</dd></div>
            {shown.switchRefId && <div><dt>Switch Ref</dt><dd className="mono">{shown.switchRefId}</dd></div>}
            {shown.remitterBankCode && shown.beneficiaryBankCode && (
              <div><dt>Switch route</dt><dd className="mono">{shown.remitterBankCode} → {shown.beneficiaryBankCode}</dd></div>
            )}
            {shown.rrn && <div><dt>RRN</dt><dd className="mono">{shown.rrn}</dd></div>}
            {shown.utr && <div><dt>UTR</dt><dd className="mono">{shown.utr}</dd></div>}
            {shown.responseCode && <div><dt>Resp code</dt><dd className="mono">{shown.responseCode}</dd></div>}
            {shown.upiId && <div><dt>UPI ID</dt><dd className="mono">{shown.upiId}</dd></div>}
            {shown.mcc && <div><dt>MCC</dt><dd className="mono">{shown.mcc}</dd></div>}
            {refundedPaise > 0 && <div><dt>Refunded</dt><dd>{rupees(refundedPaise)} (left: {rupees(remainingPaise)})</dd></div>}
            {shown.riskFlags?.length > 0 && <div><dt>Flags</dt><dd className="mono">{shown.riskFlags.join(', ')}</dd></div>}
            {shown.note && <div><dt>Note</dt><dd>{shown.note}</dd></div>}
            {shown.reason && <div><dt>Reason</dt><dd>{shown.reason}</dd></div>}
          </dl>

          {msg && <p className="notice">{msg}</p>}
          {err && <p className="error">{err}</p>}

          {mode && mode !== 'REFUND' && (
            <form className="inline-action-box stack" onSubmit={submitDisputeOrBlock}>
              <h3>
                {mode === 'WRONG_RECIPIENT' ? 'Request return (needs recipient consent)'
                  : mode === 'FRAUD' ? 'Report fraud'
                    : mode === 'BLOCK' ? `Block ${shown.name}`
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

          {!mode && (canRaise || canBlock || canRefund) && (
            <div className="receipt-actions">
              {canRefund && (
                <button type="button" className="chip on" onClick={() => { setRefundAmount(paiseToInput(remainingPaise)); setReason(''); setErr(''); setMode('REFUND'); }}>
                  Issue refund
                </button>
              )}
              {canRaise && remainingPaise > 0 && (
                <button type="button" className="chip" onClick={() => { setReason(''); setErr(''); setMode('WRONG_RECIPIENT'); }}>
                  Wrong recipient
                </button>
              )}
              {canRaise && (
                <button type="button" className="chip" onClick={() => { setReason(''); setErr(''); setMode('COMPLAINT'); }}>
                  Complaint
                </button>
              )}
              {canRaise && (
                <button type="button" className="chip danger" onClick={() => { setReason(''); setErr(''); setMode('FRAUD'); }}>
                  Report fraud
                </button>
              )}
              {canBlock && (
                <button type="button" className="chip" onClick={() => { setReason(''); setErr(''); setMode('BLOCK'); }}>
                  Block payee
                </button>
              )}
            </div>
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
          <small className="muted">Demo transaction only · server-verified status</small>
          <button onClick={download}>Download receipt</button>
        </div>
      )}
    </Sheet>
  );
}
