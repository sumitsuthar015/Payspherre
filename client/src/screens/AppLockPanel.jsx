import { useState } from 'react';
import { api, useRun } from '../lib/ui.jsx';
import Sheet from '../components/Sheet.jsx';
import PinInput from '../components/PinInput.jsx';
import SetAppPin from './SetAppPin.jsx';

// Manage the app PIN from Profile: set, change, remove, or lock the app right now
export default function AppLockPanel({ token, pinSet, logout, onPinSet, onPinRemoved, onLockNow, close }) {
  const [mode, setMode] = useState(null); // change | remove
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [again, setAgain] = useState('');
  const [done, setDone] = useState('');
  const [error, run] = useRun(); // a wrong PIN is a 401 here, so it must not log the person out

  const back = () => { setMode(null); setOldPin(''); setNewPin(''); setAgain(''); };
  const change = (e) => {
    e.preventDefault();
    run(async () => {
      if (newPin !== again) throw new Error('The two new PINs do not match');
      onPinSet((await api('/upi/app-pin/change', { token, body: { oldPin, newPin } })).lockToken);
      back(); setDone('App PIN changed');
    });
  };
  const remove = (e) => {
    e.preventDefault();
    run(async () => {
      await api('/upi/app-pin/remove', { token, body: { pin: oldPin } });
      onPinRemoved(); back(); setDone('App PIN removed. Anyone who opens this app will see your details.');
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
        <button className="ghost" onClick={() => { setDone(''); setMode('change'); }}>Change PIN</button>
        <button className="ghost" onClick={() => { setDone(''); setMode('remove'); }}>Remove PIN</button>
      </div>}
      {pinSet && mode === 'change' && <form className="stack" onSubmit={change}>
        <PinInput label="Current PIN" value={oldPin} onChange={setOldPin} autoFocus />
        <PinInput label="New 4-digit PIN" value={newPin} onChange={setNewPin} />
        <PinInput label="Confirm new PIN" value={again} onChange={setAgain} />
        {error && <p className="error">{error}</p>}
        <button disabled={oldPin.length !== 4 || newPin.length !== 4 || again.length !== 4}>Save new PIN</button>
        <button type="button" className="ghost" onClick={back}>Back</button>
      </form>}
      {pinSet && mode === 'remove' && <form className="stack" onSubmit={remove}>
        <p className="muted">Enter your PIN to turn app lock off.</p>
        <PinInput label="Current PIN" value={oldPin} onChange={setOldPin} autoFocus />
        {error && <p className="error">{error}</p>}
        <button disabled={oldPin.length !== 4}>Remove PIN</button>
        <button type="button" className="ghost" onClick={back}>Back</button>
      </form>}
    </Sheet>
  );
}
