import { useState } from 'react';
import { api, useRun } from '../lib/ui.jsx';
import PinPad from '../components/PinPad.jsx';
import { Logo } from '../components/Shell.jsx';

// Sets the 4-digit app PIN in two steps using the shared PinPad.
// With "onLater" it renders as a full page right after login; without it, compact inside a sheet.
export default function SetAppPin({ token, logout, onDone, onLater }) {
  const [step, setStep] = useState(1); // 1: enter new, 2: confirm
  const [firstPin, setFirstPin] = useState('');
  const [pin, setPin] = useState('');
  const [localError, setLocalError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);

  const handleSubmit = (entered) => {
    setLocalError('');
    if (step === 1) {
      setFirstPin(entered);
      setPin('');
      setStep(2);
      return;
    }
    if (entered !== firstPin) {
      setLocalError('The two PINs do not match. Try again.');
      setFirstPin('');
      setPin('');
      setStep(1);
      return;
    }
    run(async () => {
      setBusy(true);
      try {
        onDone((await api('/upi/app-pin/set', { token, body: { pin: entered } })).lockToken);
      } catch (e) {
        setPin('');
        throw e;
      } finally {
        setBusy(false);
      }
    });
  };

  const pad = (
    <PinPad
      key={step}
      length={4}
      value={pin}
      onChange={(v) => { setLocalError(''); setPin(v); }}
      onSubmit={handleSubmit}
      compact={!onLater}
      meta={step === 1 ? 'Step 1 of 2' : 'Step 2 of 2'}
      title={step === 1 ? 'Set a 4-digit app PIN' : 'Confirm your app PIN'}
      subtitle={step === 1 ? 'Asked whenever PaySphere opens so nobody else can view your details.' : 'Enter the same 4-digit PIN again.'}
      error={localError || error}
      busy={busy}
      extra={(
        <div className="pinpad-links">
          {step === 2 && (
            <button type="button" className="ghost" disabled={busy} onClick={() => { setStep(1); setFirstPin(''); setPin(''); setLocalError(''); }}>
              Start over
            </button>
          )}
          {onLater && (
            <button type="button" className="ghost" disabled={busy} onClick={onLater}>
              Set it later
            </button>
          )}
        </div>
      )}
    />
  );

  if (!onLater) return pad;

  return (
    <div className="pay-screen">
      <div className="top"><b className="brand"><Logo /></b></div>
      <div className="body">
        <div className="pinpad-screen">{pad}</div>
      </div>
    </div>
  );
}
