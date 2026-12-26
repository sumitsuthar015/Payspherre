import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { API, api, rupees, useRun, formData } from '../lib/ui.jsx';
import '../styles/upi.css';
import Home, { initialsOf } from '../screens/Home.jsx';
import Icon from '../components/Icon.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';
import NumericKeypad, { OtpSlots } from '../components/NumericKeypad.jsx';
import BalanceScreen from '../components/BalanceScreen.jsx';
import { useSettings } from '../lib/settings.jsx';
import { Sidebar, Logo } from '../components/Shell.jsx';
import { useRipple } from '../lib/useRipple.js';
import LockScreen from '../screens/LockScreen.jsx';
import SetAppPin from '../screens/SetAppPin.jsx';
import { useAutoLock } from '../lib/useAutoLock.js';
import { reconcileUpiWithBank } from '../lib/session.js';
import { withViewTransition } from '../lib/transitions.js';

// Lazy-load secondary screens (keeps jsqr, qrcode, bills, chat, rewards, etc. out of the initial /upi bundle)
const Pay = lazy(() => import('../screens/Pay.jsx'));
const Bill = lazy(() => import('../screens/Bill.jsx'));
const Bills = lazy(() => import('../screens/Bills.jsx'));
const SendMoney = lazy(() => import('../screens/SendMoney.jsx'));
const Transfer = lazy(() => import('../screens/Transfer.jsx'));
const Chat = lazy(() => import('../screens/Chat.jsx'));
const Statement = lazy(() => import('../screens/Statement.jsx'));
const Rewards = lazy(() => import('../screens/Rewards.jsx'));
const Scan = lazy(() => import('../screens/Scan.jsx'));
const Profile = lazy(() => import('../screens/Profile.jsx'));
const Money = lazy(() => import('../screens/Money.jsx'));
const MyQr = lazy(() => import('../screens/MyQr.jsx'));
const History = lazy(() => import('../screens/History.jsx'));
const MerchantHub = lazy(() => import('../screens/MerchantHub.jsx'));

const ScreenFallback = () => (
  <div className="body"><div className="skeleton" aria-label="Loading"><i /><i /></div></div>
);
const STALE_MS = 20_000;

// Where the login lives:
// - no app PIN: the session token is kept for this browser tab only (sessionStorage), as before
// - app PIN on: the session token stays in memory only. What the phone keeps (localStorage) is a "lock token"
//   that can do nothing except open the app with the PIN, so a reload or a new visit asks for the PIN.
const storage = (kind) => { try { return kind === 'local' ? localStorage : sessionStorage; } catch { return null; } };
const read = (kind, key) => { try { return storage(kind)?.getItem(key) ?? null; } catch { return null; } };
const write = (kind, key, value) => { try { value ? storage(kind)?.setItem(key, value) : storage(kind)?.removeItem(key); } catch { /* storage blocked */ } };

