import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData, Header } from '../lib/ui.jsx';
import StatementView from '../components/StatementView.jsx';
import FixedDeposits from '../components/FixedDeposits.jsx';

import { clearUpiSession } from '../lib/session.js';

export default function Bank() {
  const [token, setToken] = useState(sessionStorage.getItem('customer'));
  const save = (t) => {
    clearUpiSession(); // login or logout here must never leave another person's UPI session behind
    t ? sessionStorage.setItem('customer', t) : sessionStorage.removeItem('customer');
    setToken(t);
  };
  return token ? <Accounts token={token} logout={() => save(null)} /> : <Auth onToken={save} />;
}

function Auth({ onToken }) {
  const [isNew, setNew] = useState(true);
  const [error, run] = useRun();
  const submit = (e) => {
    const body = formData(e);
    run(async () => onToken((await api(`/bank/${isNew ? 'register' : 'login'}`, { body })).token));
  };
  return (
    <main>
      <Header title="PaySphere Demo Bank" />
      <a className="app-link" href="/upi">Open PaySphere UPI app →</a>
      <form className="card" onSubmit={submit}>
        <h2>{isNew ? 'Create your demo profile' : 'Log in'}</h2>
        <p className="muted">Demo only. Do not enter real bank details or passwords.</p>
        {isNew && <input name="name" placeholder="Full name" required />}
        {isNew && <input name="email" type="email" autoComplete="email" placeholder="Email (for UPI OTP login)" required />}
        <input name="mobile" placeholder="10-digit mobile (any demo number)" pattern="\d{10}" required />
        <input name="password" type="password" placeholder="Password (8+ characters)" minLength={8} required />
        {error && <p className="error">{error}</p>}
        <button>{isNew ? 'Register' : 'Log in'}</button>
        <button type="button" className="ghost" onClick={() => setNew(!isNew)}>
          {isNew ? 'I already have a profile' : 'Create a new profile'}
        </button>
      </form>
    </main>
  );
}

const group = (n) => n.match(/.{1,4}/g).join(' ');

function DebitCard({ account, bankName, holder }) {
  const [show, setShow] = useState(false);
  const number = account.card.number;
  return (
    <div className={`debit-card ${account.bankCode}`}>
      <div className="bar"><b>{bankName}</b><span>DEMO DEBIT</span></div>
      <i className="chip-gold" />
      <p className="number">{show ? group(number) : `•••• •••• •••• ${number.slice(-4)}`}</p>
      <div className="bar">
        <div><small>CARD HOLDER</small><b>{holder.toUpperCase()}</b></div>
        <div><small>EXPIRES</small><b>{account.card.expiry}</b></div>
        <button onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
      </div>
    </div>
  );
}

function Accounts({ token, logout }) {
  const [me, setMe] = useState({ name: '' });
  const [banks, setBanks] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [opened, setOpened] = useState(null);
  const [statement, setStatement] = useState(null);
  const [emailSaved, setEmailSaved] = useState(false);
  const [error, run] = useRun(logout);

  const load = useCallback(async () => {
    setMe(await api('/bank/me', { token }));
    setBanks(await api('/bank/banks'));
    setAccounts(await api('/bank/accounts', { token }));
  }, [token]);
  useEffect(() => { run(load); }, [load]);

  const open = (bankCode) => run(async () => {
    setOpened(await api('/bank/accounts', { token, body: { bankCode } }));
    await load();
  });
  const saveEmail = (e) => {
    const { email } = formData(e);
    run(async () => {
      const result = await api('/bank/email', { token, body: { email } });
      setMe((current) => ({ ...current, email: result.email }));
      setEmailSaved(true);
    });
  };
  const bankName = (code) => banks.find((b) => b.code === code)?.name || code;
  const show = (a) => run(async () => setStatement({
    title: 'Account statement', subtitle: `${me.name} · ${bankName(a.bankCode)} · A/C ${a.accountNumber}`,
    ledger: await api(`/bank/accounts/${a._id}/statement`, { token }),
  }));
  const free = banks.filter((b) => !accounts.some((a) => a.bankCode === b.code));
  const total = accounts.reduce((sum, a) => sum + a.balancePaise, 0);

  return (
    <main className="bank-app">
      <Header title="PaySphere Demo Bank" logout={logout} />
      <div className="welcome">
        <small>Welcome, {me.name}</small>
        <b>{rupees(total)}</b>
        <small>Total balance in {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}</small>
      </div>
      <a className="app-link" href="/upi">Open PaySphere UPI app →</a>
      {me.name && <form className="card" onSubmit={saveEmail}>
        <h2>Email for UPI login</h2>
        <p className="muted">Use an inbox you can access. UPI sign-in will send a one-time code there.</p>
        <input name="email" type="email" autoComplete="email" defaultValue={me.email || ''} placeholder="you@example.com" required />
        <button>{me.email ? 'Update email' : 'Save email'}</button>
      </form>}
      {emailSaved && <p className="notice">Email saved for UPI OTP login.</p>}
      {error && <p className="error">{error}</p>}
      {opened && (
        <section className="card notice">
          <h2>Account opened 🎉</h2>
          <p>Card {group(opened.card.number)}</p>
          <p>Expiry {opened.card.expiry} · CVV <b>{opened.card.cvv}</b></p>
          <p className="muted">Note the CVV now. It is shown only once.</p>
          <button className="ghost" onClick={() => setOpened(null)}>Done</button>
        </section>
      )}
      {accounts.map((a) => (
        <section className="card" key={a._id}>
          <DebitCard account={a} bankName={bankName(a.bankCode)} holder={me.name} />
          <div className="bar"><span className="muted">Available balance</span><span className={a.status === 'active' ? 'badge ok' : 'badge bad'}>{a.status}</span></div>
          <p className="balance">{rupees(a.balancePaise)}</p>
          <dl><dt>Account number</dt><dd>{a.accountNumber}</dd><dt>IFSC</dt><dd>{a.ifsc}</dd></dl>
          <div className="actions">
            <button onClick={() => show(a)}>Bank statement</button>
            <button className="ghost" onClick={() => navigator.clipboard?.writeText(`A/C ${a.accountNumber}, IFSC ${a.ifsc}`)}>Copy details</button>
          </div>
        </section>
      ))}
      {accounts.length > 0 && <FixedDeposits token={token} accounts={accounts} logout={logout} onChanged={load} />}
      {free.length > 0 && (
        <section className="card">
          <h2>Open an account</h2>
          {free.map((b) => <button className="ghost" key={b.code} onClick={() => open(b.code)}>+ {b.name}</button>)}
        </section>
      )}
      <button className="ghost" onClick={() => run(load)}>Refresh balances</button>
      {statement && <StatementView {...statement} close={() => setStatement(null)} />}
    </main>
  );
}
