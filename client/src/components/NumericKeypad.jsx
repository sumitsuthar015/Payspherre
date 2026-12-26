import { useEffect, useRef } from 'react';
import Icon from './Icon.jsx';
import '../styles/numpad.css';

// Visible digit boxes for OTP / verification code entry (no OS keyboard pop-up on mobile)
export function OtpSlots({ length = 6, value = '', busy = false, label = 'Verification code' }) {
  return (
    <div className="nk-slots" role="group" aria-label={label} aria-live="polite" aria-atomic="true">
      {Array.from({ length }, (_, i) => {
        const filled = i < value.length;
        const active = !busy && i === value.length;
        return (
          <span
            key={i}
            className={`nk-slot${filled ? ' filled' : ''}${active ? ' active' : ''}`}
          >
            {filled ? value[i] : ''}
          </span>
        );
      })}
    </div>
  );
}

// Reusable tactile 3x4 on-screen numeric keypad matching PinPad.
// Uses real buttons (no phone QWERTY keyboard popup) while still supporting desktop physical keys.
export default function NumericKeypad({
  value = '',
  onChange,
  onSubmit,
  canSubmit,
  decimal = false,
  maxLength = 12,
  maxDecimals = 2,
  maxValue,
  busy = false,
  compact = false,
  bare = false,
  docked = false,
  footer = null,
  showLock = false,
  ariaLabel = 'Numeric keypad',
}) {
  const valRef = useRef(String(value ?? ''));
  valRef.current = String(value ?? '');

  const commit = (next) => {
    valRef.current = next;
    onChange?.(next);
  };

  const pushChar = (ch) => {
    if (busy) return;
    const curr = valRef.current;
    if (ch === '.') {
      if (!decimal || curr.includes('.')) return;
      const next = curr === '' ? '0.' : `${curr}.`;
      commit(next);
      return;
    }
    if (!/^\d$/.test(ch)) return;
    if (curr.length >= maxLength) return;
    if (decimal && curr.includes('.')) {
      const dec = curr.split('.')[1] || '';
      if (dec.length >= maxDecimals) return;
    }
    // Strip leading zeros for non-decimal amounts (preserve leading zeros for OTP / fixed-length codes)
    const next = decimal && curr === '0' ? ch : curr + ch;
    if (maxValue !== undefined && decimal && Number(next) > maxValue) return;
    if (maxValue !== undefined && !decimal && Number(next) > maxValue) return;
    commit(next);
  };

  const popChar = () => {
    if (busy) return;
    const curr = valRef.current;
    if (!curr.length) return;
    commit(curr.slice(0, -1));
  };

  const ready = canSubmit !== undefined ? Boolean(canSubmit) : valRef.current.length > 0;

  const submit = () => {
    if (busy || !onSubmit || !ready) return;
    onSubmit(valRef.current);
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        pushChar(e.key);
      } else if (e.key === '.' && decimal) {
        e.preventDefault();
        pushChar('.');
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        popChar();
      } else if (e.key === 'Enter' && onSubmit && ready) {
        if (e.target?.closest?.('form[method="dialog"], button.sheet-close, button.sheet-done')) return;
        e.preventDefault();
        submit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const dockCls = `nk-dock${compact ? ' compact' : ''}${bare ? ' bare' : ''}${docked ? ' docked' : ''}`;
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  const backspaceSvg = (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 5H9l-7 7 7 7h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z" />
      <path d="m18 9-6 6M12 9l6 6" />
    </svg>
  );

  return (
    <div className={dockCls} role="group" aria-label={ariaLabel}>
      <div className="nk-grid">
        {digits.map((d) => (
          <button key={d} type="button" className="nk-key" disabled={busy} onClick={() => pushChar(d)}>
            {d}
          </button>
        ))}

        {decimal ? (
          <>
            <button type="button" className="nk-key util" disabled={busy || valRef.current.includes('.')} aria-label="Decimal point" onClick={() => pushChar('.')}>
              .
            </button>
            <button type="button" className="nk-key" disabled={busy} onClick={() => pushChar('0')}>
              0
            </button>
            <button type="button" className="nk-key util" disabled={busy || !valRef.current.length} aria-label="Backspace" onClick={popChar}>
              {backspaceSvg}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="nk-key util" disabled={busy || !valRef.current.length} aria-label="Backspace" onClick={popChar}>
              {backspaceSvg}
            </button>
            <button type="button" className="nk-key" disabled={busy} onClick={() => pushChar('0')}>
              0
            </button>
            <button
              type="button"
              className={`nk-key confirm${ready && onSubmit ? ' ready' : ''}`}
              disabled={busy || !onSubmit || !ready}
              aria-label="Confirm"
              onClick={submit}
            >
              {busy ? <span className="pin-spin" aria-hidden="true" /> : (
                <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 12.5 9.5 17 19 7.5" />
                </svg>
              )}
            </button>
          </>
        )}
      </div>

      {footer && (
        <p className="nk-foot">
          {showLock && <Icon name="lock" />}
          <span>{footer}</span>
        </p>
      )}
    </div>
  );
}
