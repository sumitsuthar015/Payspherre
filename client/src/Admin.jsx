import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData, Header } from './ui.jsx';
import StatementView from './StatementView.jsx';

export default function Admin() {
  const [user, setUser] = useState(() => JSON.parse(sessionStorage.getItem('staff')));
  const save = (u) => {
    u ? sessionStorage.setItem('staff', JSON.stringify(u)) : sessionStorage.removeItem('staff');
    setUser(u);
  };
  return user ? <Dashboard {...user} logout={() => save(null)} /> : <Login onLogin={save} />;
}

function Login({ onLogin }) {
  const [error, run] = useRun();
  const submit = (e) => {
    const body = formData(e);
    run(async () => onLogin(await api('/admin/login', { body })));
  };
  return (
    <main>
      <Header title="Bank staff" />
      <form className="card" onSubmit={submit}>
        <h2>Staff log in</h2>
        <input name="username" placeholder="employee1 or manager1" required />
        <input name="password" type="password" placeholder="Password" required />
        {error && <p className="error">{error}</p>}
        <button>Log in</button>
      </form>
    </main>
  );
}

function Dashboard({ token, role, logout }) {
  const [accounts, setAccounts] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [tab, setTab] = useState('requests');
  const [query, setQuery] = useState('');
  const [statement, setStatement] = useState(null);
  const [error, run] = useRun(logout);

  const load = useCallback(async () => {
    setAccounts(await api('/admin/accounts', { token }));
    setDeposits(await api('/admin/deposits', { token }));
  }, [token]);
  useEffect(() => { run(load); }, [load]);

  const post = (path, body = {}) => run(async () => {
    await api(path, { token, body });
    await load();
  });
  const request = (e) => {
    const { accountNumber, amount } = formData(e);
    const form = e.target;
    run(async () => {
      await api('/admin/deposits', { token, body: { accountNumber, amountPaise: Math.round(Number(amount) * 100) } });
      form.reset();
      await load();
    });
  };
  const show = (a) => run(async () => setStatement({
    title: 'Account statement', subtitle: `${a.customer?.name} · ${a.bankCode} · A/C ${a.accountNumber}`,
    ledger: await api(`/admin/accounts/${a._id}/statement`, { token }),
  }));

  const pending = deposits.filter((d) => d.status === 'pending').length;
  const shown = accounts.filter((a) =>
    `${a.customer?.name} ${a.customer?.mobile} ${a.accountNumber}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <main className="bank-app wide">
      <Header title={`Bank ${role}`} logout={logout} />
      <div className="stat-row">
        <div className="stat"><small>Accounts</small><b>{accounts.length}</b></div>
        <div className="stat"><small>Total deposits held</small><b>{rupees(accounts.reduce((s, a) => s + a.balancePaise, 0))}</b></div>
        <div className="stat"><small>Pending requests</small><b>{pending}</b></div>
      </div>
      <div className="tabs">
        <button className={tab === 'requests' ? 'on' : ''} onClick={() => setTab('requests')}>Deposit requests</button>
        <button className={tab === 'accounts' ? 'on' : ''} onClick={() => setTab('accounts')}>Accounts</button>
        <button onClick={() => run(load)}>↻ Refresh</button>
      </div>
      {error && <p className="error">{error}</p>}

      {tab === 'requests' && (
        <>
          {role === 'employee' && (
            <form className="card" onSubmit={request}>
              <h2>Request a deposit</h2>
              <select name="accountNumber" required>
                {accounts.map((a) => <option key={a._id} value={a.accountNumber}>{a.customer?.name} · {a.accountNumber}</option>)}
              </select>
              <input name="amount" type="number" min="1" max="1000000" step="0.01" placeholder="Amount in rupees" required />
              <button>Send to manager</button>
            </form>
          )}
          <section className="card">
            <h2>Deposit requests</h2>
            {deposits.length === 0 && <p className="muted">None yet</p>}
            <ul>{deposits.map((d) => (
              <li key={d._id}>
                <span><b>{rupees(d.amountPaise)}</b><small>A/C {d.account?.accountNumber} · {new Date(d.createdAt).toLocaleString('en-IN')}</small></span>
                <span className={`badge ${d.status === 'approved' ? 'ok' : d.status === 'rejected' ? 'bad' : ''}`}>{d.status}</span>
                {role === 'manager' && d.status === 'pending' && (
                  <span>
                    <button onClick={() => post(`/admin/deposits/${d._id}/approve`)}>Approve</button>
                    <button className="ghost" onClick={() => post(`/admin/deposits/${d._id}/reject`)}>Reject</button>
                  </span>
                )}
              </li>))}</ul>
          </section>
        </>
      )}

      {tab === 'accounts' && (
        <>
          <input className="search" placeholder="Search name, mobile or account number" value={query} onChange={(e) => setQuery(e.target.value)} />
          {shown.length === 0 && <p className="muted">No accounts found</p>}
          <div className="account-grid">
            {shown.map((a) => (
              <section className="card" key={a._id}>
                <div className="bar"><h2>{a.customer?.name}</h2><span className={a.status === 'active' ? 'badge ok' : 'badge bad'}>{a.status}</span></div>
                <p className="muted">{a.customer?.mobile} · {a.bankCode} · {a.accountNumber}</p>
                <p className="balance">{rupees(a.balancePaise)}</p>
                <div className="actions">
                  <button onClick={() => show(a)}>Statement</button>
                  {role === 'manager' && (
                    <button className="ghost" onClick={() => post(`/admin/accounts/${a._id}/status`, { status: a.status === 'active' ? 'frozen' : 'active' })}>
                      {a.status === 'active' ? 'Freeze' : 'Unfreeze'}
                    </button>
                  )}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
      {statement && <StatementView {...statement} close={() => setStatement(null)} />}
    </main>
  );
}
