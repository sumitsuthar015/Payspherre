import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';
import { clearUpiSession } from '../lib/session.js';
import { Logo } from '../components/Shell.jsx';
import Icon from '../components/Icon.jsx';
import StatementView from '../components/StatementView.jsx';
import NumericKeypad, { OtpSlots } from '../components/NumericKeypad.jsx';
import FixedDeposits from '../components/FixedDeposits.jsx';

export default function Bank() {
  const [token, setToken] = useState(sessionStorage.getItem('customer'));
  const save = (t) => {
    clearUpiSession(); // login or logout here must never leave another person's UPI session behind
    t ? sessionStorage.setItem('customer', t) : sessionStorage.removeItem('customer');
    setToken(t);
  };
  return token ? <Accounts token={token} onToken={save} logout={() => save(null)} /> : <Auth onToken={save} />;
}

function Auth({ onToken }) {
  const [isNew, setNew] = useState(false);
  const [error, run] = useRun();
  const submit = (e) => {
    const body = formData(e);
    run(async () => onToken((await api(`/bank/${isNew ? 'register' : 'login'}`, { body })).token));
  };
  return (
    <main className="bank-auth-shell">
      <div className="bank-auth-grid">
        <aside className="bank-auth-brand">
          <Logo />
          <div className="bank-auth-pitch">
            <h1>Digital banking, built for the PaySphere demo.</h1>
            <p>Open accounts across three demo banks, get virtual debit cards, lock 6% fixed deposits, and link directly to PaySphere UPI.</p>
          </div>
          <ul className="bank-auth-features">
            <li><Icon name="bank" /><span>Three demo banks with instant account numbers &amp; IFSC</span></li>
            <li><Icon name="lock" /><span>Virtual debit cards with hashed CVVs &amp; one-time reveal</span></li>
            <li><Icon name="cash" /><span>6% simple-interest demo fixed deposits</span></li>
            <li><Icon name="shield" /><span>Email-verified UPI login &amp; multi-device sign-out</span></li>
          </ul>
          <small className="bank-auth-disclaimer">Test only — never enter real bank details or passwords.</small>
        </aside>

        <section className="bank-auth-card">
          <div className="segmented" role="tablist" aria-label="Account access">
            <button type="button" role="tab" aria-selected={!isNew} className={!isNew ? 'on' : ''} onClick={() => setNew(false)}>Log in</button>
            <button type="button" role="tab" aria-selected={isNew} className={isNew ? 'on' : ''} onClick={() => setNew(true)}>Create account</button>
          </div>
          <form className="auth-form" onSubmit={submit}>
            <div>
              <h2>{isNew ? 'Open your PaySphere profile' : 'Welcome back'}</h2>
              <p className="muted">{isNew ? 'Must be 18 or older to use demo banking and UPI.' : 'Sign in with your registered mobile number and password.'}</p>
            </div>
            {isNew && (
              <label className="field">Full name
                <input name="name" autoComplete="name" placeholder="e.g. Aarav Mehta" required />
              </label>
            )}
            {isNew && (
              <div className="field-row">
                <label className="field">Date of birth
                  <input name="dob" type="date" min="1900-01-01" max={new Date().toISOString().slice(0, 10)} required />
                </label>
                <label className="field">Email (for UPI OTP)
                  <input name="email" type="email" autoComplete="email" placeholder="you@example.com" required />
                </label>
              </div>
            )}
            <label className="field">Mobile number
              <input name="mobile" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="10-digit demo mobile" pattern="[0-9]{10}" required />
            </label>
            <label className="field">Password
              <input name="password" type="password" autoComplete={isNew ? 'new-password' : 'current-password'} placeholder="Minimum 8 characters" minLength={8} required />
            </label>
            {error && <p className="error">{error}</p>}
            <button className="full-btn">{isNew ? 'Create demo profile' : 'Log in to bank'}</button>
          </form>
          <div className="bank-upi-shortcut">
            <span>Want to make a UPI payment?</span>
            <a href="/upi">Open PaySphere UPI <span aria-hidden="true">→</span></a>
          </div>
        </section>
      </div>
    </main>
  );
}

const group = (n) => n.match(/.{1,4}/g).join(' ');

const BANK_ACCENT = {
  SAHY: 'SAHY',
  KONK: 'KONK',
  NILA: 'NILA',
};

