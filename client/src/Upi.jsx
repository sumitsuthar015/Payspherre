import { useCallback, useEffect, useRef, useState } from 'react';
import { api, rupees, useRun, formData } from './ui.jsx';
import './upi.css';
import Pay from './Pay.jsx';
import Bill from './Bill.jsx';
import Bills from './Bills.jsx';
import SendMoney from './SendMoney.jsx';
import Transfer from './Transfer.jsx';
import Chat from './Chat.jsx';
import Statement from './Statement.jsx';
import Rewards from './Rewards.jsx';
import Scan from './Scan.jsx';
import Profile from './Profile.jsx';
import History from './History.jsx';
import Home, { initialsOf } from './Home.jsx';
import Icon from './Icon.jsx';
import Sheet from './Sheet.jsx';
import Money from './Money.jsx';
import { useSettings } from './settings.jsx';

export default function Upi() {
  const [token, setToken] = useState(sessionStorage.getItem('upi'));
  const save = useCallback((t) => {
    t ? sessionStorage.setItem('upi', t) : sessionStorage.removeItem('upi');
    setToken(t);
  }, []);
  const logout = useCallback(() => save(null), [save]);
  return <div className="phone">{token ? <App token={token} logout={logout} /> : <Login onToken={save} />}</div>;
}

