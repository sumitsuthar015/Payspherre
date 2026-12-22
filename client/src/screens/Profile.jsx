import { useCallback, useEffect, useState } from 'react';
import Icon from '../components/Icon.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';
import MyQr from './MyQr.jsx';
import { initialsOf } from './Home.jsx';
import { api, rupees, useRun } from '../lib/ui.jsx';
import { APP_BUILD_ID, checkForUpdatesNow, promptInstall, subscribeInstallState } from '../lib/pwa.js';
import AutoPay from './AutoPay.jsx';
import PinManager from './PinManager.jsx';
import ScheduledPayments from './ScheduledPayments.jsx';
import { AppSettings } from '../lib/settings.jsx';
import AppLockPanel from './AppLockPanel.jsx';

function DisputesSheet({ token, accounts, logout, onRefresh, close }) {
  const [rows, setRows] = useState([]);
  const [consenting, setConsenting] = useState(null); // { ticket, accountId }
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, run] = useRun(logout);

  const load = useCallback(async () => setRows(await api('/upi/disputes', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const answer = (ticketId, action, extra = {}) => run(async () => {
    setBusy(true);
    setMsg('');
    try {
      const res = await api(`/upi/disputes/${encodeURIComponent(ticketId)}/consent`, {
        token, body: { action, ...extra },
      });
      setConsenting(null);
      setPin('');
      setMsg(action === 'approve' ? `Returned (${res.returnTxnId}).` : 'Return request declined. No money moved.');
      await load();
      onRefresh?.();
    } catch (e) {
      if (action === 'approve') setPin('');
      throw e;
    } finally { setBusy(false); }
  });

  return (
    <Sheet title="Disputes & tickets" close={close}>
      {consenting ? (
        <PinPad
          compact
          length={6}
          value={pin}
          onChange={setPin}
          onSubmit={(entered) => answer(consenting.ticket.ticketId, 'approve', { accountId: consenting.accountId, pin: entered })}
          meta="Return consent"
          amount={rupees(consenting.ticket.amountPaise)}
          title="Enter UPI PIN to return"
          subtitle={`Approving ${consenting.ticket.ticketId} sends money back to ${consenting.ticket.raisedByName}.`}
          error={error}
          busy={busy}
          extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={() => { setConsenting(null); setPin(''); }}>Back</button></div>}
        />
      ) : (
        <div className="stack">
          {msg && <p className="notice">{msg}</p>}
          {error && <p className="error">{error}</p>}
          {rows.length === 0 ? <p className="muted">No disputes or complaint tickets yet. Open any payment receipt in Activity to raise one.</p> : (
            <div className="ticket-list">
              {rows.map((d) => (
                <div className="ticket-item" key={d.ticketId}>
                  <div className="row">
                    <b className="mono">{d.ticketId}</b>
                    <span className={`badge-pill ${d.status === 'RETURNED' || d.status === 'RESOLVED' ? 'verified' : d.status === 'REJECTED' ? 'warn' : 'person'}`}>{d.status}</span>
                  </div>
                  <p><b>{d.type.replaceAll('_', ' ')}</b> · {rupees(d.amountPaise)}</p>
                  <small className="muted">{d.raisedByMe ? `Against ${d.txnId}` : `From ${d.raisedByName} (${d.txnId})`}</small>
                  <small>{d.reason}</small>
                  {d.returnTxnId && <small className="mono muted">Return Txn: {d.returnTxnId}</small>}
                  {!d.raisedByMe && d.type === 'WRONG_RECIPIENT' && d.status === 'AWAITING_CONSENT' && (
                    <div className="row start" style={{ marginTop: 6 }}>
                      <button type="button" className="chip on" onClick={() => { setPin(''); setConsenting({ ticket: d, accountId: accounts[0]?.id }); }}>Approve &amp; return</button>
                      <button type="button" className="chip" disabled={busy} onClick={() => answer(d.ticketId, 'decline')}>Decline</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function BlockedSheet({ token, logout, close }) {
  const [rows, setRows] = useState([]);
  const [error, run] = useRun(logout);
  const load = useCallback(async () => setRows(await api('/upi/blocked', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const unblock = (upiId) => run(async () => {
    await api(`/upi/block/${encodeURIComponent(upiId)}`, { token, method: 'DELETE' });
    await load();
  });

  return (
    <Sheet title="Blocked payees" close={close}>
      {error && <p className="error">{error}</p>}
      {rows.length === 0 ? <p className="muted">No blocked payees.</p> : (
        <div className="ticket-list">
          {rows.map((r) => (
            <div className="ticket-item" key={r.id}>
              <div className="row">
                <span><b>{r.name}</b><small className="mono muted" style={{ display: 'block' }}>{r.upiId}</small></span>
                <button type="button" className="chip" onClick={() => unblock(r.upiId)}>Unblock</button>
              </div>
              {r.reason && <small className="muted">{r.reason}</small>}
            </div>
          ))}
        </div>
      )}
    </Sheet>
  );
}

export default function Profile({ me, accounts, onAdd, onBalance, onPrimary, onStatement, onRefresh, logout, token, signOut, lockApp, pinOn, onPinSet, onPinRemoved, section }) {
  const [open, setOpen] = useState(null); // which panel is showing
  const [account, setAccount] = useState(null);
  const [freezing, setFreezing] = useState(null);
  const [freezePin, setFreezePin] = useState('');
  const [freezeBusy, setFreezeBusy] = useState(false);
  const [freezeError, runFreeze] = useRun(logout);
  const [activeMandates, setActiveMandates] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(section === 'settings');
  const [installState, setInstallState] = useState({ canInstall: false, standalone: false, showIosHint: false });
  const [updateMsg, setUpdateMsg] = useState('');
  const [logoutError, runLogout] = useRun(logout);
  const updateMandateCount = useCallback((count) => setActiveMandates(count), []);
  const close = () => { setOpen(null); setAccount(null); setFreezing(null); setFreezePin(''); };
  useEffect(() => subscribeInstallState(setInstallState), []);
  useEffect(() => {
    api('/upi/mandates', { token }).then((rows) => setActiveMandates(rows.filter((m) => m.status === 'active').length)).catch(() => {});
  }, [token]);

  const checkUpdates = async () => {
    setUpdateMsg('Checking for updates…');
    const res = await checkForUpdatesNow();
    setUpdateMsg(
      res.status === 'updating' ? 'Update found — applying automatically…'
        : res.status === 'up-to-date' ? `You’re on the latest version (${res.currentVersion}).`
          : res.status === 'dev' ? 'Auto-updates run in the production build.'
            : 'Offline — reconnect to check for updates.',
    );
  };

  const confirmFreeze = (enteredPin) => runFreeze(async () => {
    setFreezeBusy(true);
    try {
      await api(`/upi/accounts/${freezing.id}/freeze`, { token, body: { pin: enteredPin } });
      close();
      onRefresh?.();
    } catch (e) {
      setFreezePin('');
      throw e;
    } finally { setFreezeBusy(false); }
  });

  const menu = [
    ['lock', `App lock PIN (${pinOn ? 'on' : 'off'})`, () => setOpen('applock')],
    ['pin', 'Manage UPI PIN', () => setOpen('pin')],
    ['alert', 'Disputes & tickets', () => setOpen('disputes')],
    ['shield', 'Blocked payees', () => setOpen('blocked')],
    ['repeat', `AutoPay mandates (${activeMandates} active)`, () => setOpen('autopay')],
    ['calendar', 'Scheduled payments', () => setOpen('scheduled')],
    ['help', 'Daily limit • ₹1,00,000', () => setOpen('limit')],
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
            <span>
              <b>{a.bankName} •••• {a.last4}</b>
              <small>
                {i === 0 ? 'Primary UPI account · ' : ''}
                {a.accountType === 'CURRENT' ? 'Current account' : 'Savings account'}
                {a.status === 'frozen' ? ' · FROZEN' : ''}
              </small>
            </span>
            {a.status === 'frozen' ? <em className="frozen-tag">Frozen</em> : i === 0 ? <em>Primary</em> : <Icon name="next" />}
          </button>
        ))}
      </div>

      </>}
      {section !== 'accounts' && <>
      <div className="heading"><h2>UPI &amp; security</h2></div>
      <div className="list menu">
        <button aria-expanded={settingsOpen} onClick={() => setSettingsOpen((prev) => !prev)}><Icon name="sliders" /><span>App settings</span><Icon name="next" /></button>
        {menu.map(([icon, label, action], idx) => (
          <button key={`${icon}-${idx}`} onClick={action}><Icon name={icon} /><span>{label}</span><Icon name="next" /></button>
        ))}
      </div>
      {settingsOpen && <><AppSettings /><div className="list menu"><button onClick={() => setOpen('applock')}><Icon name="lock" /><span>App lock PIN • {pinOn ? 'On' : 'Off'}</span><Icon name="next" /></button></div></>}
      </>}
      {open === 'applock' && <AppLockPanel token={token} pinSet={pinOn} logout={logout} close={close} onPinSet={onPinSet} onPinRemoved={onPinRemoved} onLockNow={lockApp} />}
      {open === 'disputes' && <DisputesSheet token={token} accounts={accounts} logout={logout} onRefresh={onRefresh} close={close} />}
      {open === 'blocked' && <BlockedSheet token={token} logout={logout} close={close} />}

      {freezing && (
        <Sheet title={`Freeze ${freezing.bankName} •••• ${freezing.last4}`} close={close}>
          <PinPad
            compact
            length={6}
            value={freezePin}
            onChange={setFreezePin}
            onSubmit={confirmFreeze}
            meta="Emergency freeze"
            title="Enter UPI PIN to freeze"
            subtitle="Stops all payments from this account until bank staff unfreezes it."
            error={freezeError}
            busy={freezeBusy}
            extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={freezeBusy} onClick={() => { setFreezing(null); setFreezePin(''); }}>Cancel</button></div>}
          />
        </Sheet>
      )}

      {account && !freezing && (
        <Sheet title={`${account.bankName} •••• ${account.last4}`} close={close}>
          <button onClick={() => { onBalance(account); close(); }}>Check balance</button>
          <button onClick={() => { onStatement(account); close(); }}>Bank statement</button>
          {account.id !== accounts[0].id && account.status === 'active' && <button onClick={() => { onPrimary(account.id); close(); }}>Make primary</button>}
          {account.status === 'active' && (
            <button className="ghost danger-btn" onClick={() => { setFreezing(account); setFreezePin(''); setAccount(null); }}>
              Freeze this account
            </button>
          )}
          {account.status === 'frozen' && <p className="spoof-alert danger">This account is frozen. Contact demo bank staff to unfreeze.</p>}
        </Sheet>
      )}
      {open === 'qr' && <Sheet title="Receive money" close={close}><MyQr token={token} logout={logout} upiId={me.upiId} name={me.name} title={me.merchant ? 'Merchant QR code' : 'My QR code'} /></Sheet>}
      {open === 'autopay' && <AutoPay token={token} accounts={accounts} logout={logout} close={close} onCount={updateMandateCount} />}
      {open === 'pin' && <PinManager token={token} accounts={accounts} logout={logout} close={close} />}
      {open === 'scheduled' && <ScheduledPayments token={token} logout={logout} close={close} />}
      {open === 'limit' && <Sheet title="Daily limit" close={close}><p>You can send up to ₹1,00,000 each day, including bills.</p></Sheet>}
      {open === 'help' && (
        <Sheet title="Help & support" close={close}>
          <p className="muted">PaySphere is a demo. All banks, money and billers are fake.</p>
          <p className="muted">Change your PIN with your current PIN, or reset it by verifying your linked demo debit card in Manage UPI PIN.</p>
          <p className="muted mono">App build: {APP_BUILD_ID}{installState.standalone ? ' · Installed PWA' : ''}</p>
          {installState.canInstall && (
            <button type="button" onClick={() => promptInstall()}>Install PaySphere app</button>
          )}
          {installState.showIosHint && (
            <p className="notice">To install on iPhone/iPad: tap Share in Safari, then choose Add to Home Screen.</p>
          )}
          <button type="button" className="ghost" onClick={checkUpdates}>Check for updates</button>
          {updateMsg && <p className="notice">{updateMsg}</p>}
          <a className="app-link plain" href="/">Go to demo bank</a>
          <button onClick={signOut}>Log out</button>
          <button className="ghost" onClick={() => runLogout(async () => { await api('/upi/logout-all', { token, body: {} }); signOut(); })}>Log out all devices</button>
          {logoutError && <p className="error">{logoutError}</p>}
        </Sheet>
      )}
    </div>
  );
}
