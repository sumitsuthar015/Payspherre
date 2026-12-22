import { useState } from 'react';
import { api, useRun } from '../lib/ui.jsx';
import PinInput from '../components/PinInput.jsx';
import Icon from '../components/Icon.jsx';
import { Logo } from '../components/Shell.jsx';

// Sets the 4-digit app PIN. With "onLater" it is shown as a full page right after login.
export default function SetAppPin({ token, logout, onDone, onLater }) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, run] = useRun(logout);
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      if (pin !== again) throw new Error('The two PINs do not match');
      onDone((await api('/upi/app-pin/set', { token, body: { pin } })).lockToken);
    });
  };
  const form = (
    <form className="stack" onSubmit={submit}>
      <PinInput label="New 4-digit PIN" value={pin} onChange={setPin} autoFocus />
      <PinInput label="Confirm PIN" value={again} onChange={setAgain} />
      {error && <p className="error">{error}</p>}
      <button disabled={pin.length !== 4 || again.length !== 4}>Set app PIN</button>
      {onLater && <button type="button" className="ghost" onClick={onLater}>Set it later</button>}
    </form>
  );
  if (!onLater) return form;
  return (
    <>
      <div className="top"><b className="brand"><Logo /></b></div>
      <div className="body lock-screen">
        <div className="mark ok"><Icon name="lock" /></div>
        <h2>Protect your app</h2>
        <p className="muted">Set a 4-digit PIN. It will be asked whenever the app opens, so nobody else can see your details. You can also do this later in Profile.</p>
        {form}
      </div>
    </>
  );
}
