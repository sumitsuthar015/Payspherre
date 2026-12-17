import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData, Header } from '../lib/ui.jsx';
import StatementView from '../components/StatementView.jsx';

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
        <input name="username" placeholder="Staff username" required />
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
  const [customers, setCustomers] = useState([]);
  const [staff, setStaff] = useState([]);
  const [audit, setAudit] = useState([]);
  const [reports, setReports] = useState([]);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [tab, setTab] = useState('requests');
  const [query, setQuery] = useState('');
  const [statement, setStatement] = useState(null);
  const [error, run] = useRun(logout);

  const load = useCallback(async () => {
    const [allAccounts, allDeposits, allCustomers] = await Promise.all([
      api('/admin/accounts', { token }), api('/admin/deposits', { token }), api('/admin/customers', { token }),
    ]);
    setAccounts(allAccounts); setDeposits(allDeposits); setCustomers(allCustomers);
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

  const openAdminTab = (next) => {
    setTab(next);
    if (next === 'staff') run(async () => setStaff(await api('/admin/staff', { token })));
    if (next === 'audit') run(async () => setAudit(await api('/admin/audit', { token })));
    if (next === 'reports') run(async () => setReports(await api('/admin/reports/daily?days=14', { token })));
  };
  const saveCustomer = (e) => {
    const values = formData(e);
    run(async () => {
      await api(`/admin/customers/${editingCustomer.id}/update`, { token, body: values });
      setEditingCustomer(null); await load();
    });
  };
  const createStaff = (e) => {
    const values = formData(e);
    const form = e.target;
    run(async () => {
      await api('/admin/staff', { token, body: values });
      form.reset(); setStaff(await api('/admin/staff', { token }));
    });
  };

  const pending = deposits.filter((d) => d.status === 'pending').length;
  const shown = accounts.filter((a) =>
    `${a.customer?.name} ${a.customer?.mobile} ${a.accountNumber}`.toLowerCase().includes(query.toLowerCase()));
  const shownCustomers = customers.filter((c) => `${c.name} ${c.mobile}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <main className="bank-app wide">
      <Header title={`Bank ${role}`} logout={logout} />
      <div className="stat-row">
        <div className="stat"><small>Accounts</small><b>{accounts.length}</b></div>
        <div className="stat"><small>Total deposits held</small><b>{rupees(accounts.reduce((s, a) => s + a.balancePaise, 0))}</b></div>
        <div className="stat"><small>Pending requests</small><b>{pending}</b></div>
      </div>
      <div className="tabs">
        <button className={tab === 'requests' ? 'on' : ''} onClick={() => openAdminTab('requests')}>Deposit requests</button>
        <button className={tab === 'accounts' ? 'on' : ''} onClick={() => openAdminTab('accounts')}>Accounts</button>
        <button className={tab === 'customers' ? 'on' : ''} onClick={() => openAdminTab('customers')}>Customers</button>
        <button className={tab === 'reports' ? 'on' : ''} onClick={() => openAdminTab('reports')}>Daily reports</button>
        {role === 'manager' && <>
          <button className={tab === 'staff' ? 'on' : ''} onClick={() => openAdminTab('staff')}>Staff</button>
          <button className={tab === 'audit' ? 'on' : ''} onClick={() => openAdminTab('audit')}>Audit log</button>
        </>}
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
      {tab === 'customers' && (
        <section className="card admin-panel">
          <div className="bar"><h2>Customers</h2><span className="badge">{customers.length}</span></div>
          <input className="search" placeholder="Search customer name or mobile" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="table-wrap"><table><thead><tr><th>Name</th><th>Mobile</th><th>Accounts</th><th>Joined</th>{role === 'manager' && <th>Action</th>}</tr></thead>
            <tbody>{shownCustomers.map((c) => <tr key={c.id}><td>{c.name}{c.isMerchant && <small className="badge">Merchant</small>}</td><td>{c.mobile}</td><td>{c.accountCount}</td><td>{new Date(c.createdAt).toLocaleDateString('en-IN')}</td>{role === 'manager' && <td><button className="ghost" onClick={() => setEditingCustomer(c)}>Edit</button></td>}</tr>)}</tbody>
          </table></div>
          {editingCustomer && <form className="card edit-customer" onSubmit={saveCustomer}>
            <div className="bar"><h2>Edit customer</h2><button type="button" className="ghost" onClick={() => setEditingCustomer(null)}>Close</button></div>
            <label>Name<input name="name" defaultValue={editingCustomer.name} maxLength={80} required /></label>
            <label>Mobile<input name="mobile" defaultValue={editingCustomer.mobile} inputMode="numeric" pattern="\d{10}" required /></label>
            <button>Save customer</button>
          </form>}
        </section>
      )}
      {tab === 'reports' && (
        <section className="card admin-panel">
          <div className="bar"><h2>Daily deposits &amp; transactions</h2><button className="ghost" onClick={() => run(async () => setReports(await api('/admin/reports/daily?days=14', { token })))}>Refresh</button></div>
          <div className="table-wrap"><table><thead><tr><th>Date</th><th>Deposits</th><th>Deposit total</th><th>Transactions</th><th>Successful</th><th>Failed</th><th>Sent total</th></tr></thead>
            <tbody>{reports.map((r) => <tr key={r.date}><td>{new Date(`${r.date}T00:00:00`).toLocaleDateString('en-IN')}</td><td>{r.depositCount}</td><td>{rupees(r.depositsPaise)}</td><td>{r.transactionCount}</td><td>{r.successfulCount}</td><td>{r.failedCount}</td><td>{rupees(r.transactionPaise)}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}
      {tab === 'staff' && role === 'manager' && (
        <>
          <form className="card" onSubmit={createStaff}>
            <h2>Create staff account</h2>
            <input name="username" placeholder="Username" minLength={3} maxLength={30} required />
            <input name="password" type="password" placeholder="Temporary password (8+ characters)" minLength={8} required />
            <select name="role" defaultValue="employee"><option value="employee">Employee</option><option value="manager">Manager</option></select>
            <button>Create staff</button>
          </form>
          <section className="card"><h2>Staff users</h2><ul>{staff.map((s) => <li key={s._id}><span><b>{s.username}</b><small>Created {new Date(s.createdAt).toLocaleDateString('en-IN')}</small></span><span className="badge">{s.role}</span></li>)}</ul></section>
        </>
      )}
      {tab === 'audit' && role === 'manager' && (
        <section className="card"><div className="bar"><h2>Manager audit log</h2><button className="ghost" onClick={() => run(async () => setAudit(await api('/admin/audit', { token })))}>Refresh</button></div>
          {audit.length === 0 ? <p className="muted">No staff actions recorded yet</p> : <ul className="audit-list">{audit.map((item) => <li key={item._id}>
            <span><b>{item.summary}</b><small>{item.actor?.username} · {new Date(item.createdAt).toLocaleString('en-IN')}</small><small>{item.action} · {item.entityType} {item.entityId}</small></span>
          </li>)}</ul>}
        </section>
      )}
      {statement && <StatementView {...statement} close={() => setStatement(null)} />}
    </main>
  );
}
