import { useState } from 'react';
import { api, useRun, formData } from '../lib/ui.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';

export default function PinManager({ token, accounts, logout, close }) {
  const [mode, setMode] = useState('change');
  const [accountId, setAccountId] = useState(accounts[0]?.id || '');
  const [cardDetails, setCardDetails] = useState(null); // reset mode: { last6, expiry }
  const [step, setStep] = useState(null); // null (form) | 'current' | 'new' | 'confirm'
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pin, setPin] = useState('');
  const [localError, setLocalError] = useState('');
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, run] = useRun(logout);

  const resetFlow = (nextMode = mode) => {
    setMode(nextMode);
    setCardDetails(null);
    setStep(null);
    setCurrentPin('');
    setNewPin('');
    setPin('');
    setLocalError('');
  };

  const start = (e) => {
    const values = formData(e);
    setSuccess('');
    setLocalError('');
    setAccountId(values.accountId);
    if (mode === 'change') {
      setStep('current');
      setPin('');
    } else {
      setCardDetails({ last6: values.last6, expiry: values.expiry });
      setStep('new');
      setPin('');
    }
  };

  const handlePin = (entered) => {
    setLocalError('');
    if (step === 'current') {
      setCurrentPin(entered);
      setPin('');
      setStep('new');
      return;
    }
    if (step === 'new') {
      setNewPin(entered);
      setPin('');
      setStep('confirm');
      return;
    }
    if (entered !== newPin) {
      setLocalError('New PINs do not match.');
      setNewPin('');
      setPin('');
      setStep('new');
      return;
    }
    run(async () => {
      setBusy(true);
      try {
        const body = { accountId, newPin: entered };
        if (mode === 'change') body.currentPin = currentPin;
        else { body.last6 = cardDetails.last6; body.expiry = cardDetails.expiry; }
        await api(`/upi/pin/${mode}`, { token, body });
        resetFlow(mode);
        setSuccess(mode === 'change' ? 'UPI PIN changed' : 'UPI PIN reset');
      } catch (e) {
        setPin('');
        if (mode === 'change' && /pin/i.test(e.message)) {
          setCurrentPin(''); setNewPin(''); setStep('current');
        }
        throw e;
      } finally { setBusy(false); }
    });
  };

  const acct = accounts.find((a) => a.id === accountId);
  const stepMeta = mode === 'change'
    ? `Step ${step === 'current' ? 1 : step === 'new' ? 2 : 3} of 3`
    : `Step ${step === 'new' ? 1 : 2} of 2`;

  return <Sheet title="Manage UPI PIN" close={close}>
    {!step && (
      <div className="row start">
        <button type="button" className={`chip ${mode === 'change' ? 'on' : ''}`} onClick={() => { resetFlow('change'); setSuccess(''); }}>Change PIN</button>
        <button type="button" className={`chip ${mode === 'reset' ? 'on' : ''}`} onClick={() => { resetFlow('reset'); setSuccess(''); }}>Forgot PIN</button>
      </div>
    )}
    {!step ? (
      <form className="stack pin-form" onSubmit={start}>
        <label>Linked account<select name="accountId" required value={accountId} onChange={(e) => setAccountId(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}</select></label>
        {mode === 'reset' && <>
          <p className="muted">Verify this linked account with its demo debit card.</p>
          <label>Card last 6 digits<input name="last6" type="tel" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" placeholder="Last 6 digits" required /></label>
          <label>Card expiry<input name="expiry" pattern="\d{2}/\d{2}" placeholder="MM/YY" required /></label>
        </>}
        {error && <p className="error">{error}</p>}
        {success && <p className="notice">{success}</p>}
        <button disabled={!accounts.length}>Continue to UPI PIN</button>
      </form>
    ) : (
      <PinPad
        key={`${mode}-${step}`}
        compact
        length={6}
        value={pin}
        onChange={(v) => { setLocalError(''); setPin(v); }}
        onSubmit={handlePin}
        meta={acct ? `${acct.bankName} ···· ${acct.last4} · ${stepMeta}` : stepMeta}
        title={step === 'current' ? 'Current UPI PIN' : step === 'new' ? 'New 6-digit UPI PIN' : 'Confirm new UPI PIN'}
        subtitle={step === 'current' ? 'Enter your existing UPI PIN.' : step === 'new' ? 'Choose a new 6-digit UPI PIN.' : 'Enter the new UPI PIN again.'}
        error={localError || error}
        busy={busy}
        extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={() => resetFlow(mode)}>Back</button></div>}
      />
    )}
  </Sheet>;
}
