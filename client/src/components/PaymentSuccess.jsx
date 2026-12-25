import { useEffect } from 'react';
import { rupees } from '../lib/ui.jsx';

const formatFullStamp = (date) => {
  const d = new Date(date || Date.now());
  const datePart = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
  const timePart = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase().replace(/\s+/g, '');
  return `${datePart}, ${timePart}`;
};

// Gentle rising two-tone harmonic chime (matches GPay's calm confirmation feel)
function playSuccessChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 587.33, delay: 0.08, dur: 0.28, gain: 0.07 }, // D5
      { freq: 880.0, delay: 0.2, dur: 0.42, gain: 0.08 },   // A5
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.delay);
      amp.gain.setValueAtTime(0.0001, now + n.delay);
      amp.gain.exponentialRampToValueAtTime(n.gain, now + n.delay + 0.02);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + n.delay + n.dur);
      osc.connect(amp);
      amp.connect(ctx.destination);
      osc.start(now + n.delay);
      osc.stop(now + n.delay + n.dur + 0.04);
    }
    setTimeout(() => ctx.close().catch(() => {}), 900);
  } catch {
    // Audio blocked before user gesture
  }
}

export default function PaymentSuccess({
  amountPaise,
  payeeName,
  upiId = '',
  at,
  riskFlags = [],
  label = 'Paid to',
  autoAdvanceMs = 2800,
  onDone,
  onViewReceipt,
}) {
  useEffect(() => {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) playSuccessChime();
    if (!onViewReceipt || !autoAdvanceMs) return undefined;
    const timer = setTimeout(onViewReceipt, autoAdvanceMs);
    return () => clearTimeout(timer);
  }, [onViewReceipt, autoAdvanceMs]);

  const bankingName = payeeName || 'Verified Payee';

  return (
    <div className="gpay-splash" role="status" aria-live="polite" onClick={() => onViewReceipt?.()}>
      <div className="gpay-splash-body">
        <div className="gpay-splash-hero">
          <div className="gpay-splash-check" aria-hidden="true">
            <span className="gpay-wave w1" />
            <span className="gpay-wave w2" />
            <svg className="gpay-splash-svg" viewBox="0 0 100 100" width="96" height="96">
              <circle cx="50" cy="50" r="46" className="gpay-arc" />
              <circle cx="50" cy="50" r="42" className="gpay-splash-circle" />
              <path d="M32 51.5L44.5 64L69 37.5" className="gpay-splash-tick" />
            </svg>
          </div>
        </div>

        <div className="gpay-splash-info">
          <strong className="gpay-splash-amount">{rupees(amountPaise)}</strong>

          <div className="gpay-splash-payee">
            <span className="gpay-splash-label">{label}</span>
            <b className="gpay-splash-name">{bankingName}</b>
            <span className="gpay-splash-verified">
              <svg className="gpay-splash-shield" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M12 2 4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3Z"
                />
                <path
                  fill="none"
                  stroke="#fff"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="m8.8 12.2 2.2 2.2 4.4-4.6"
                />
              </svg>
              <span>Banking name: {bankingName}</span>
            </span>
            {upiId && <small className="gpay-splash-upi mono">{upiId}</small>}
            <small className="gpay-splash-time">{formatFullStamp(at)}</small>
          </div>

          {riskFlags?.length > 0 && (
            <p className="spoof-alert gpay-splash-flag">
              Flagged for safety review: {riskFlags.join(', ').replaceAll('_', ' ')}.
            </p>
          )}
        </div>
      </div>

      <div className="gpay-splash-actions" onClick={(e) => e.stopPropagation()}>
        {onViewReceipt && (
          <button type="button" className="ghost sm-btn gpay-splash-pill" onClick={onViewReceipt}>
            View receipt
          </button>
        )}
        {onDone && (
          <button type="button" className="gpay-splash-pill primary" onClick={onDone}>
            Done
          </button>
        )}
      </div>
    </div>
  );
}