export default function Upi() {
  const [token, setToken] = useState(() => { reconcileUpiWithBank(); return read('session', 'upi'); });
  const [lockToken, setLockToken] = useState(read('local', 'upi-lock'));
  const [forgot, setForgot] = useState(false);
  const [offerPin, setOfferPin] = useState(false);

  // Capture ?ref= invite code before OTP login so it can be applied inside Rewards
  useEffect(() => {
    try {
      const ref = new URLSearchParams(window.location.search).get('ref');
      if (ref && /^PS[A-Z0-9]{6}$/i.test(ref.trim())) {
        localStorage.setItem('ps-ref-code', ref.trim().toUpperCase());
      }
    } catch { /* storage blocked */ }
  }, []);

  const keepLock = useCallback((value) => { write('local', 'upi-lock', value); setLockToken(value); }, []);
  const lock = useCallback(() => { write('session', 'upi', null); setToken(null); }, []);
  const signOut = useCallback(() => {
    try { localStorage.removeItem('ps-pending-txn'); sessionStorage.removeItem('ps-upi-cache'); } catch { /* ignore */ }
    write('session', 'upi', null); keepLock(null); setToken(null); setForgot(false); setOfferPin(false);
  }, [keepLock]);
  // An expired session only locks the app when there is a PIN; otherwise the person must log in again
  const expired = useCallback(() => (lockToken ? lock() : signOut()), [lockToken, lock, signOut]);

  const loggedIn = useCallback((data) => {
    setToken(data.token);
    setForgot(false);
    if (data.lockToken) { keepLock(data.lockToken); write('session', 'upi', null); setOfferPin(false); }
    else { keepLock(null); write('session', 'upi', data.token); setOfferPin(true); }
  }, [keepLock]);
  const pinSet = useCallback((newLock) => { keepLock(newLock); write('session', 'upi', null); setOfferPin(false); }, [keepLock]);
  const pinRemoved = useCallback(() => { keepLock(null); write('session', 'upi', token); }, [keepLock, token]);

  useAutoLock(Boolean(token && lockToken), lock);

  const [activePage, setActivePage] = useState('Overview');
  const navRef = useRef(null);
  let page;
  if (!token && lockToken && !forgot) {
    page = <LockScreen lockToken={lockToken} onUnlock={setToken} onForgot={() => setForgot(true)} onSignOut={signOut} />;
  } else if (!token) {
    page = <Login onLogin={loggedIn} forgot={forgot} onBack={forgot ? () => setForgot(false) : null} />;
  } else if (offerPin) {
    page = <SetAppPin token={token} logout={expired} onDone={pinSet} onLater={() => setOfferPin(false)} />;
  } else {
    page = <App token={token} logout={expired} signOut={signOut} lockApp={lock} pinOn={Boolean(lockToken)} onPinSet={pinSet} onPinRemoved={pinRemoved} navRef={navRef} onPage={setActivePage} />;
  }
  const inApp = token && !offerPin;
  return <div className={inApp ? 'shell' : 'shell bare'}>{inApp && <Sidebar active={activePage} onNav={(name) => navRef.current?.(name)} onSignOut={signOut} />}<main className="phone">{page}</main></div>;
}

function PageHead({ title, sub }) {
  return <div className="page-head"><h1>{title}</h1><p className="sub">{sub}</p></div>;
}

