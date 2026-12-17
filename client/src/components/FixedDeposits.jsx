import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';

const estimateInterest = (principal, months) => Math.floor(principal * 600 * months / (10_000 * 12));

export default function FixedDeposits({ token, accounts, logout, onChanged }) {
  const [items, setItems] = useState([]);
  const [error, run] = useRun(logout);
  const [message, setMessage] = useState('');
  const load = useCallback(async () => setItems(await api('/bank/fds', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const open = (e) => {
    const values = formData(e);
    run(async () => {
      setMessage('');
      const amountPaise = Math.round(Number(values.amount) * 100);
      await api('/bank/fds', { token, body: { accountId: values.accountId, amountPaise, tenureMonths: Number(values.tenureMonths) } });
      e.target.reset(); setMessage('Demo fixed deposit opened'); await load(); onChanged();
    });
  };

  const closeFd = (item) => run(async () => {
    const result = await api(`/bank/fds/${item._id}/close`, { token, body: {} });
    setMessage(`FD matured · ${rupees(result.interestPaise)} interest credited`); await load(); onChanged();
  });
  const activeAccounts = accounts.filter((a) => a.status === 'active');

  return <section className="fd-section">
    <div className="fd-intro"><h2>Demo fixed deposits</h2><p>6% simple annual interest · money is locked until maturity</p></div>
    {items.length > 0 && <div className="account-grid fd-grid">{items.map((fd) => {
      const matured = new Date(fd.maturityAt) <= new Date();
      return <article className="card fd-card" key={fd._id}>
        <div className="bar"><b>{fd.tenureMonths}-month FD</b><span className={`badge ${fd.status === 'closed' ? 'ok' : matured ? 'ok' : ''}`}>{fd.status === 'closed' ? 'Closed' : matured ? 'Matured' : 'Active'}</span></div>
        <p className="balance">{rupees(fd.principalPaise)}</p>
        <p className="muted">Maturity {new Date(fd.maturityAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}</p>
        {fd.status === 'closed' ? <p className="in">Interest credited: {rupees(fd.interestPaise)}</p> : <p className="muted">Estimated interest: {rupees(estimateInterest(fd.principalPaise, fd.tenureMonths))}</p>}
        {fd.status === 'active' && matured && <button onClick={() => closeFd(fd)}>Close FD &amp; credit funds</button>}
      </article>;
    })}</div>}
    <form className="card fd-form" onSubmit={open}>
      <h3>Open a fixed deposit</h3>
      <p className="muted">Demo rate: 6% simple interest per year. The principal leaves your available balance now.</p>
      <div className="fd-fields">
        <label>Amount (₹)<input name="amount" type="number" min="100" max="1000000" step="0.01" placeholder="Minimum ₹100" required /></label>
        <label>Term<select name="tenureMonths" defaultValue="3"><option value="3">3 months</option><option value="6">6 months</option><option value="12">12 months</option></select></label>
        <label>From account<select name="accountId" required>{activeAccounts.map((a) => <option key={a._id} value={a._id}>{a.bankCode} ···· {a.accountNumber.slice(-4)} · {rupees(a.balancePaise)}</option>)}</select></label>
      </div>
      {error && <p className="error">{error}</p>}{message && <p className="notice">{message}</p>}
      <button disabled={!activeAccounts.length}>Open demo FD</button>
    </form>
  </section>;
}
