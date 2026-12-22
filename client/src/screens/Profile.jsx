import { useCallback, useEffect, useState } from 'react';
import Icon from '../components/Icon.jsx';
import Sheet from '../components/Sheet.jsx';
import MyQr from './MyQr.jsx';
import { initialsOf } from './Home.jsx';
import { api, useRun } from '../lib/ui.jsx';
import AutoPay from './AutoPay.jsx';
import PinManager from './PinManager.jsx';
import ScheduledPayments from './ScheduledPayments.jsx';
import { AppSettings } from '../lib/settings.jsx';
import AppLockPanel from './AppLockPanel.jsx';

export default function Profile({ me, accounts, onAdd, onBalance, onPrimary, onStatement, logout, token, signOut, lockApp, pinOn, onPinSet, onPinRemoved, section }) {
  const [open, setOpen] = useState(null); // which panel is showing
  const [account, setAccount] = useState(null);
  const [activeMandates, setActiveMandates] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(section === 'settings');
  const [logoutError, runLogout] = useRun(logout);
  const updateMandateCount = useCallback((count) => setActiveMandates(count), []);
  const close = () => { setOpen(null); setAccount(null); };
  useEffect(() => {
    api('/upi/mandates', { token }).then((rows) => setActiveMandates(rows.filter((m) => m.status === 'active').length)).catch(() => {});
  }, [token]);

  const menu = [
    ['lock', `App lock PIN (${pinOn ? 'on' : 'off'})`, () => setOpen('applock')],
    ['pin', 'Manage UPI PIN', () => setOpen('pin')],
    ['repeat', `AutoPay mandates (${activeMandates} active)`, () => setOpen('autopay')],
    ['calendar', 'Scheduled payments', () => setOpen('scheduled')],
    ['shield', 'Daily limit • ₹1,00,000', () => setOpen('limit')],
    ['help', 'Help & support', () => setOpen('help')],
  ];

  return (
    <div className="profile">
      <div className="who">
        <span className="avatar large">{initialsOf(me.name)}</span>
        <div>
          <h2>{me.name}</h2>
          <p className="mono">{me.upiId}</p>
          <p>+91 {me.mobile.slice(0, 5)} {me.mobile.slice(5)}</p>
        </div>
        <button className="qr-button" aria-label="My QR code" onClick={() => setOpen('qr')}><Icon name="qr" /></button>
      </div>

      {section !== 'settings' && <><div className="heading"><h2>Bank accounts</h2><button onClick={onAdd}>+ Add bank</button></div>
      <div className="list">
        {accounts.map((a, i) => (
          <button key={a.id} onClick={() => setAccount(a)}>
            <i className={i === 0 ? 'bubble' : 'bubble plain'}><Icon name="bank" /></i>
            <span><b>{a.bankName} •••• {a.last4}</b><small>{i === 0 ? 'Primary UPI account' : 'Savings account'}</small></span>
            {i === 0 ? <em>Primary</em> : <Icon name="next" />}
          </button>
        ))}
      </div>

      </>}
      {section !== 'accounts' && <>
      <div className="heading"><h2>UPI &amp; security</h2></div>
      <div className="list menu">
        <button aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}><Icon name="sliders" /><span>App settings</span><Icon name="next" /></button>
        {menu.map(([icon, label, action]) => (
          <button key={icon} onClick={action}><Icon name={icon} /><span>{label}</span><Icon name="next" /></button>
        ))}
      </div>
      {settingsOpen && <><AppSettings /><div className="list menu"><button onClick={() => setOpen('applock')}><Icon name="lock" /><span>App lock PIN • {pinOn ? 'On' : 'Off'}</span><Icon name="next" /></button></div></>}
      </>}
      {open === 'applock' && <AppLockPanel token={token} pinSet={pinOn} logout={logout} close={close} onPinSet={onPinSet} onPinRemoved={onPinRemoved} onLockNow={lockApp} />}

      {account && (
        <Sheet title={`${account.bankName} •••• ${account.last4}`} close={close}>
          <button onClick={() => { onBalance(account); close(); }}>Check balance</button>
          <button onClick={() => { onStatement(account); close(); }}>Bank statement</button>
          {account.id !== accounts[0].id && <button onClick={() => { onPrimary(account.id); close(); }}>Make primary</button>}
        </Sheet>
      )}
      {open === 'qr' && <Sheet title="Receive money" close={close}><MyQr upiId={me.upiId} name={me.name} title={me.merchant ? 'Merchant QR code' : 'My QR code'} /></Sheet>}
      {open === 'autopay' && <AutoPay token={token} accounts={accounts} logout={logout} close={close} onCount={updateMandateCount} />}
      {open === 'pin' && <PinManager token={token} accounts={accounts} logout={logout} close={close} />}
      {open === 'scheduled' && <ScheduledPayments token={token} logout={logout} close={close} />}
      {open === 'limit' && <Sheet title="Daily limit" close={close}><p>You can send up to ₹1,00,000 each day, including bills.</p></Sheet>}
      {open === 'help' && (
        <Sheet title="Help & support" close={close}>
          <p className="muted">PaySphere is a demo. All banks, money and billers are fake.</p>
          <p className="muted">Change your PIN with your current PIN, or reset it by verifying your linked demo debit card in Manage UPI PIN.</p>
          <a className="app-link plain" href="/">Go to demo bank</a>
          <button onClick={signOut}>Log out</button>
          <button className="ghost" onClick={() => runLogout(async () => { await api('/upi/logout-all', { token, body: {} }); signOut(); })}>Log out all devices</button>
          {logoutError && <p className="error">{logoutError}</p>}
        </Sheet>
      )}
    </div>
  );
}