function Brand({ initials, notifications = [], onNotifications, onProfile }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="top">
      <b className="brand"><Logo /></b>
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

function Login({ onLogin, forgot, onBack }) {
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [authMode, setAuthMode] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun();
  const send = (e) => {
    const body = formData(e);
    run(async () => {
      const address = body.email.trim().toLowerCase();
      setEmail(address);
      setOtp('');
      await api('/upi/otp', { body: { email: address } });
      setAuthMode('email');
    });
  };
  const submitOtp = (code) => {
    if (code.length !== 6) return;
    run(async () => {
      setBusy(true);
      try {
        const body = { email, otp: code, ...(forgot && { resetPin: true }) };
        onLogin(await api('/upi/verify', { body }));
      } catch (err) {
        setOtp('');
        throw err;
      } finally {
        setBusy(false);
      }
    });
  };
  return (
    <>
      <Brand />
      <div className={authMode === 'email' ? 'body otp-screen-body' : 'body'}>
        {authMode === null ? (
          <>
            <form className="card" onSubmit={send} key="email">
              <h2>{forgot ? 'Forgot your app PIN?' : 'Enter your email'}</h2>
              <p className="muted">{forgot ? 'Verify your email with a one-time code. Your old app PIN will be removed and you can set a new one.' : 'Use the email registered with your demo bank profile. We will email a one-time code.'}</p>
              <input name="email" type="email" autoComplete="email" placeholder="you@example.com" required />
              <button>Get OTP</button>
            </form>
            {error && <p className="error">{error}</p>}
            {onBack && <button type="button" className="ghost" onClick={onBack}>Back to PIN screen</button>}
            <a className="app-link plain" href="/">No account? Open one at the demo bank</a>
          </>
        ) : (
          <>
            <div className="otp-screen-top" key="otp">
              <div className="card center stack">
                <h2>Verify OTP</h2>
                <p className="muted">If {email} has a PaySphere profile, a 6-digit code was sent to it. Valid for 5 minutes.</p>
                <OtpSlots length={6} value={otp} busy={busy} label="6-digit OTP" />
                <div className="pinpad-links">
                  <button type="button" className="ghost" disabled={busy} onClick={() => { setAuthMode(null); setOtp(''); }}>Change email</button>
                </div>
              </div>
              {error && <p className="error center">{error}</p>}
              {onBack && <button type="button" className="ghost" onClick={onBack}>Back to PIN screen</button>}
              <a className="app-link plain" href="/">No account? Open one at the demo bank</a>
            </div>
            <NumericKeypad
              docked
              value={otp}
              onChange={setOtp}
              onSubmit={submitOtp}
              canSubmit={otp.length === 6}
              maxLength={6}
              busy={busy}
              showLock
              footer="Enter your 6-digit email verification code"
              ariaLabel="OTP keypad"
            />
          </>
        )}
      </div>
    </>
  );
}

const UPI_CACHE_KEY = 'ps-upi-cache';
function readUpiCache() {
  try { return JSON.parse(sessionStorage.getItem(UPI_CACHE_KEY)); } catch { return null; }
}
function clearUpiCache() {
  try { sessionStorage.removeItem(UPI_CACHE_KEY); } catch { /* ignore */ }
}

function App({ token, logout, signOut, lockApp, pinOn, onPinSet, onPinRemoved, navRef, onPage }) {
  const { deviceAlerts } = useSettings();
  const deviceAlertsRef = useRef(deviceAlerts);
  const cached = useRef(!pinOn ? readUpiCache() : null).current;
  const [me, setMe] = useState(cached?.me ?? null);
  const [tab, setTab] = useState('home');
  const [linking, setLinking] = useState(false);
  const [balanceFor, setBalanceFor] = useState(null);
  const [verifiedBalances, setVerifiedBalances] = useState({});
  const [history, setHistory] = useState(cached?.history ?? []);
  const [paying, setPaying] = useState(false);
  const [people, setPeople] = useState(cached?.people ?? []);
  const [notifications, setNotifications] = useState(cached?.notifications ?? []);
  const [merchants, setMerchants] = useState(cached?.merchants ?? []);
  const [chatWith, setChatWith] = useState(null);
  const [transfer, setTransfer] = useState(null);
  const [statementFor, setStatementFor] = useState(null);
  const [bill, setBill] = useState(null); // { type, preset }
  const [billsOpen, setBillsOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(null);
  const [money, setMoney] = useState(null);
  const [requestTarget, setRequestTarget] = useState(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [merchantOpen, setMerchantOpen] = useState(false);
  const [pendingBanner, setPendingBanner] = useState(null);
  const [checkingPending, setCheckingPending] = useState(false);
  const [liveAlert, setLiveAlert] = useState(null);
  useRipple();
  const [error, run] = useRun(logout);
  useEffect(() => { deviceAlertsRef.current = deviceAlerts; }, [deviceAlerts]);

  const checkPendingTxn = useCallback(async (txnId) => {
    if (!txnId) return;
    setCheckingPending(true);
    try {
      const latest = await api(`/upi/payments/${encodeURIComponent(txnId)}/verify`, { token, body: {} });
      setPendingBanner(latest);
      if (latest.status !== 'pending') {
        try { localStorage.removeItem('ps-pending-txn'); } catch { /* ignore */ }
      }
    } catch (e) {
      if (e.status === 404) {
        try { localStorage.removeItem('ps-pending-txn'); } catch { /* ignore */ }
      }
    } finally {
      setCheckingPending(false);
    }
  }, [token]);

  useEffect(() => {
    const checkSaved = () => {
      let saved = null;
      try { saved = localStorage.getItem('ps-pending-txn'); } catch { /* ignore */ }
      if (saved) checkPendingTxn(saved);
    };
    checkSaved();
    window.addEventListener('paysphere:online', checkSaved);
    return () => window.removeEventListener('paysphere:online', checkSaved);
  }, [checkPendingTxn]);
  const lastLoadedRef = useRef(0);
  const inflightLoadRef = useRef(null);
  const load = useCallback(async () => {
    if (inflightLoadRef.current) return inflightLoadRef.current;
    const promise = api('/upi/bootstrap', { token })
      .then((data) => {
        setMe(data.me);
        setHistory(data.history);
        setPeople(data.people);
        setNotifications(data.notifications);
        setMerchants(data.merchants);
        lastLoadedRef.current = Date.now();
        // Cache only when app lock PIN is off so locked phones never persist user history
        if (data.me?.appPinSet || pinOn) {
          clearUpiCache();
        } else {
          try { sessionStorage.setItem(UPI_CACHE_KEY, JSON.stringify(data)); } catch { /* quota */ }
        }
      })
      .finally(() => { inflightLoadRef.current = null; });
    inflightLoadRef.current = promise;
    return promise;
  }, [token, pinOn]);
  const loadIfStale = useCallback(() => {
    if (Date.now() - lastLoadedRef.current > STALE_MS) run(load);
  }, [run, load]);
  useEffect(() => { run(load); }, [load]);
  // Prefetch the most-used secondary screens when idle so navigation opens instantly
  const prefetchedRef = useRef(false);
  useEffect(() => {
    if (!me || prefetchedRef.current) return;
    prefetchedRef.current = true;
    const warm = () => {
      import('../screens/Pay.jsx').catch(() => {});
      import('../screens/SendMoney.jsx').catch(() => {});
      import('../screens/Bills.jsx').catch(() => {});
      import('../screens/Profile.jsx').catch(() => {});
    };
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(warm, { timeout: 2500 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(warm, 800);
    return () => clearTimeout(timer);
  }, [me]);
  const readNotifications = () => run(async () => {
    const prev = notifications;
    // Optimistic UI: clear unread badge immediately and restore if marking read fails
    setNotifications((items) => items.map((n) => ({ ...n, read: true })));
    try {
      const latest = await api('/upi/notifications', { token });
      setNotifications(latest.map((n) => ({ ...n, read: true })));
      await api('/upi/notifications/read', { token, body: {} });
    } catch (err) {
      setNotifications(prev);
      throw err;
    }
  });
  useEffect(() => {
    let stopped = false;
    let controller;
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const connect = async () => {
      while (!stopped) {
        controller = new AbortController();
        try {
          const response = await fetch(`${API}/upi/events`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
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
              if (event.type === 'payment' || event.type === 'refund') {
                setLiveAlert(event);
                try {
                  const ctx = new (window.AudioContext || window.webkitAudioContext)();
                  const nowT = ctx.currentTime;
                  for (const [freq, offset] of [[660, 0], [880, 0.12]]) {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine'; osc.frequency.setValueAtTime(freq, nowT + offset);
                    gain.gain.setValueAtTime(0.08, nowT + offset);
                    gain.gain.exponentialRampToValueAtTime(0.001, nowT + offset + 0.16);
                    osc.connect(gain); gain.connect(ctx.destination);
                    osc.start(nowT + offset); osc.stop(nowT + offset + 0.18);
                  }
                  setTimeout(() => ctx.close().catch(() => {}), 500);
                } catch { /* audio blocked before user gesture */ }
              }
              if (deviceAlertsRef.current && 'Notification' in window && Notification.permission === 'granted') {
                const options = { body: event.body || 'You have a new PaySphere update.', icon: '/paysphere-192.png', tag: event.id };
                navigator.serviceWorker?.getRegistration().then((registration) => registration
                  ? registration.showNotification(event.title || 'PaySphere', options)
                  : new Notification(event.title || 'PaySphere', options)).catch(() => { });
              }
              try { await load(); } catch { /* keep the live stream open; normal API actions show their own errors */ }
            }
          }
          reader.releaseLock();
          if (!stopped) await delay(2000);
        } catch (e) {
          if (stopped || e.name === 'AbortError') return;
          await delay(2000);
        }
      }
    };
    connect();
    return () => { stopped = true; controller?.abort(); };
  }, [token, logout, load]);

  const [section, setSection] = useState(null); // which part of Profile the sidebar asked for
  const resetViews = () => {
    setMoney(null); setRequestTarget(null); setTransfer(null); setChatWith(null); setBill(null);
    setBillsOpen(false); setSending(false); setScanning(false); setScanned(null); setPaying(false);
    setQrOpen(false); setLinking(false); setMerchantOpen(false);
  };
  const openProfile = () => { setSection('settings'); setTab('profile'); resetViews(); loadIfStale(); };
  // Sidebar / dock navigation by page name
  navRef.current = (name) => {
    resetViews(); setSection(null); window.scrollTo(0, 0);
    if (name === 'Overview') setTab('home');
    else if (name === 'Send Money') setSending(true);
    else if (name === 'Bills & Recharges') setBillsOpen(true);
    else if (name === 'Activity') setTab('history');
    else if (name === 'Rewards') setTab('rewards');
    else if (name === 'Bank Accounts') { setSection('accounts'); setTab('profile'); }
    else if (name === 'Settings') { setSection('settings'); setTab('profile'); }
    loadIfStale();
  };
  const pageName = money || transfer || chatWith || bill || paying || scanning ? null
    : sending ? 'Send Money' : billsOpen ? 'Bills & Recharges'
      : tab === 'history' ? 'Activity' : tab === 'rewards' ? 'Rewards'
        : tab === 'profile' ? (section === 'accounts' ? 'Bank Accounts' : 'Settings') : 'Overview';
  useEffect(() => { if (pageName) onPage(pageName); });

  if (!me) return <><Brand /><div className="body">{error ? <p className="error">{error}</p> : <div className="skeleton" aria-label="Loading"><i /><i /><i /></div>}<button className="ghost" onClick={signOut}>Log out</button></div></>;

  const linked = me.accounts.filter((a) => a.linked);
  const initials = initialsOf(me.name);
  if (linking || linked.length === 0) {
    return <><Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} /><Link token={token} accounts={me.accounts} logout={logout} signOut={signOut}
      cancel={linked.length ? () => setLinking(false) : null}
      done={async () => { await load(); setLinking(false); }} /></>;
  }

  if (money) {
    return (
      <>
        <Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} />
        <Suspense fallback={<ScreenFallback />}>
          <Money
            token={token}
            people={people}
            accounts={linked}
            isMerchant={Boolean(me.merchant)}
            targetPerson={requestTarget}
            logout={logout}
            initialView={money}
            close={() => { setMoney(null); setRequestTarget(null); run(load); }}
            onChanged={load}
          />
        </Suspense>
      </>
    );
  }

  if (transfer) {
    return <><Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} /><Suspense fallback={<ScreenFallback />}><Transfer token={token} type={transfer} accounts={linked} logout={logout}
      close={() => { setTransfer(null); run(load); }} /></Suspense></>;
  }
  const payPerson = (to, name) => { setScanned({ to, ...(name && { name }), amount: '' }); setPaying(true); };
  if (chatWith && !paying) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <Chat
          token={token}
          person={chatWith}
          accounts={linked}
          isMerchant={Boolean(me.merchant)}
          logout={logout}
          onPay={() => payPerson(chatWith.upiId, chatWith.name)}
          onRequest={() => { setRequestTarget(chatWith); setMoney('request'); }}
          onUpdated={() => run(load)}
          close={() => { setChatWith(null); run(load); }}
        />
      </Suspense>
    );
  }
  if (qrOpen) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <MyQr
          fullScreen
          token={token}
          logout={logout}
          upiId={me.upiId}
          name={me.name}
          account={linked[0]}
          onScan={() => { setQrOpen(false); setScanning(true); }}
          close={() => setQrOpen(false)}
        />
      </Suspense>
    );
  }
  if (bill) {
    return <Suspense fallback={<ScreenFallback />}><Bill token={token} type={bill.type} preset={bill.preset} accounts={linked} logout={logout}
      close={() => { setBill(null); run(load); }} /></Suspense>;
  }
  if (merchantOpen && me.merchant) {
    return <Suspense fallback={<ScreenFallback />}><MerchantHub token={token} logout={logout} me={me} accounts={linked} history={history} onChanged={() => run(load)} close={() => setMerchantOpen(false)} /></Suspense>;
  }
  const openBill = (type, preset) => setBill({ type, preset });
  if (billsOpen && !paying) {
    return <Suspense fallback={<ScreenFallback />}><Bills token={token} mobile={me.mobile} logout={logout} onBill={openBill} close={() => setBillsOpen(false)} /></Suspense>;
  }
  if (sending && !paying && !scanning) {
    return <Suspense fallback={<ScreenFallback />}><SendMoney token={token} logout={logout} people={people} close={() => setSending(false)} onPay={payPerson}
      onScan={() => setScanning(true)} onTransfer={setTransfer} /></Suspense>;
  }
  if (scanning) {
    return <Suspense fallback={<ScreenFallback />}><Scan token={token} logout={logout} me={me} history={history} close={() => setScanning(false)}
      onResult={(result) => { setScanned(result); setScanning(false); setPaying(true); }} /></Suspense>;
  }
  if (paying) {
    return <Suspense fallback={<ScreenFallback />}><Pay token={token} accounts={linked} logout={logout} scanned={scanned}
      close={() => { setScanned(null); setPaying(false); run(load); }} /></Suspense>;
  }
  const go = (t) => {
    withViewTransition(() => { setSection(null); setTab(t); }, { focusSelector: '.phone h1, .phone h2' });
    loadIfStale();
  };
  const makePrimary = (accountId) => run(async () => {
    await api('/upi/primary', { token, body: { accountId } });
    await load();
  });

  return (
    <>
      <Brand initials={initials} notifications={notifications} onNotifications={readNotifications} onProfile={openProfile} />
      <div className="body">
        {liveAlert && (
          <div className="card live-confirm-banner" role="status" aria-live="polite">
            <div>
              <b>✓ {liveAlert.title || 'Payment confirmed'}</b>
              <p>{liveAlert.body}</p>
            </div>
            <button type="button" className="chip" onClick={() => setLiveAlert(null)}>OK</button>
          </div>
        )}
        {pendingBanner && (
          <div className="card pending-reopen-banner" role="status">
            <div>
              <b>
                {pendingBanner.status === 'pending' ? 'Payment still pending'
                  : pendingBanner.status === 'success' ? 'Previous payment confirmed'
                    : pendingBanner.status === 'reversed' ? 'Previous payment reversed'
                      : 'Previous payment failed'}
              </b>
              <p className="muted mono">
                {pendingBanner.txnId} · {rupees(pendingBanner.amountPaise)} · {pendingBanner.state}
              </p>
              {pendingBanner.reason && <small className="muted">{pendingBanner.reason}</small>}
            </div>
            <div className="row start">
              {pendingBanner.status === 'pending' && (
                <button type="button" className="chip on" disabled={checkingPending} onClick={() => checkPendingTxn(pendingBanner.txnId)}>
                  {checkingPending ? 'Checking…' : 'Check status'}
                </button>
              )}
              <button
                type="button"
                className="chip"
                onClick={() => {
                  try { localStorage.removeItem('ps-pending-txn'); } catch { /* ignore */ }
                  setPendingBanner(null);
                  run(load);
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {tab === 'home' && (
          <Home token={token} logout={logout} name={me.name} onRewards={() => go('rewards')} onMyQr={() => setQrOpen(true)} upiId={me.upiId} account={linked[0]} accounts={linked} isMerchant={Boolean(me.merchant)} onChanged={() => run(load)} history={history} people={people.slice(0, 4)} merchants={merchants} onTransfer={setTransfer}
            onBalance={() => setBalanceFor(linked[0])} onScan={() => setScanning(true)}
            onSend={() => setSending(true)} onBill={openBill}
            onAllBills={() => setBillsOpen(true)} onAllPeople={() => setSending(true)} onHistory={() => go('history')}
            onPerson={(p) => setChatWith(p)} onMoney={setMoney} onMerchantPay={payPerson} onMerchantHub={() => setMerchantOpen(true)} />
        )}
        {tab === 'history' && <><PageHead title="Activity" sub="Find payments, recharges, and money you’ve received." /><Suspense fallback={<ScreenFallback />}><History rows={history} token={token} accounts={linked} isMerchant={Boolean(me.merchant)} logout={logout} onPayAgain={payPerson} onSplit={() => setMoney('split')} onChanged={() => run(load)} /></Suspense></>}
        {tab === 'rewards' && <PageHead title="Rewards" sub="Explore offers and keep track of the ones you save." />}
        {tab === 'rewards' && <Suspense fallback={<ScreenFallback />}><Rewards token={token} account={linked[0]} logout={logout} onBill={openBill} onClaimed={() => run(load)} /></Suspense>}
        {tab === 'profile' && <PageHead title={section === 'accounts' ? 'Bank Accounts' : 'Your profile'} sub={section === 'accounts' ? 'Manage the accounts used for your payments.' : 'Make PaySphere work the way you like.'} />}
        {tab === 'profile' && (
          <Suspense fallback={<ScreenFallback />}>
            <Profile me={me} accounts={linked} verifiedBalances={verifiedBalances}
              onHideBalance={(id) => setVerifiedBalances((prev) => { const next = { ...prev }; delete next[id]; return next; })}
              onAdd={() => setLinking(true)} onBalance={setBalanceFor}
              onPrimary={makePrimary} onStatement={setStatementFor} onRefresh={() => run(load)} logout={logout} token={token} signOut={signOut} lockApp={lockApp} pinOn={pinOn} onPinSet={onPinSet} onPinRemoved={onPinRemoved} section={section} />
          </Suspense>
        )}
        {error && <p className="error">{error}</p>}
      </div>
      {statementFor && (
        <Suspense fallback={<Sheet title={`Statement • ${statementFor.bankCode} •• ${statementFor.last4}`} close={() => setStatementFor(null)}><p className="muted center">Loading statement…</p></Sheet>}>
          <Statement token={token} account={statementFor} logout={logout} close={() => setStatementFor(null)} />
        </Suspense>
      )}
      {balanceFor && (
        <BalanceScreen
          token={token}
          account={balanceFor}
          accounts={linked}
          history={history}
          isMerchant={Boolean(me.merchant)}
          logout={logout}
          onVerified={(id, paise) => setVerifiedBalances((prev) => ({ ...prev, [id]: paise }))}
          onSeeAll={() => { setBalanceFor(null); go('history'); }}
          onStatement={() => { const acct = balanceFor; setBalanceFor(null); setStatementFor(acct); }}
          onUpdated={() => run(load)}
          close={() => setBalanceFor(null)}
        />
      )}
      <nav className="dock">
        {[['home', 'home', 'Home'], ['history', 'activity', 'Activity']].map(([t, icon, label]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => go(t)}><Icon name={icon} />{label}</button>
        ))}
        <button className="dock-scan" aria-label="Scan any QR" onPointerEnter={() => { import('../screens/Scan.jsx').catch(() => {}); }} onFocus={() => { import('../screens/Scan.jsx').catch(() => {}); }} onClick={() => setScanning(true)}><Icon name="scan" /><span>Scan</span></button>
        {[['rewards', 'gift', 'Rewards'], ['profile', 'user', 'Profile']].map(([t, icon, label]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => go(t)}><Icon name={icon} />{label}</button>
        ))}
      </nav>
    </>
  );
}

function Link({ token, accounts, logout, signOut, cancel, done }) {
  const [step, setStep] = useState('card'); // card | pin | confirm
  const [card, setCard] = useState(null);
  const [firstPin, setFirstPin] = useState('');
  const [pin, setPin] = useState('');
  const [localError, setLocalError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);

  const next = (e) => {
    setLocalError('');
    setCard(formData(e));
    setPin('');
    setStep('pin');
  };

  const handlePin = (entered) => {
    setLocalError('');
    if (step === 'pin') {
      setFirstPin(entered);
      setPin('');
      setStep('confirm');
      return;
    }
    if (entered !== firstPin) {
      setLocalError('PINs do not match. Try again.');
      setFirstPin('');
      setPin('');
      setStep('pin');
      return;
    }
    run(async () => {
      setBusy(true);
      try {
        await api('/upi/link', { token, body: { ...card, pin: entered } });
        await done();
      } catch (e) {
        setPin('');
        throw e;
      } finally {
        setBusy(false);
      }
    });
  };

  const acct = card ? accounts.find((a) => a.id === card.accountId) : null;

  if (step !== 'card') {
    return (
      <div className="pay-screen">
        <div className="pay-top">
          <button className="round" aria-label="Back" disabled={busy} onClick={() => { setStep(step === 'confirm' ? 'pin' : 'card'); setPin(''); setLocalError(''); }}><Icon name="back" /></button>
          <b>Link bank account</b>
          <i className="bubble ok"><Icon name="check" /></i>
        </div>
        <div className="body">
          <div className="pinpad-screen">
            <PinPad
              key={step}
              length={6}
              value={pin}
              onChange={(v) => { setLocalError(''); setPin(v); }}
              onSubmit={handlePin}
              meta={acct ? `${acct.bankName} •••• ${acct.last4}` : (step === 'pin' ? 'Step 1 of 2' : 'Step 2 of 2')}
              title={step === 'pin' ? 'Set 6-digit UPI PIN' : 'Confirm UPI PIN'}
              subtitle={step === 'pin' ? 'Create a 6-digit PIN for this linked account.' : 'Enter the same 6-digit PIN again.'}
              error={localError || error}
              busy={busy}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="body">
      <form className="card" onSubmit={next}>
        <h2>Link your bank account</h2>
        {accounts.length === 0 && <p className="error">Open an account at the demo bank first.</p>}
        <select name="accountId" required defaultValue={card?.accountId || accounts[0]?.id}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} •••• {a.last4}</option>)}
        </select>
        <input name="last6" type="tel" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" defaultValue={card?.last6 || ''} placeholder="Last 6 digits of debit card" required />
        <input name="expiry" pattern="\d{2}/\d{2}" defaultValue={card?.expiry || ''} placeholder="Expiry MM/YY" required />
        {error && <p className="error">{error}</p>}
        <button disabled={accounts.length === 0}>Continue to set UPI PIN</button>
        {cancel && <button type="button" className="ghost" onClick={cancel}>Cancel</button>}
        <button type="button" className="ghost" onClick={signOut}>Log out</button>
      </form>
    </div>
  );
}
