import { useState } from 'react';
import { api, useRun, formData } from '../lib/ui.jsx';
import Sheet from '../components/Sheet.jsx';

export default function PinManager({ token, accounts, logout, close }) {
  const [mode, setMode] = useState('change');
  const [success, setSuccess] = useState('');
  const [error, run] = useRun(logout);

  const submit = (e) => {
    const values = formData(e);
    run(async () => {
      setSuccess('');
      if (values.newPin !== values.confirmPin) throw new Error('New PINs do not match');
      const body = { accountId: values.accountId, newPin: values.newPin };
      if (mode === 'change') body.currentPin = values.currentPin;
      else { body.last6 = values.last6; body.expiry = values.expiry; }
      await api(`/upi/pin/${mode}`, { token, body });
      e.target.reset();
      setSuccess(mode === 'change' ? 'UPI PIN changed' : 'UPI PIN reset');
    });
  };

  return <Sheet title="Manage UPI PIN" close={close}>
    <div className="row start">
      <button type="button" className={`chip ${mode === 'change' ? 'on' : ''}`} onClick={() => { setMode('change'); setSuccess(''); }}>Change PIN</button>
      <button type="button" className={`chip ${mode === 'reset' ? 'on' : ''}`} onClick={() => { setMode('reset'); setSuccess(''); }}>Forgot PIN</button>
    </div>
    <form className="stack pin-form" onSubmit={submit}>
      <label>Linked account<select name="accountId" required defaultValue={accounts[0]?.id}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} ···· {a.last4}</option>)}</select></label>
      {mode === 'change' ? <label>Current UPI PIN<input name="currentPin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="6-digit PIN" required /></label> : <>
        <p className="muted">Verify this linked account with its demo debit card.</p>
        <label>Card last 6 digits<input name="last6" inputMode="numeric" pattern="\d{6}" placeholder="Last 6 digits" required /></label>
        <label>Card expiry<input name="expiry" pattern="\d{2}/\d{2}" placeholder="MM/YY" required /></label>
      </>}
      <label>New UPI PIN<input name="newPin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="Set a 6-digit PIN" required /></label>
      <label>Confirm new PIN<input name="confirmPin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="Enter it again" required /></label>
      {error && <p className="error">{error}</p>}
      {success && <p className="notice">{success}</p>}
      <button disabled={!accounts.length}>Save PIN</button>
    </form>
  </Sheet>;
}
