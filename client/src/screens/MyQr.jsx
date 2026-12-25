import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, rupees, useRun } from '../lib/ui.jsx';
import { parseAmountToRupeesString } from '../lib/qr.js';
import Icon from '../components/Icon.jsx';

const initialsOf = (name = '') => name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';

function amountInputToPaise(raw) {
  const formatted = parseAmountToRupeesString(raw);
  if (!formatted) return null;
  const [whole, frac = '00'] = formatted.split('.');
  return Number(whole) * 100 + Number(frac);
}

export default function MyQr({
  token,
  logout,
  upiId,
  name,
  account = null,
  merchantUpiId = null,
  title = 'My QR code',
  fullScreen = false,
  onScan,
  close,
}) {
  const [mode, setMode] = useState('STATIC');
  const [amount, setAmount] = useState('');
  const [expiresInMinutes, setExpiresInMinutes] = useState(15);
  const [qrData, setQrData] = useState(null);
  const [src, setSrc] = useState('');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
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
    setCopiedLink(false);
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
      // High ECC ('H') ensures the QR remains scannable with the centered PaySphere badge
      setSrc(await QRCode.toDataURL(issued.uri, {
        width: 520,
        margin: 1,
        errorCorrectionLevel: 'H',
        color: { dark: '#0f172a', light: '#ffffff' },
      }));
    } finally {
      setBusy(false);
    }
  }, [token, merchantUpiId, mode, parsedPaise, expiresInMinutes]);

  useEffect(() => {
    run(() => generate({ mode: 'STATIC', amountPaise: null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchantUpiId, upiId]);

  const displayName = qrData?.name || name;
  const displayUpi = qrData?.upiId || merchantUpiId || upiId;
  const bankLabel = account?.bankName
    ? `${account.bankName} ${account.last4}`
    : qrData?.bankCode
      ? `${qrData.bankCode} · ${qrData.accountType === 'CURRENT' ? 'Current' : 'Savings'}`
      : 'PaySphere Bank';

  const copyUpiId = async () => {
    if (!displayUpi) return;
    try {
      await navigator.clipboard.writeText(displayUpi);
      setCopiedUpi(true);
      setTimeout(() => setCopiedUpi(false), 1800);
    } catch { /* clipboard blocked */ }
  };

  const copyUri = async () => {
    if (!qrData?.uri) return;
    try {
      await navigator.clipboard.writeText(qrData.uri);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch { /* clipboard blocked */ }
  };

  const downloadQr = () => {
    if (!src) return;
    const link = document.createElement('a');
    link.href = src;
    link.download = `${displayUpi}-paysphere-qr.png`;
    link.click();
  };

  const shareQr = async () => {
    if (!src) return;
    if (typeof navigator?.share === 'function') {
      try {
        const blob = await (await fetch(src)).blob();
        const file = new File([blob], `${displayUpi}-paysphere-qr.png`, { type: 'image/png' });
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ title: `${displayName} · PaySphere QR`, text: `Pay ${displayName} (${displayUpi})`, files: [file] });
          return;
        }
        await navigator.share({ title: `${displayName} · PaySphere QR`, text: `Pay ${displayName} on PaySphere\nUPI ID: ${displayUpi}` });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    downloadQr();
  };

  const qrCard = (
    <div className="gqr-card">
      <div className="gqr-head">
        <span className="gqr-avatar" aria-hidden="true">{initialsOf(displayName)}</span>
        <b className="gqr-name">{displayName}</b>
      </div>

      <div className="gqr-matrix-box">
        {src ? (
          <div className="gqr-matrix-wrap">
            <img
              className="gqr-matrix"
              src={src}
              width="232"
              height="232"
              decoding="async"
              alt={`QR code for ${displayUpi}`}
            />
            <span className="gqr-center-mark" aria-hidden="true">
              <span className="gqr-center-disc">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none">
                  <rect width="24" height="24" rx="7" fill="#2563eb" />
                  <circle cx="12" cy="12" r="5.5" stroke="#fff" strokeWidth="2.2" />
                  <path d="M8.5 15.5 15.5 8.5" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
                </svg>
              </span>
            </span>
          </div>
        ) : !error ? (
          <div className="gqr-loading">Generating QR…</div>
        ) : (
          <div className="gqr-loading error">{error}</div>
        )}
      </div>

      {qrData?.amountPaise != null && (
        <div className="gqr-fixed-pill">
          {rupees(qrData.amountPaise)} fixed
          {qrData.mode === 'DYNAMIC' && qrData.expiresAt
            ? ` · Expires ${new Date(qrData.expiresAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
            : ''}
        </div>
      )}

      <p className="gqr-caption">Scan to pay with PaySphere</p>

      <div className="gqr-bank-row">
        <i className="gqr-bank-icon" aria-hidden="true"><Icon name="bank" /></i>
        <b>{bankLabel}</b>
      </div>

      <div className="gqr-upi-row">
        <span className="gqr-upi-text">UPI ID: <span className="mono">{displayUpi}</span></span>
        <button
          type="button"
          className="gqr-copy-btn"
          aria-label={copiedUpi ? 'UPI ID copied' : 'Copy UPI ID'}
          title={copiedUpi ? 'Copied' : 'Copy UPI ID'}
          onClick={copyUpiId}
        >
          {copiedUpi ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5 9.5 17 19 7.5" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          )}
        </button>
      </div>

      {!merchantUpiId && showOptions && (
        <div className="gqr-options">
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
          {amountInvalid && <small className="error">Enter an amount from ₹1 to ₹1,00,000</small>}
        </div>
      )}

      {qrData && showOptions && (
        <div className="payee-badges center">
          <span className={`badge-pill ${qrData.payeeType === 'MERCHANT' ? 'merchant' : 'person'}`}>{qrData.payeeType}</span>
          {qrData.mcc && <span className="badge-pill">MCC {qrData.mcc}</span>}
          <span className="badge-pill account">{qrData.accountType}</span>
          <span className={`badge-pill ${qrData.mode === 'DYNAMIC' ? 'warn' : 'verified'}`}>
            {qrData.mode === 'DYNAMIC' ? 'One-time' : 'Static'}
          </span>
        </div>
      )}
    </div>
  );

  if (!fullScreen) {
    return (
      <div className="gqr-sheet-wrap">
        {qrCard}
        {src && (
          <div className="gqr-sheet-actions">
            {!merchantUpiId && (
              <button type="button" className="ghost sm-btn" onClick={() => setShowOptions((v) => !v)}>
                {showOptions ? 'Hide options' : 'Set amount / mode'}
              </button>
            )}
            <button type="button" className="ghost sm-btn" onClick={downloadQr}>Download</button>
            <button type="button" className="sm-btn" onClick={shareQr}>Share QR</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="gqr-screen" onClick={() => { if (menuOpen) setMenuOpen(false); }}>
      <header className="gqr-topbar">
        <button type="button" className="rcp-icon-btn" aria-label="Back" onClick={close}>
          <Icon name="back" />
        </button>
        <div className="gqr-topbar-right">
          <button type="button" className="rcp-icon-btn" aria-label="Download QR code" disabled={!src} onClick={downloadQr}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3v12" />
              <path d="m7 10 5 5 5-5" />
              <path d="M5 20h14" />
            </svg>
          </button>
          <div className="rcp-menu-wrap" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="rcp-icon-btn"
              aria-label="More QR options"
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
                {!merchantUpiId && (
                  <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setShowOptions((v) => !v); }}>
                    {showOptions ? 'Hide QR options' : 'Set amount / dynamic QR'}
                  </button>
                )}
                <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); copyUri(); }}>
                  {copiedLink ? 'UPI link copied' : 'Copy UPI link'}
                </button>
                <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); downloadQr(); }}>
                  Download QR image
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="gqr-scroll">
        {qrCard}
      </div>

      <footer className="gqr-footer">
        <div className="gqr-footer-pills">
          {onScan && (
            <button type="button" className="gqr-pill outline" onClick={onScan}>
              <Icon name="scan" />
              <span>Open scanner</span>
            </button>
          )}
          <button type="button" className="gqr-pill primary" disabled={!src} onClick={shareQr}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <path d="m8.6 13.5 6.8 4" />
              <path d="m15.4 6.5-6.8 4" />
            </svg>
            <span>Share QR code</span>
          </button>
        </div>
        <small className="gqr-powered">PaySphere · Test only</small>
      </footer>
    </div>
  );
}