function DebitCard({ account, bankName, holder }) {
  const [show, setShow] = useState(false);
  const number = account.card.number;
  return (
    <div className={`debit-card ${BANK_ACCENT[account.bankCode] || ''}`}>
      <div className="bar">
        <b>{bankName}</b>
        <span className="bc-badge">DEBIT</span>
      </div>
      <div className="dc-chip-row">
        <i className="chip-gold" aria-hidden="true" />
        <svg className="dc-wave" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M8.5 9.5a4 4 0 0 1 0 5" />
          <path d="M12 7a7.5 7.5 0 0 1 0 10" />
          <path d="M15.5 4.5a11 11 0 0 1 0 15" />
        </svg>
      </div>
      <p className="number">{show ? group(number) : `•••• •••• •••• ${number.slice(-4)}`}</p>
      <div className="bar">
        <div><small>CARD HOLDER</small><b>{holder.toUpperCase()}</b></div>
        <div><small>EXPIRES</small><b>{account.card.expiry}</b></div>
        <button type="button" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
      </div>
    </div>
  );
}

function Accounts({ token, onToken, logout }) {
  const [me, setMe] = useState({ name: '' });
  const [banks, setBanks] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [fds, setFds] = useState([]);
  const [tab, setTab] = useState('overview');
  const [opened, setOpened] = useState(null);
  const [statement, setStatement] = useState(null);
  const [emailSaved, setEmailSaved] = useState(false);
  const [pendingEmail, setPendingEmail] = useState(null);
  const [newAcctType, setNewAcctType] = useState('SAVINGS');
  const [copiedKey, setCopiedKey] = useState('');
  const [error, run] = useRun(logout);
  // Keep wrong-password errors inline on security forms instead of kicking the user out
  const [secError, runSec] = useRun();

  const load = useCallback(async () => {
    const data = await api('/bank/bootstrap', { token });
    setMe(data.me); setBanks(data.banks); setAccounts(data.accounts); setFds(data.fds);
  }, [token]);
  useEffect(() => { run(load); }, [load]);

  const copy = (key, text) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? '' : curr)), 1600);
  };

  const open = (bankCode) => run(async () => {
    setOpened(await api('/bank/accounts', { token, body: { bankCode, accountType: newAcctType } }));
    await load();
  });
  const saveDob = (e) => {
    const { dob, password } = formData(e);
    runSec(async () => {
      await api('/bank/dob', { token, body: { dob, password } });
      setMe((c) => ({ ...c, hasDob: true }));
    });
  };
  const sendEmailOtp = (e) => {
    const { email, password } = formData(e);
    runSec(async () => {
      const normalized = email.trim().toLowerCase();
      setEmailSaved(false);
      await api('/bank/email/otp', { token, body: { email: normalized, password } });
      setPendingEmail({ email: normalized, password });
    });
  };
  const saveEmail = (code) => {
    runSec(async () => {
      const result = await api('/bank/email', { token, body: { email: pendingEmail.email, password: pendingEmail.password, otp: code } });
      setMe((current) => ({ ...current, email: result.email }));
      setPendingEmail(null);
      setEmailSaved(true);
      if (result.token) onToken(result.token);
    });
  };
  const logoutAll = () => run(async () => {
    await api('/bank/logout-all', { token, body: {} });
    logout();
  });

  const bankName = (code) => banks.find((b) => b.code === code)?.name || code;
  const show = (a) => run(async () => setStatement({
    title: 'Account statement', subtitle: `${me.name} · ${bankName(a.bankCode)} · A/C ${a.accountNumber}`,
    ledger: await api(`/bank/accounts/${a._id}/statement`, { token }),
  }));

  const free = banks.filter((b) => !accounts.some((a) => a.bankCode === b.code));
  const totalBalance = accounts.reduce((sum, a) => sum + a.balancePaise, 0);
  const activeFds = fds.filter((f) => f.status === 'active');
  const fdTotal = activeFds.reduce((sum, f) => sum + f.principalPaise, 0);
  const firstName = me.name ? me.name.trim().split(/\s+/)[0] : '';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="bank-portal">
      <div className="bank-topbar">
        <div className="bank-topbar-inner">
          <Logo />
          <div className="bank-topbar-actions">
            <a className="topbar-cta" href="/upi">Open UPI app →</a>
            <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
            <button type="button" className="ghost sm-btn" onClick={logout}>Log out</button>
          </div>
        </div>
      </div>

      <main className="bank-app bank-wide">
        {/* Portfolio summary band */}
        <section className="bank-hero-band">
          <div className="welcome bank-welcome">
            <small>{firstName ? `${greeting}, ${firstName}` : 'PaySphere Demo Bank'}</small>
            <b>{rupees(totalBalance)}</b>
            <span className="bank-welcome-meta">
              <span>{accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}</span>
              <span>•</span>
              <span>Demo balances only</span>
            </span>
          </div>

          <div className="bank-kpis">
            <div className="bank-kpi">
              <span className="kpi-icon tone-sky"><Icon name="bank" /></span>
              <div><small>Active accounts</small><b>{accounts.filter((a) => a.status === 'active').length} / {banks.length || 3}</b></div>
            </div>
            <div className="bank-kpi">
              <span className="kpi-icon tone-teal"><Icon name="cash" /></span>
              <div><small>Locked in FDs</small><b>{rupees(fdTotal)}</b></div>
            </div>
            <div className="bank-kpi">
              <span className="kpi-icon tone-indigo"><Icon name="shield" /></span>
              <div><small>UPI login email</small><b>{me.email ? 'Connected' : 'Not set'}</b></div>
            </div>
          </div>
        </section>

        {/* Section tabs */}
        <div className="bank-tabs" role="tablist" aria-label="Banking sections">
          {[['overview', 'Overview'], ['accounts', 'Accounts & cards'], ['fds', 'Fixed deposits'], ['security', 'Profile & security']].map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>

        {error && <p className="error">{error}</p>}
        {opened && (
          <section className="card notice opened-card">
            <div className="bar">
              <h2>Account opened</h2>
              <button type="button" className="ghost sm-btn" onClick={() => setOpened(null)}>Dismiss</button>
            </div>
            <div className="opened-details">
              <div><small>Card number</small><b className="mono">{group(opened.card.number)}</b></div>
              <div><small>Expiry</small><b className="mono">{opened.card.expiry}</b></div>
              <div><small>CVV (shown once)</small><b className="mono">{opened.card.cvv}</b></div>
              <div><small>Account / IFSC</small><b className="mono">{opened.accountNumber} · {opened.ifsc}</b></div>
            </div>
          </section>
        )}

        {/* Overview tab */}
        {tab === 'overview' && (
          <div className="bank-overview-grid">
            <div className="bank-col bank-overview-accounts">
              <div className="section-head">
                <h2>Your accounts</h2>
                {accounts.length > 0 && <button type="button" className="quiet-link" onClick={() => setTab('accounts')}>Manage cards →</button>}
              </div>
              {accounts.length === 0 ? (
                <section className="card empty-bank">
                  <span className="kpi-icon tone-sky"><Icon name="bank" /></span>
                  <h2>No bank accounts yet</h2>
                  <p className="muted">Open your first demo bank account on the right to get an account number, IFSC, and virtual debit card.</p>
                </section>
              ) : (
                <div className="bank-accounts-grid overview-accounts-grid">
                {accounts.map((a) => (
                  <section className="card bank-account-card" key={a._id}>
                    <DebitCard account={a} bankName={bankName(a.bankCode)} holder={me.name} />
                    <div className="account-card-details">
                      <div className="account-info-row">
                        <div>
                          <small className="muted">Available balance</small>
                          <p className="balance">{rupees(a.balancePaise)}</p>
                        </div>
                        <span className={a.status === 'active' ? 'badge ok' : 'badge bad'}>{a.status}</span>
                      </div>
                      <dl className="acct-dl">
                        <dt>Account number</dt><dd>{a.accountNumber}</dd>
                        <dt>Account type</dt><dd>{a.accountType || 'SAVINGS'}</dd>
                        <dt>IFSC</dt><dd>{a.ifsc}</dd>
                      </dl>
                    </div>
                    <div className="actions">
                      <button type="button" onClick={() => show(a)}>Bank statement</button>
                      <button type="button" className="ghost" onClick={() => copy(a._id, `A/C ${a.accountNumber}, IFSC ${a.ifsc}`)}>
                        {copiedKey === a._id ? 'Copied!' : 'Copy details'}
                      </button>
                    </div>
                  </section>
                ))}
                </div>
              )}
            </div>

            <div className="bank-col">
              {free.length > 0 && (
                <section className="card">
                  <div className="section-head tight">
                    <h2>Open a bank account</h2>
                    <span className="badge">{free.length} available</span>
                  </div>
                  <div className="segmented acct-type-pick" role="group" aria-label="Account type">
                    <button type="button" className={newAcctType === 'SAVINGS' ? 'on' : ''} onClick={() => setNewAcctType('SAVINGS')}>Savings</button>
                    <button type="button" className={newAcctType === 'CURRENT' ? 'on' : ''} onClick={() => setNewAcctType('CURRENT')}>Current</button>
                  </div>
                  <div className="open-bank-list">
                    {free.map((b) => (
                      <div className="open-bank-row" key={b.code}>
                        <span className={`bank-emblem ${b.code}`}>{b.code}</span>
                        <div><b>{b.name}</b><small>Instant virtual debit card</small></div>
                        <button type="button" className="ghost sm-btn" onClick={() => open(b.code)}>+ Open</button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="card overview-fd-card">
                <div className="section-head tight">
                  <h2>Fixed deposits</h2>
                  <button type="button" className="quiet-link" onClick={() => setTab('fds')}>View all →</button>
                </div>
                <p className="muted">Earn 6% simple annual interest across 3, 6, or 12 month terms.</p>
                <div className="mini-stat-grid">
                  <div className="mini-stat"><small>Active FDs</small><b>{activeFds.length}</b></div>
                  <div className="mini-stat"><small>Total locked</small><b>{rupees(fdTotal)}</b></div>
                </div>
                <button type="button" className="ghost" disabled={!accounts.some((a) => a.status === 'active')} onClick={() => setTab('fds')}>
                  Open a fixed deposit
                </button>
              </section>

              <section className="card">
                <div className="section-head tight">
                  <h2>Account security</h2>
                  <button type="button" className="quiet-link" onClick={() => setTab('security')}>Manage →</button>
                </div>
                <div className="sec-checklist">
                  <div><span>Date of birth (18+)</span><span className={`badge ${me.hasDob ? 'ok' : ''}`}>{me.hasDob ? 'Verified' : 'Needed'}</span></div>
                  <div><span>UPI login email</span><span className={`badge ${me.email ? 'ok' : ''}`}>{me.email ? 'Set' : 'Missing'}</span></div>
                </div>
                <p className="muted">Changing your UPI email requires your bank password plus a verification code sent to the new inbox.</p>
              </section>
            </div>
          </div>
        )}

        {/* Accounts & Cards tab */}
        {tab === 'accounts' && (
          <div className="bank-col">
            <div className="bank-accounts-grid">
              {accounts.map((a) => (
                <section className="card bank-account-card" key={a._id}>
                  <DebitCard account={a} bankName={bankName(a.bankCode)} holder={me.name} />
                  <div className="account-info-row">
                    <div>
                      <small className="muted">Available balance</small>
                      <p className="balance">{rupees(a.balancePaise)}</p>
                    </div>
                    <span className={a.status === 'active' ? 'badge ok' : 'badge bad'}>{a.status}</span>
                  </div>
                  <dl className="acct-dl">
                    <dt>Account number</dt><dd>{a.accountNumber}</dd>
                    <dt>Account type</dt><dd>{a.accountType || 'SAVINGS'}</dd>
                    <dt>IFSC</dt><dd>{a.ifsc}</dd>
                    <dt>Card expires</dt><dd>{a.card.expiry}</dd>
                  </dl>
                  <div className="actions">
                    <button type="button" onClick={() => show(a)}>Bank statement</button>
                    <button type="button" className="ghost" onClick={() => copy(`card-${a._id}`, a.card.number)}>
                      {copiedKey === `card-${a._id}` ? 'Card copied!' : 'Copy card no.'}
                    </button>
                    <button type="button" className="ghost" onClick={() => copy(a._id, `A/C ${a.accountNumber}, IFSC ${a.ifsc}`)}>
                      {copiedKey === a._id ? 'Copied!' : 'Copy A/C'}
                    </button>
                  </div>
                </section>
              ))}
            </div>
            {free.length > 0 && (
              <section className="card">
                <h2>Add another demo bank</h2>
                <div className="segmented acct-type-pick" role="group" aria-label="Account type">
                  <button type="button" className={newAcctType === 'SAVINGS' ? 'on' : ''} onClick={() => setNewAcctType('SAVINGS')}>Savings</button>
                  <button type="button" className={newAcctType === 'CURRENT' ? 'on' : ''} onClick={() => setNewAcctType('CURRENT')}>Current</button>
                </div>
                <div className="open-bank-list">
                  {free.map((b) => (
                    <div className="open-bank-row" key={b.code}>
                      <span className={`bank-emblem ${b.code}`}>{b.code}</span>
                      <div><b>{b.name}</b><small>One account per bank · instant IFSC &amp; debit card</small></div>
                      <button type="button" onClick={() => open(b.code)}>Open account</button>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* Fixed Deposits tab */}
        {tab === 'fds' && (
          <FixedDeposits token={token} accounts={accounts} initialItems={fds} logout={logout} onChanged={load} />
        )}

        {/* Profile & Security tab */}
        {tab === 'security' && (
          <div className="bank-overview-grid">
            <div className="bank-col">
              <section className="card">
                <h2>Profile summary</h2>
                <dl className="acct-dl">
                  <dt>Name</dt><dd>{me.name}</dd>
                  <dt>Mobile</dt><dd>{me.mobile}</dd>
                  <dt>UPI email</dt><dd>{me.email || 'Not set'}</dd>
                  <dt>Age check (18+)</dt><dd>{me.hasDob ? 'Verified' : 'Pending'}</dd>
                </dl>
              </section>

              {me.name && !me.hasDob && (
                <form className="card" onSubmit={saveDob}>
                  <h2>Add date of birth</h2>
                  <p className="muted">UPI is only for people aged 18 or older. This can be saved once.</p>
                  <label className="field">Date of birth
                    <input name="dob" type="date" min="1900-01-01" max={new Date().toISOString().slice(0, 10)} required />
                  </label>
                  <label className="field">Bank password
                    <input name="password" type="password" autoComplete="current-password" placeholder="Confirm password" required />
                  </label>
                  <button>Save date of birth</button>
                </form>
              )}

              <section className="card">
                <h2>Active sessions</h2>
                <p className="muted">Sign out from every browser and phone using this profile, including saved UPI app-lock tokens.</p>
                <button type="button" className="ghost" onClick={logoutAll}>Log out all devices</button>
              </section>
            </div>

            <div className="bank-col">
              {!pendingEmail ? (
                <form className="card" onSubmit={sendEmailOtp}>
                  <h2>Email for UPI login</h2>
                  <p className="muted">Changing your email sends a verification code to the new inbox, alerts the previous email, and signs out other sessions.</p>
                  <label className="field">Email address
                    <input name="email" type="email" autoComplete="email" defaultValue={me.email || ''} placeholder="you@example.com" required />
                  </label>
                  <label className="field">Bank password
                    <input name="password" type="password" autoComplete="current-password" placeholder="Confirm password" required />
                  </label>
                  <button>{me.email ? 'Send code to update email' : 'Send verification code'}</button>
                </form>
              ) : (
                <div className="stack">
                  <div className="card center stack">
                    <h2>Verify new email</h2>
                    <p className="muted">Enter the 6-digit code sent to <b>{pendingEmail.email}</b>.</p>
                    <OtpSlots length={6} value={pendingEmail.otp || ''} label="6-digit email OTP" />
                    <div className="actions">
                      <button type="button" className="ghost" onClick={() => setPendingEmail(null)}>Cancel</button>
                    </div>
                  </div>
                  <NumericKeypad
                    value={pendingEmail.otp || ''}
                    onChange={(code) => setPendingEmail((prev) => (prev ? { ...prev, otp: code } : prev))}
                    onSubmit={saveEmail}
                    canSubmit={(pendingEmail.otp || '').length === 6}
                    maxLength={6}
                    showLock
                    footer="Enter your 6-digit email verification code"
                    ariaLabel="Email OTP keypad"
                  />
                </div>
              )}
              {secError && <p className="error">{secError}</p>}
              {emailSaved && <p className="notice">Email updated and other sessions were signed out.</p>}
            </div>
          </div>
        )}

        {statement && <StatementView {...statement} close={() => setStatement(null)} />}
      </main>
    </div>
  );
}
