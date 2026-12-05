import { useCallback, useEffect, useState } from 'react';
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

export default function Upi() {
  const [token, setToken] = useState(sessionStorage.getItem('upi'));
  const save = (t) => {
    t ? sessionStorage.setItem('upi', t) : sessionStorage.removeItem('upi');
    setToken(t);
  };
  return <div className="phone">{token ? <App token={token} logout={() => save(null)} /> : <Login onToken={save} />}</div>;
}

function Brand({ initials }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="top">
      <b className="brand"><i>◎</i>PaySphere</b>
      {initials && (
        <span className="top-right">
          <button className="round" aria-label="Notifications" onClick={() => setOpen(true)}><Icon name="bell" /></button>
          <span className="avatar">{initials}</span>
        </span>
      )}
      {open && <Sheet title="Notifications" close={() => setOpen(false)}><p className="muted">No new notifications</p></Sheet>}
    </div>
  );
}

function Login({ onToken }) {
  const [mobile, setMobile] = useState('');
  const [otp, setOtp] = useState(null);
  const [error, run] = useRun();
  const send = (e) => {
    const body = formData(e);
    run(async () => { setOtp((await api('/upi/otp', { body })).demoOtp); setMobile(body.mobile); });
  };
  const verify = (e) => {
    const body = { mobile, otp: formData(e).otp };
    run(async () => onToken((await api('/upi/verify', { body })).token));
  };
  return (
    <>
      <Brand />
      <div className="body">
        {otp === null ? (
          <form className="card" onSubmit={send} key="mobile">
            <h2>Enter your mobile number</h2>
            <p className="muted">Use the number you registered at the demo bank.</p>
            <input name="mobile" inputMode="numeric" pattern="\d{10}" placeholder="10-digit mobile" required />
            <button>Get OTP</button>
          </form>
        ) : (
          <form className="card" onSubmit={verify} key="otp">
            <h2>Verify OTP</h2>
            <p className="notice">Demo OTP: <b>{otp}</b></p>
            <input name="otp" inputMode="numeric" pattern="\d{6}" placeholder="6-digit OTP" required />
            <button>Verify</button>
            <button type="button" className="ghost" onClick={() => setOtp(null)}>Change number</button>
          </form>
        )}
        {error && <p className="error">{error}</p>}
        <a className="app-link plain" href="/">No account? Open one at the demo bank</a>
      </div>
    </>
  );
}

function App({ token, logout }) {
  const [me, setMe] = useState(null);
  const [tab, setTab] = useState('home');
  const [linking, setLinking] = useState(false);
  const [balanceFor, setBalanceFor] = useState(null);
  const [history, setHistory] = useState([]);
  const [paying, setPaying] = useState(false);
  const [people, setPeople] = useState([]);
  const [person, setPerson] = useState(null);
  const [chatWith, setChatWith] = useState(null);
  const [transfer, setTransfer] = useState(null);
  const [statementFor, setStatementFor] = useState(null);
  const [bill, setBill] = useState(null); // { type, preset }
  const [billsOpen, setBillsOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(null);
  const [error, run] = useRun(logout);
  const load = useCallback(async () => {
    setMe(await api('/upi/me', { token }));
    setHistory(await api('/upi/history', { token }));
    setPeople(await api('/upi/people', { token }));
  }, [token]);
  useEffect(() => { run(load); }, [load]);

  if (!me) return <><Brand /><div className="body">{error ? <p className="error">{error}</p> : <p>Loading…</p>}<button className="ghost" onClick={logout}>Log out</button></div></>;

  const linked = me.accounts.filter((a) => a.linked);
  const initials = initialsOf(me.name);
  if (linking || linked.length === 0) {
    return <><Brand /><Link token={token} accounts={me.accounts} logout={logout}
      cancel={linked.length ? () => setLinking(false) : null}
      done={async () => { await load(); setLinking(false); }} /></>;
  }

  if (transfer) {
    return <><Brand initials={initials} /><Transfer token={token} type={transfer} accounts={linked} logout={logout}
      close={() => { setTransfer(null); run(load); }} /></>;
  }
  const payPerson = (to) => { setScanned({ to, amount: '' }); setPaying(true); };
  if (chatWith && !paying) {
    return <Chat token={token} person={chatWith} logout={logout} onPay={() => payPerson(chatWith.upiId)}
      close={() => { setChatWith(null); run(load); }} />;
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
      <Brand initials={initials} />
      <div className="body">
        {tab === 'home' && (
          <Home upiId={me.upiId} account={linked[0]} history={history} people={people.slice(0, 4)} onTransfer={setTransfer}
            onBalance={() => setBalanceFor(linked[0])} onScan={() => setScanning(true)}
            onSend={() => setSending(true)} onBill={openBill}
            onAllBills={() => setBillsOpen(true)} onAllPeople={() => setSending(true)} onHistory={() => go('history')}
            onPerson={setPerson} />
        )}
        {tab === 'history' && <History rows={history} />}
        {tab === 'rewards' && <Rewards token={token} account={linked[0]} logout={logout} onBill={openBill} />}
        {tab === 'profile' && (
          <Profile me={me} accounts={linked} onAdd={() => setLinking(true)} onBalance={setBalanceFor}
            onPrimary={makePrimary} onStatement={setStatementFor} logout={logout} />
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
