import { useState } from 'react';
import { api, useRun } from '../lib/ui.jsx';
import { Cat } from '../components/Mascots.jsx';
import PinInput from '../components/PinInput.jsx';

// Shown whenever the app opens on a phone that is already signed in and has an app PIN
export default function LockScreen({ lockToken, onUnlock, onForgot, onSignOut }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun();

  const unlock = (value) => run(async () => {
    setBusy(true);
    try {
      onUnlock((await api('/upi/app-pin/unlock', { token: lockToken, body: { pin: value } })).token);
    } catch (e) {
      setPin('');
      // "Wrong app PIN" is only a wrong guess; any other 401 means this phone must sign in again
      if (e.status === 401 && e.message !== 'Wrong app PIN') onSignOut();
      throw e;
    } finally { setBusy(false); }
  });

  const change = (value) => {
    setPin(value);
    if (value.length === 4 && !busy) unlock(value);
  };

  return (
    <>
      <div className="top"><b className="brand"><i>◎</i>PaySphere</b></div>
      <div className="body lock-screen">
        <div className="lock-pet"><Cat size={92} /></div>
        <h2>Enter your app PIN</h2>
        <p className="muted">PaySphere is locked. Enter your 4-digit PIN to open it.</p>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (pin.length === 4) unlock(pin); }}>
          <PinInput value={pin} onChange={change} autoFocus />
          {error && <p className="error">{error}</p>}
          <button disabled={busy || pin.length !== 4}>Unlock</button>
        </form>
        <button type="button" className="ghost" onClick={onForgot}>Forgot PIN? Log in with email OTP</button>
        <button type="button" className="ghost" onClick={onSignOut}>Log out</button>
      </div>
    </>
  );
}
