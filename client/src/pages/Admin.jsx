import { useCallback, useEffect, useRef, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';
import { useDebouncedValue } from '../lib/useDebounce.js';
import { promptInstall, subscribeInstallState } from '../lib/pwa.js';
import { Logo } from '../components/Shell.jsx';
import StatementView from '../components/StatementView.jsx';
import { TransactionsTab, DisputesTab, AdjustmentsTab, ReconcileSimTab, ContainersTab } from '../components/StaffOps.jsx';

export default function Admin() {
  const [user, setUser] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('staff')); } catch { return null; }
  });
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
    <main className="staff-login-wrap">
      <div className="staff-login-card">
        <div className="bar"><Logo /><span className="role-pill">Staff</span></div>
        <form className="card" onSubmit={submit}>
          <h2>Bank staff sign in</h2>
          <p className="muted">Authorized bank employees and managers only.</p>
          <label className="field">Username<input name="username" placeholder="Staff username" autoComplete="username" required /></label>
          <label className="field">Password<input name="password" type="password" placeholder="Password" autoComplete="current-password" required /></label>
          {error && <p className="error">{error}</p>}
          <button className="full-btn">Log in</button>
        </form>
      </div>
    </main>
  );
}

function Dashboard({ id: staffId, token, role, logout }) {
  const [accounts, setAccounts] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [staff, setStaff] = useState([]);
  const [audit, setAudit] = useState([]);
  const [reports, setReports] = useState([]);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [editMerchant, setEditMerchant] = useState(false);
  const [notice, setNotice] = useState('');
  const editRef = useRef(null);
  const [tab, setTab] = useState('requests');
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, 200);
  const [statement, setStatement] = useState(null);
  const [installState, setInstallState] = useState({ canInstall: false });
  const [error, run] = useRun(logout);
  useEffect(() => subscribeInstallState(setInstallState), []);

  const load = useCallback(async () => {
    const data = await api('/admin/bootstrap', { token });
    setAccounts(data.accounts); setDeposits(data.deposits); setCustomers(data.customers);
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
    setQuery('');
    setNotice('');
    if (next !== 'customers') setEditingCustomer(null);
    if (next === 'staff') run(async () => setStaff(await api('/admin/staff', { token })));
    if (next === 'audit') run(async () => setAudit(await api('/admin/audit', { token })));
    if (next === 'reports') run(async () => setReports(await api('/admin/reports/daily?days=14', { token })));
  };
  const startEdit = (customer) => {
    setNotice('');
    setEditingCustomer(customer);
    setEditMerchant(Boolean(customer.isMerchant));
    requestAnimationFrame(() => editRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const saveCustomer = (e) => {
    const values = formData(e);
    run(async () => {
      setNotice('');
      await api(`/admin/customers/${editingCustomer.id}/update`, {
        token,
        body: {
          name: values.name,
          mobile: values.mobile,
          email: values.email || '',
          dob: values.dob || '',
          isMerchant: editMerchant,
          merchantCategory: editMerchant ? (values.merchantCategory || '') : '',
          merchantDescription: editMerchant ? (values.merchantDescription || '') : '',
        },
      });
      setEditingCustomer(null);
      setNotice(`Updated ${values.name}`);
      await load();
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
    `${a.customer?.name} ${a.customer?.mobile} ${a.accountNumber}`.toLowerCase().includes(debouncedQuery.toLowerCase()));
  const shownCustomers = customers.filter((c) => `${c.name} ${c.mobile} ${c.email || ''}`.toLowerCase().includes(debouncedQuery.toLowerCase()));

  return (
    <div className="bank-portal">
      <div className="bank-topbar">
        <div className="bank-topbar-inner">
          <div className="bar"><Logo /><span className="role-pill">{role}</span></div>
          <div className="bank-topbar-actions">
            {installState.canInstall && <button type="button" className="sm-btn" onClick={() => promptInstall()}>Install app</button>}
            <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
            <button type="button" className="ghost sm-btn" onClick={() => run(async () => { await api('/admin/logout-all', { token, body: {} }); logout(); })}>Log out all</button>
            <button type="button" className="ghost sm-btn" onClick={logout}>Log out</button>
          </div>
        </div>
      </div>

      <main className="bank-app bank-wide">
        <div className="stat-row">
          <div className="stat"><small>Accounts</small><b>{accounts.length}</b></div>
          <div className="stat"><small>Total deposits held</small><b>{rupees(accounts.reduce((s, a) => s + a.balancePaise, 0))}</b></div>
          <div className="stat"><small>Pending requests</small><b>{pending}</b></div>
        </div>
        <div className="bank-tabs" role="tablist" aria-label="Staff sections">
          <button type="button" role="tab" aria-selected={tab === 'requests'} className={tab === 'requests' ? 'on' : ''} onClick={() => openAdminTab('requests')}>Deposit requests</button>
          <button type="button" role="tab" aria-selected={tab === 'transactions'} className={tab === 'transactions' ? 'on' : ''} onClick={() => openAdminTab('transactions')}>Transactions</button>
          <button type="button" role="tab" aria-selected={tab === 'disputes'} className={tab === 'disputes' ? 'on' : ''} onClick={() => openAdminTab('disputes')}>Disputes &amp; flags</button>
          <button type="button" role="tab" aria-selected={tab === 'adjustments'} className={tab === 'adjustments' ? 'on' : ''} onClick={() => openAdminTab('adjustments')}>Adjustments</button>
          <button type="button" role="tab" aria-selected={tab === 'reconcile'} className={tab === 'reconcile' ? 'on' : ''} onClick={() => openAdminTab('reconcile')}>Reconcile &amp; Sim</button>
          <button type="button" role="tab" aria-selected={tab === 'containers'} className={tab === 'containers' ? 'on' : ''} onClick={() => openAdminTab('containers')}>Containers</button>
          <button type="button" role="tab" aria-selected={tab === 'accounts'} className={tab === 'accounts' ? 'on' : ''} onClick={() => openAdminTab('accounts')}>Accounts</button>
          <button type="button" role="tab" aria-selected={tab === 'customers'} className={tab === 'customers' ? 'on' : ''} onClick={() => openAdminTab('customers')}>Customers</button>
          <button type="button" role="tab" aria-selected={tab === 'reports'} className={tab === 'reports' ? 'on' : ''} onClick={() => openAdminTab('reports')}>Daily reports</button>
          {role === 'manager' && <>
            <button type="button" role="tab" aria-selected={tab === 'staff'} className={tab === 'staff' ? 'on' : ''} onClick={() => openAdminTab('staff')}>Staff</button>
            <button type="button" role="tab" aria-selected={tab === 'audit'} className={tab === 'audit' ? 'on' : ''} onClick={() => openAdminTab('audit')}>Audit log</button>
          </>}
        </div>
        {error && <p className="error">{error}</p>}

      {tab === 'transactions' && <TransactionsTab token={token} logout={logout} />}
      {tab === 'disputes' && <DisputesTab token={token} role={role} logout={logout} onRefreshAccounts={() => run(load)} />}
      {tab === 'adjustments' && <AdjustmentsTab token={token} role={role} staffId={staffId} accounts={accounts} logout={logout} onRefreshAccounts={() => run(load)} />}
      {tab === 'reconcile' && <ReconcileSimTab token={token} role={role} logout={logout} />}
      {tab === 'containers' && <ContainersTab token={token} logout={logout} />}

      {tab === 'requests' && (
        <>
          {role === 'employee' && (
            <form className="card" onSubmit={request}>
              <h2>Request a deposit</h2>
              <select name="accountNumber" required>
                {accounts.map((a) => <option key={a._id} value={a.accountNumber}>{a.customer?.name} · {a.accountNumber}</option>)}
              </select>
              <input name="amount" type="number" inputMode="decimal" enterKeyHint="done" min="1" max="1000000" step="0.01" placeholder="Amount in rupees" required />
              <button>Send to manager</button>
            </form>
          )}
          <section className="card">
            <h2>Deposit requests</h2>
            {deposits.length === 0 && <p className="muted">None yet</p>}
            <ul className="admin-list">{deposits.map((d) => (
              <li key={d._id}>
                <span><b>{rupees(d.amountPaise)}</b><small>A/C {d.account?.accountNumber} · {new Date(d.createdAt).toLocaleString('en-IN')}</small></span>
                <span className="row-actions">
                  <span className={`badge ${d.status === 'approved' ? 'ok' : d.status === 'rejected' ? 'bad' : ''}`}>{d.status}</span>
                  {role === 'manager' && d.status === 'pending' && (
                    <>
                      <button type="button" className="sm-btn" onClick={() => post(`/admin/deposits/${d._id}/approve`)}>Approve</button>
                      <button type="button" className="ghost sm-btn" onClick={() => post(`/admin/deposits/${d._id}/reject`)}>Reject</button>
                    </>
                  )}
                </span>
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
          {notice && <p className="notice">{notice}</p>}
          {editingCustomer && (
            <form key={editingCustomer.id} ref={editRef} className="card edit-customer" onSubmit={saveCustomer}>
              <div className="bar">
                <h2>Edit customer · {editingCustomer.name}</h2>
                <button type="button" className="ghost sm-btn" onClick={() => setEditingCustomer(null)}>Cancel</button>
              </div>
              <div className="edit-customer-grid">
                <label>Name<input name="name" defaultValue={editingCustomer.name} maxLength={80} required autoFocus /></label>
                <label>Mobile<input name="mobile" defaultValue={editingCustomer.mobile} inputMode="numeric" pattern="\d{10}" required /></label>
                <label>Email (UPI login)<input name="email" type="email" defaultValue={editingCustomer.email || ''} placeholder="you@example.com" /></label>
                <label>Date of birth (18+)<input name="dob" type="date" min="1900-01-01" max={new Date().toISOString().slice(0, 10)} defaultValue={editingCustomer.dob || ''} /></label>
              </div>
              <label className="merchant-toggle">
                <input type="checkbox" checked={editMerchant} onChange={(e) => setEditMerchant(e.target.checked)} />
                <span>Merchant account</span>
              </label>
              {editMerchant && (
                <div className="edit-customer-grid">
                  <label>Merchant category<input name="merchantCategory" defaultValue={editingCustomer.merchantCategory || ''} maxLength={40} placeholder="e.g. Cafe, Groceries" /></label>
                  <label>Merchant description<input name="merchantDescription" defaultValue={editingCustomer.merchantDescription || ''} maxLength={120} placeholder="Short shop description" /></label>
                </div>
              )}
              <div className="actions">
                <button>Save customer</button>
                <button type="button" className="ghost" onClick={() => setEditingCustomer(null)}>Close</button>
              </div>
              <small className="muted">Changing mobile or email signs out the customer’s active sessions immediately.</small>
            </form>
          )}
          <input className="search" placeholder="Search customer name, mobile or email" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="table-wrap"><table><thead><tr><th>Name</th><th>Mobile</th><th>Email</th><th>DOB</th><th>Accounts</th><th>Joined</th>{role === 'manager' && <th>Action</th>}</tr></thead>
            <tbody>{shownCustomers.map((c) => (
              <tr key={c.id}>
                <td>{c.name}{c.isMerchant && <small className="badge">Merchant</small>}</td>
                <td>{c.mobile}</td>
                <td className="email-cell" title={c.email || ''}>{c.email || '—'}</td>
                <td>{c.dob || '—'}</td>
                <td>{c.accountCount}</td>
                <td>{new Date(c.createdAt).toLocaleDateString('en-IN')}</td>
                {role === 'manager' && <td><button type="button" className="ghost sm-btn" onClick={() => startEdit(c)}>Edit</button></td>}
              </tr>
            ))}</tbody>
          </table></div>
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
    </div>
  );
}
