import { useState } from 'react';
import { api, useRun } from '../lib/ui.jsx';
import PinPad from '../components/PinPad.jsx';
import { Logo } from '../components/Shell.jsx';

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

  return (
    <div className="pay-screen">
      <div className="top"><b className="brand"><Logo /></b></div>
      <div className="body">
        <div className="pinpad-screen">
          <PinPad
            length={4}
            value={pin}
            onChange={setPin}
            onSubmit={unlock}
            autoSubmit
            meta="App lock"
            title="Enter your app PIN"
            subtitle="PaySphere is locked. Enter your 4-digit PIN to open it."
            error={error}
            busy={busy}
            extra={(
              <div className="pinpad-links">
                <button type="button" className="ghost" onClick={onForgot}>Forgot PIN? Use email OTP</button>
                <button type="button" className="ghost" onClick={onSignOut}>Log out</button>
              </div>
            )}
          />
        </div>
      </div>
    </div>
  );
}
