import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, rupees, useRun } from '../lib/ui.jsx';
import { parseAmountToRupeesString } from '../lib/qr.js';

function amountInputToPaise(raw) {
  const formatted = parseAmountToRupeesString(raw);
  if (!formatted) return null;
  const [whole, frac = '00'] = formatted.split('.');
  return Number(whole) * 100 + Number(frac);
}

export default function MyQr({ token, logout, upiId, name, merchantUpiId = null, title = 'My QR code' }) {
  const [mode, setMode] = useState('STATIC');
  const [amount, setAmount] = useState('');
  const [expiresInMinutes, setExpiresInMinutes] = useState(15);
  const [qrData, setQrData] = useState(null);
  const [src, setSrc] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);

  const amountTrimmed = amount.trim();
  const parsedPaise = amountTrimmed ? amountInputToPaise(amountTrimmed) : null;
  const amountInvalid = Boolean(amountTrimmed) && parsedPaise === null;

  const generate = useCallback(async (opts = {}) => {
    const nextMode = opts.mode ?? mode;
    const nextPaise = opts.amountPaise !== undefined ? opts.amountPaise : parsedPaise;
    const nextMins = opts.expiresInMinutes ?? expiresInMinutes;
    setBusy(true);
    setCopied(false);
    try {
      const issued = merchantUpiId
        ? await api('/upi/qr/merchant', { token, body: { upiId: merchantUpiId } })
        : await api('/upi/qr', {
          token,
          body: {
            mode: nextMode,
            ...(nextPaise != null && { amountPaise: nextPaise }),
            ...(nextMode === 'DYNAMIC' && { expiresInMinutes: nextMins }),
          },
        });
      setQrData(issued);
      setSrc(await QRCode.toDataURL(issued.uri, { width: 480, margin: 2 }));
    } finally {
      setBusy(false);
    }
  }, [token, merchantUpiId, mode, parsedPaise, expiresInMinutes]);

  // Load initial signed QR from server
  useEffect(() => {
    run(() => generate({ mode: 'STATIC', amountPaise: null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchantUpiId, upiId]);

  const copyUri = async () => {
    if (!qrData?.uri) return;
    try {
      await navigator.clipboard.writeText(qrData.uri);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard blocked */ }
  };

  const displayName = qrData?.name || name;
  const displayUpi = qrData?.upiId || merchantUpiId || upiId;

  return (
    <div className="card center qr-card">
      <h2>{title}</h2>

      {!merchantUpiId && (
        <div className="qr-controls">
          <div className="segmented" role="group" aria-label="QR mode">
            <button
              type="button"
              className={mode === 'STATIC' ? 'on' : ''}
              onClick={() => { setMode('STATIC'); if (!amountInvalid) run(() => generate({ mode: 'STATIC' })); }}
            >
              Static QR
            </button>
            <button
              type="button"
              className={mode === 'DYNAMIC' ? 'on' : ''}
              onClick={() => { setMode('DYNAMIC'); if (!amountInvalid) run(() => generate({ mode: 'DYNAMIC' })); }}
            >
              Dynamic QR
            </button>
          </div>
          <label className="fixed-qr-amount">
            Fixed amount (optional, ₹)
            <input
              type="number"
              min="1"
              max="100000"
              step="0.01"
              inputMode="decimal"
              placeholder="Leave blank for any amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          {mode === 'DYNAMIC' && (
            <label className="fixed-qr-amount">
              Expires in
              <select value={expiresInMinutes} onChange={(e) => setExpiresInMinutes(Number(e.target.value))}>
                <option value={5}>5 minutes</option>
                <option value={15}>15 minutes</option>
                <option value={60}>60 minutes</option>
              </select>
            </label>
          )}
          <button
            type="button"
            className="ghost"
            disabled={busy || amountInvalid}
            onClick={() => run(() => generate())}
          >
            {busy ? 'Generating…' : mode === 'DYNAMIC' ? 'Generate one-time QR' : 'Update signed QR'}
          </button>
        </div>
      )}

      {amountInvalid && <small className="error">Enter an amount from ₹1 to ₹1,00,000</small>}
      {error && <small className="error">{error}</small>}

      {src ? <img className="qr" src={src} width="240" height="240" loading="lazy" decoding="async" alt={`QR code for ${displayUpi}`} /> : !error && <p className="muted">Generating signed QR…</p>}

      <p className="muted">
        <b>{displayName}</b> · <span className="mono">{displayUpi}</span>
        {qrData?.amountPaise != null && ` · ${rupees(qrData.amountPaise)} fixed`}
      </p>

      {qrData && (
        <div className="payee-badges center">
          <span className={`badge-pill ${qrData.payeeType === 'MERCHANT' ? 'merchant' : 'person'}`}>{qrData.payeeType}</span>
          {qrData.mcc && <span className="badge-pill">MCC {qrData.mcc}</span>}
          <span className="badge-pill account">{qrData.accountType}</span>
          <span className={`badge-pill ${qrData.mode === 'DYNAMIC' ? 'warn' : 'verified'}`}>
            {qrData.mode === 'DYNAMIC' ? 'One-time' : 'Static'}
          </span>
        </div>
      )}

      {qrData?.tr && (
        <p className="qr-meta mono">
          Ref {qrData.tr}
          {qrData.expiresAt && ` · Expires ${new Date(qrData.expiresAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`}
        </p>
      )}

      {src && (
        <div className="qr-actions">
          <a className="app-link" href={src} download={`${displayUpi}-paysphere-qr.png`}>Download QR</a>
          <button type="button" className="ghost" onClick={copyUri}>{copied ? 'Link copied' : 'Copy UPI link'}</button>
        </div>
      )}
    </div>
  );
}
