import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';

// Custom on-screen numeric keypad for 6-digit UPI PIN and 4-digit App Lock PIN.
// Uses button keys (no OS keyboard pop-up on mobile) plus full physical keyboard support on desktop.
export default function PinPad({
  length = 6,
  value,
  onChange,
  onSubmit,
  title,
  subtitle,
  amount,
  meta,
  error,
  busy = false,
  autoSubmit = false,
  compact = false,
  extra = null,
}) {
  const [reveal, setReveal] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;

  const pushDigit = (digit) => {
    const curr = valueRef.current;
    if (busy || curr.length >= length) return;
    const next = (curr + digit).slice(0, length);
    valueRef.current = next;
    onChange(next);
    if (autoSubmit && next.length === length) onSubmit?.(next);
  };

  const popDigit = () => {
    const curr = valueRef.current;
    if (busy || curr.length === 0) return;
    const next = curr.slice(0, -1);
    valueRef.current = next;
    onChange(next);
  };

  const submit = () => {
    const curr = valueRef.current;
    if (busy || curr.length !== length) return;
    onSubmit?.(curr);
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        pushDigit(e.key);
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        popDigit();
      } else if (e.key === 'Enter' && valueRef.current.length === length) {
        if (e.target?.closest?.('form[method="dialog"], button.sheet-close, button.sheet-done, button.pinpad-eye')) return;
        e.preventDefault();
        submit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  return (
    <div
      className={compact ? 'pinpad compact' : 'pinpad'}
      {...(compact && { tabIndex: -1, 'data-dialog-autofocus': '' })}
    >
      <div className="pinpad-top">
        {(meta || amount || title || subtitle) && (
          <div className="pinpad-head">
            {meta && <span className="pinpad-meta">{meta}</span>}
            {amount && <strong className="pinpad-amount">{amount}</strong>}
            {title && <h2 className="pinpad-title">{title}</h2>}
            {subtitle && <p className="pinpad-sub">{subtitle}</p>}
          </div>
        )}

        <div className="pinpad-display" role="group" aria-label={`Enter ${length}-digit PIN`}>
          <div className="pinpad-slots" aria-live="polite" aria-atomic="true">
            {Array.from({ length }, (_, i) => {
              const filled = i < value.length;
              const active = !busy && i === value.length;
              return (
                <span
                  key={i}
                  className={`pin-slot${filled ? ' filled' : ''}${active ? ' active' : ''}`}
                >
                  {filled ? (reveal ? value[i] : <i />) : ''}
                </span>
              );
            })}
          </div>
          <button
            type="button"
            className="pinpad-eye"
            onClick={() => setReveal((r) => !r)}
            aria-label={reveal ? 'Hide PIN' : 'Show PIN'}
            aria-pressed={reveal}
          >
            <Icon name="eye" />
            <span>{reveal ? 'Hide' : 'Show'}</span>
          </button>
        </div>

        {error && <p className="error pinpad-error">{error}</p>}
        {extra && <div className="pinpad-extra">{extra}</div>}
      </div>

      <div className="pinpad-dock">
        <div className="pinpad-grid" role="group" aria-label="PIN keypad">
          {keys.map((d) => (
            <button
              key={d}
              type="button"
              className="pin-key"
              disabled={busy}
              onClick={() => pushDigit(d)}
            >
              {d}
            </button>
          ))}

          <button
            type="button"
            className="pin-key util"
            disabled={busy || value.length === 0}
            aria-label="Backspace"
            onClick={popDigit}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 5H9l-7 7 7 7h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z" />
              <path d="m18 9-6 6M12 9l6 6" />
            </svg>
          </button>

          <button
            type="button"
            className="pin-key"
            disabled={busy}
            onClick={() => pushDigit('0')}
          >
            0
          </button>

          <button
            type="button"
            className={`pin-key confirm${value.length === length ? ' ready' : ''}`}
            disabled={busy || value.length !== length}
            aria-label="Submit PIN"
            onClick={submit}
          >
            {busy ? <span className="pin-spin" aria-hidden="true" /> : (
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12.5 9.5 17 19 7.5" />
              </svg>
            )}
          </button>
        </div>

        <p className="pinpad-foot">
          <Icon name="lock" />
          <span>{length === 4 ? 'Protected by your 4-digit app PIN' : 'Secured by your 6-digit UPI PIN'}</span>
        </p>
      </div>
    </div>
  );
}