function Brand({ initials, notifications = [], onNotifications, onProfile }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="top">
      <b className="brand"><i>◎</i>PaySphere</b>
      {initials && (
        <span className="top-right">
          <button className="round bell-button" aria-label="Notifications" onClick={() => { setOpen(true); onNotifications?.(); }}><Icon name="bell" />{notifications.some((n) => !n.read) && <i />}</button>
          <button type="button" className="avatar profile-avatar" aria-label="Open profile" title="Open profile" onClick={onProfile}>{initials}</button>
        </span>
      )}
      {open && <Sheet title="Notifications" close={() => setOpen(false)}>
        {notifications.length === 0 ? <p className="muted">No notifications yet</p> : <div className="notification-list">{notifications.map((n) => <div className={`notification ${n.read ? '' : 'unread'}`} key={n.id}>
          <b>{n.title}</b><p>{n.body}</p><small>{new Date(n.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</small>
        </div>)}</div>}
      </Sheet>}
    </div>
  );
}

function Login({ onToken }) {
  const [email, setEmail] = useState('');
  const [authMode, setAuthMode] = useState(null);
  const [error, run] = useRun();
  const useServiceOtp = import.meta.env.VITE_OTP_SERVICE === 'true';
  const send = (e) => {
    const body = formData(e);
    run(async () => {
      const address = body.email.trim().toLowerCase();
      setEmail(address);
      if (!useServiceOtp) throw new Error('Email OTP service is not enabled. Set VITE_OTP_SERVICE=true and restart the client.');
      await api('/upi/otp', { body: { email: address } });
      setAuthMode('email');
    });
  };
  const verify = (e) => {
    const code = formData(e).otp;
    run(async () => {
      const body = { email, otp: code };
      onToken((await api('/upi/verify', { body })).token);
    });
  };
  return (
    <>
      <Brand />
      <div className="body">
        {authMode === null ? (
          <form className="card" onSubmit={send} key="email">
            <h2>Enter your email</h2>
            <p className="muted">Use the email registered with your demo bank profile. We will email a one-time code.</p>
            <input name="email" type="email" autoComplete="email" placeholder="you@example.com" required />
            <button>Get OTP</button>
          </form>
        ) : (
          <form className="card" onSubmit={verify} key="otp">
            <h2>Verify OTP</h2>
            <p className="muted">Enter the 6-digit code sent to {email}. It is valid for 5 minutes.</p>
            <input name="otp" inputMode="numeric" pattern="\d{6}" placeholder="6-digit OTP" required />
            <button>Verify</button>
            <button type="button" className="ghost" onClick={() => setAuthMode(null)}>Change email</button>
          </form>
        )}
        {error && <p className="error">{error}</p>}
        <a className="app-link plain" href="/">No account? Open one at the demo bank</a>
      </div>
    </>
  );
}

function App({ token, logout }) {
  const { deviceAlerts } = useSettings();
  const deviceAlertsRef = useRef(deviceAlerts);
  const [me, setMe] = useState(null);
  const [tab, setTab] = useState('home');
  const [linking, setLinking] = useState(false);
  const [balanceFor, setBalanceFor] = useState(null);
  const [history, setHistory] = useState([]);
  const [paying, setPaying] = useState(false);
  const [people, setPeople] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [merchants, setMerchants] = useState([]);
  const [person, setPerson] = useState(null);
  const [chatWith, setChatWith] = useState(null);
  const [transfer, setTransfer] = useState(null);
  const [statementFor, setStatementFor] = useState(null);
  const [bill, setBill] = useState(null); // { type, preset }
  const [billsOpen, setBillsOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(null);
  const [money, setMoney] = useState(null);
  const [error, run] = useRun(logout);
  useEffect(() => { deviceAlertsRef.current = deviceAlerts; }, [deviceAlerts]);
  const load = useCallback(async () => {
    const [profile, rows, contacts, alerts, shops] = await Promise.all([
      api('/upi/me', { token }), api('/upi/history', { token }), api('/upi/people', { token }), api('/upi/notifications', { token }), api('/upi/merchants', { token }),
    ]);
    setMe(profile); setHistory(rows); setPeople(contacts); setNotifications(alerts); setMerchants(shops);
  }, [token]);
  useEffect(() => { run(load); }, [load]);
  const readNotifications = () => run(async () => {
    const latest = await api('/upi/notifications', { token });
    setNotifications(latest);
    await api('/upi/notifications/read', { token, body: {} });
    setNotifications((items) => items.map((n) => ({ ...n, read: true })));
  });
  useEffect(() => {
    let stopped = false;
    let controller;
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const connect = async () => {
      while (!stopped) {
        controller = new AbortController();
        try {
          const response = await fetch('/api/upi/events', { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
          if (response.status === 401) { logout(); return; }
          if (!response.ok || !response.body) throw new Error('Live updates unavailable');
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!stopped) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split(/\r?\n\r?\n/);
            buffer = frames.pop() || '';
            for (const frame of frames) {
              const data = frame.split(/\r?\n/).find((line) => line.startsWith('data:'))?.slice(5).trim();
              if (!data) continue;
              const event = JSON.parse(data);
              window.dispatchEvent(new CustomEvent('paysphere:live', { detail: event }));
              if (deviceAlertsRef.current && 'Notification' in window && Notification.permission === 'granted') {
                const options = { body: event.body || 'You have a new PaySphere update.', icon: '/paysphere-192.png', tag: event.id };
                navigator.serviceWorker?.getRegistration().then((registration) => registration
                  ? registration.showNotification(event.title || 'PaySphere', options)
                  : new Notification(event.title || 'PaySphere', options)).catch(() => {});
              }
              try { await load(); } catch { /* keep the live stream open; normal API actions show their own errors */ }
            }
          }
          reader.releaseLock();
        } catch (e) {
          if (stopped || e.name === 'AbortError') return;
          await delay(2000);
        }
      }
    };
    connect();
    return () => { stopped = true; controller?.abort(); };
  }, [token, logout, load]);

  const openProfile = () => {
    setTab('profile'); setMoney(null); setTransfer(null); setChatWith(null); setBill(null);
    setBillsOpen(false); setSending(false); setScanning(false); setPaying(false); setPerson(null); setLinking(false);
    run(load);
  };

  if (!me) return <><Brand /><div className="body">{error ? <p className="error">{error}</p> : <div className="skeleton" aria-label="Loading"><i /><i /><i /></div>}<button className="ghost" onClick={logout}>Log out</button></div></>;

  const linked = me.accounts.filter((a) => a.linked);
  const initials = initialsOf(me.name);
  if (linking || linked.length === 0) {
    return <><Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} /><Link token={token} accounts={me.accounts} logout={logout}
      cancel={linked.length ? () => setLinking(false) : null}
      done={async () => { await load(); setLinking(false); }} /></>;
  }

  if (money) return <><Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} /><Money token={token} people={people} accounts={linked} logout={logout} initialView={money} close={() => { setMoney(null); run(load); }} onChanged={load} /></>;

  if (transfer) {
    return <><Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} /><Transfer token={token} type={transfer} accounts={linked} logout={logout}
      close={() => { setTransfer(null); run(load); }} /></>;
  }
  const payPerson = (to) => { setScanned({ to, amount: '' }); setPaying(true); };
  if (chatWith && !paying) {
    return <><Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} /><Chat token={token} person={chatWith} logout={logout} onPay={() => payPerson(chatWith.upiId)}
      close={() => { setChatWith(null); run(load); }} /></>;
  }
  if (bill) {
    return <><Bill token={token} type={bill.type} preset={bill.preset} accounts={linked} logout={logout}
      close={() => { setBill(null); run(load); }} /></>;
  }
  const openBill = (type, preset) => setBill({ type, preset });
  if (billsOpen && !paying) {
    return <Bills token={token} mobile={me.mobile} logout={logout} onBill={openBill} close={() => setBillsOpen(false)} />;
  }
  if (sending && !paying && !scanning) {
    return <SendMoney people={people} close={() => setSending(false)} onPay={payPerson}
      onScan={() => setScanning(true)} onTransfer={setTransfer} />;
  }
  if (scanning) {
    return <Scan me={me} history={history} close={() => setScanning(false)}
      onResult={(result) => { setScanned(result); setScanning(false); setPaying(true); }} />;
  }
  if (paying) {
    return <Pay token={token} accounts={linked} logout={logout} scanned={scanned}
      close={() => { setScanned(null); setPaying(false); run(load); }} />;
  }
  const go = (t) => { setTab(t); run(load); };
  const makePrimary = (accountId) => run(async () => {
    await api('/upi/primary', { token, body: { accountId } });
    await load();
  });

  return (
    <>
      <Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} />
      <div className="body">
        {tab === 'home' && (
          <Home upiId={me.upiId} account={linked[0]} history={history} people={people.slice(0, 4)} merchants={merchants} onTransfer={setTransfer}
            onBalance={() => setBalanceFor(linked[0])} onScan={() => setScanning(true)}
            onSend={() => setSending(true)} onBill={openBill}
            onAllBills={() => setBillsOpen(true)} onAllPeople={() => setSending(true)} onHistory={() => go('history')}
            onPerson={setPerson} onMoney={setMoney} onMerchantPay={payPerson} />
        )}
        {tab === 'history' && <History rows={history} />}
        {tab === 'rewards' && <Rewards token={token} account={linked[0]} logout={logout} onBill={openBill} />}
        {tab === 'profile' && (
          <Profile me={me} accounts={linked} onAdd={() => setLinking(true)} onBalance={setBalanceFor}
            onPrimary={makePrimary} onStatement={setStatementFor} logout={logout} token={token} />
        )}
        {error && <p className="error">{error}</p>}
      </div>
      {person && (
        <Sheet title={person.name} close={() => setPerson(null)}>
          <p className="muted">{person.upiId}</p>
          <button onClick={() => { payPerson(person.upiId); setPerson(null); }}>Pay</button>
          <button onClick={() => { setChatWith(person); setPerson(null); }}>Send a message</button>
        </Sheet>
      )}
      {statementFor && <Statement token={token} account={statementFor} logout={logout} close={() => setStatementFor(null)} />}
      {balanceFor && <Balance token={token} account={balanceFor} logout={logout} close={() => setBalanceFor(null)} />}
      <nav>
        {[['home', 'home'], ['history', 'history'], ['rewards', 'gift'], ['profile', 'user']].map(([t, icon]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => go(t)}><Icon name={icon} />{t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </nav>
    </>
  );
}

function Link({ token, accounts, logout, cancel, done }) {
  const [error, run] = useRun(logout);
  const submit = (e) => {
    const { confirmPin, ...body } = formData(e);
    run(async () => {
      if (body.pin !== confirmPin) throw new Error('PINs do not match');
      await api('/upi/link', { token, body });
      await done();
    });
  };
  return (
    <div className="body">
      <form className="card" onSubmit={submit}>
        <h2>Link your bank account</h2>
        {accounts.length === 0 && <p className="error">Open an account at the demo bank first.</p>}
        <select name="accountId" required>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} •••• {a.last4}</option>)}
        </select>
        <input name="last6" inputMode="numeric" pattern="\d{6}" placeholder="Last 6 digits of debit card" required />
        <input name="expiry" pattern="\d{2}/\d{2}" placeholder="Expiry MM/YY" required />
        <input name="pin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="Set 6-digit UPI PIN" required />
        <input name="confirmPin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="Confirm UPI PIN" required />
        {error && <p className="error">{error}</p>}
        <button disabled={accounts.length === 0}>Link account</button>
        {cancel && <button type="button" className="ghost" onClick={cancel}>Cancel</button>}
        <button type="button" className="ghost" onClick={logout}>Log out</button>
      </form>
    </div>
  );
}

function Balance({ token, account, logout, close }) {
  const [balance, setBalance] = useState(null);
  const [error, run] = useRun(logout);
  const submit = (e) => {
    const { pin } = formData(e);
    run(async () => setBalance((await api('/upi/balance', { token, body: { accountId: account.id, pin } })).balancePaise));
  };
  return (
    <div className="sheet">
      <form className="card" onSubmit={submit}>
        <h2>{account.bankName} •••• {account.last4}</h2>
        {balance === null ? (
          <>
            <input name="pin" type="password" inputMode="numeric" pattern="\d{6}" placeholder="Enter UPI PIN" required autoFocus />
            {error && <p className="error">{error}</p>}
            <button>Check balance</button>
          </>
        ) : <p className="balance">{rupees(balance)}</p>}
        <button type="button" className="ghost" onClick={close}>Close</button>
      </form>
    </div>
  );
}
