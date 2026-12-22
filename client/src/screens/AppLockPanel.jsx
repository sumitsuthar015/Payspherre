import { useState } from 'react';
import { api, useRun } from '../lib/ui.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';
import SetAppPin from './SetAppPin.jsx';

// Manage the app PIN from Profile: set, change, remove, or lock the app right now
export default function AppLockPanel({ token, pinSet, logout, onPinSet, onPinRemoved, onLockNow, close }) {
  const [mode, setMode] = useState(null); // change | remove
  const [step, setStep] = useState(0); // change: 0=old, 1=new, 2=confirm; remove: 0=old
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pin, setPin] = useState('');
  const [localError, setLocalError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [error, run] = useRun(); // a wrong PIN is a 401 here, so it must not log the person out

  const back = () => { setMode(null); setStep(0); setOldPin(''); setNewPin(''); setPin(''); setLocalError(''); };

  const handleChangeStep = (entered) => {
    setLocalError('');
    if (step === 0) {
      setOldPin(entered); setPin(''); setStep(1);
    } else if (step === 1) {
      setNewPin(entered); setPin(''); setStep(2);
    } else {
      if (entered !== newPin) {
        setLocalError('The two new PINs do not match.');
        setNewPin(''); setPin(''); setStep(1);
        return;
      }
      run(async () => {
        setBusy(true);
        try {
          onPinSet((await api('/upi/app-pin/change', { token, body: { oldPin, newPin: entered } })).lockToken);
          back(); setDone('App PIN changed');
        } catch (e) {
          setPin('');
          if (e.status === 401) { setOldPin(''); setNewPin(''); setStep(0); }
          throw e;
        } finally { setBusy(false); }
      });
    }
  };

  const handleRemove = (entered) => {
    setLocalError('');
    run(async () => {
      setBusy(true);
      try {
        await api('/upi/app-pin/remove', { token, body: { pin: entered } });
        onPinRemoved(); back(); setDone('App PIN removed. Anyone who opens this app will see your details.');
      } catch (e) {
        setPin('');
        throw e;
      } finally { setBusy(false); }
    });
  };

  return (
    <Sheet title="App lock PIN" close={close}>
      {done && <p className="notice">{done}</p>}
      {!pinSet && <>
        <p className="muted">Not set. Set a 4-digit PIN so the app asks for it every time it opens.</p>
        <SetAppPin token={token} logout={logout} onDone={(lockToken) => { onPinSet(lockToken); setDone('App PIN set'); }} />
      </>}
      {pinSet && !mode && <div className="stack">
        <p className="muted">App lock is <b>on</b>. The app asks for your PIN when it opens, after 3 minutes without use, and when it was in the background.</p>
        <button onClick={() => { setDone(''); onLockNow(); }}>Lock app now</button>
        <button className="ghost" onClick={() => { setDone(''); setMode('change'); setStep(0); setPin(''); }}>Change PIN</button>
        <button className="ghost" onClick={() => { setDone(''); setMode('remove'); setStep(0); setPin(''); }}>Remove PIN</button>
      </div>}
      {pinSet && mode === 'change' && (
        <PinPad
          key={`chg-${step}`}
          compact
          length={4}
          value={pin}
          onChange={(v) => { setLocalError(''); setPin(v); }}
          onSubmit={handleChangeStep}
          meta={`Step ${step + 1} of 3`}
          title={step === 0 ? 'Current app PIN' : step === 1 ? 'New 4-digit PIN' : 'Confirm new PIN'}
          subtitle={step === 0 ? 'Enter your current 4-digit app PIN.' : step === 1 ? 'Choose a new 4-digit PIN.' : 'Enter the new PIN again.'}
          error={localError || error}
          busy={busy}
          extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={back}>Back</button></div>}
        />
      )}
      {pinSet && mode === 'remove' && (
        <PinPad
          key="rem"
          compact
          length={4}
          value={pin}
          onChange={(v) => { setLocalError(''); setPin(v); }}
          onSubmit={handleRemove}
          meta="Turn off app lock"
          title="Current app PIN"
          subtitle="Enter your 4-digit PIN to remove app lock."
          error={localError || error}
          busy={busy}
          extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={back}>Back</button></div>}
        />
      )}
    </Sheet>
  );
}
