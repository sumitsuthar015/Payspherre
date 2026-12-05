import { useState } from 'react';
import Icon from './Icon.jsx';
import Sheet from './Sheet.jsx';
import MyQr from './MyQr.jsx';
import { initialsOf } from './Home.jsx';

export default function Profile({ me, accounts, onAdd, onBalance, onPrimary, onStatement, logout }) {
  const [open, setOpen] = useState(null); // which panel is showing
  const [account, setAccount] = useState(null);
  const close = () => { setOpen(null); setAccount(null); };

  const menu = [
    ['pin', 'Manage UPI PIN', onAdd],
    ['repeat', 'AutoPay mandates (0 active)', () => setOpen('autopay')],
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

      <div className="heading"><h2>Bank accounts</h2><button onClick={onAdd}>+ Add bank</button></div>
      <div className="list">
        {accounts.map((a, i) => (
          <button key={a.id} onClick={() => setAccount(a)}>
            <i className={i === 0 ? 'bubble' : 'bubble plain'}><Icon name="bank" /></i>
            <span><b>{a.bankName} •••• {a.last4}</b><small>{i === 0 ? 'Primary UPI account' : 'Savings account'}</small></span>
            {i === 0 ? <em>Primary</em> : <Icon name="next" />}
          </button>
        ))}
      </div>

      <div className="heading"><h2>UPI &amp; security</h2></div>
      <div className="list menu">
        {menu.map(([icon, label, action]) => (
          <button key={icon} onClick={action}><Icon name={icon} /><span>{label}</span><Icon name="next" /></button>
        ))}
      </div>

      {account && (
        <Sheet title={`${account.bankName} •••• ${account.last4}`} close={close}>
          <button onClick={() => { onBalance(account); close(); }}>Check balance</button>
          <button onClick={() => { onStatement(account); close(); }}>Bank statement</button>
          {account.id !== accounts[0].id && <button onClick={() => { onPrimary(account.id); close(); }}>Make primary</button>}
        </Sheet>
      )}
      {open === 'qr' && <Sheet title="Receive money" close={close}><MyQr upiId={me.upiId} name={me.name} /></Sheet>}
      {open === 'autopay' && <Sheet title="AutoPay mandates" close={close}><p className="muted">AutoPay is not available in this demo yet.</p></Sheet>}
      {open === 'limit' && <Sheet title="Daily limit" close={close}><p>You can send up to ₹1,00,000 each day, including bills.</p></Sheet>}
      {open === 'help' && (
        <Sheet title="Help & support" close={close}>
          <p className="muted">PaySphere is a demo. All banks, money and billers are fake.</p>
          <p className="muted">Forgot your PIN? Use Manage UPI PIN with your card details.</p>
          <a className="app-link plain" href="/">Go to demo bank</a>
          <button onClick={logout}>Log out</button>
        </Sheet>
      )}
    </div>
  );
}
