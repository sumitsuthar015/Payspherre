import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';

const estimateInterest = (principal, months) => Math.floor(principal * 600 * months / (10_000 * 12));

export default function FixedDeposits({ token, accounts, initialItems, logout, onChanged }) {
  const [items, setItems] = useState(initialItems || []);
  const [amount, setAmount] = useState('');
  const [tenureMonths, setTenureMonths] = useState(6);
  const [error, run] = useRun(logout);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => setItems(await api('/bank/fds', { token })), [token]);
  useEffect(() => {
    if (initialItems) setItems(initialItems);
    else run(load);
  }, [initialItems, load]);

  const open = (e) => {
    const values = formData(e);
    run(async () => {
      setMessage('');
      const amountPaise = Math.round(Number(amount) * 100);
      await api('/bank/fds', { token, body: { accountId: values.accountId, amountPaise, tenureMonths: Number(tenureMonths) } });
      setAmount('');
      setMessage('Demo fixed deposit opened');
      await load();
      onChanged();
    });
  };

  const closeFd = (item) => run(async () => {
    const result = await api(`/bank/fds/${item._id}/close`, { token, body: {} });
    setMessage(`FD matured · ${rupees(result.interestPaise)} interest credited`);
    await load();
    onChanged();
  });

  const activeAccounts = accounts.filter((a) => a.status === 'active');
  const activeItems = items.filter((f) => f.status === 'active');
  const totalPrincipal = activeItems.reduce((s, f) => s + f.principalPaise, 0);
  const totalEstInterest = activeItems.reduce((s, f) => s + estimateInterest(f.principalPaise, f.tenureMonths), 0);

  const previewPaise = Number.isFinite(Number(amount)) && Number(amount) >= 100 ? Math.round(Number(amount) * 100) : 0;
  const previewInterest = previewPaise ? estimateInterest(previewPaise, tenureMonths) : 0;
  const previewDate = new Date();
  previewDate.setMonth(previewDate.getMonth() + tenureMonths);

  return (
    <section className="fd-section">
      <div className="bank-kpis fd-kpis">
        <div className="bank-kpi"><div><small>Active FDs</small><b>{activeItems.length}</b></div></div>
        <div className="bank-kpi"><div><small>Locked principal</small><b>{rupees(totalPrincipal)}</b></div></div>
        <div className="bank-kpi"><div><small>Projected interest (6% p.a.)</small><b className="in">+{rupees(totalEstInterest)}</b></div></div>
      </div>

      <div className="bank-overview-grid">
        <div className="bank-col">
          {items.length === 0 ? (
            <section className="card">
              <h2>No fixed deposits yet</h2>
              <p className="muted">Start with ₹100 or more to lock demo funds at 6% simple annual interest.</p>
            </section>
          ) : (
            <div className="fd-stack">
              {items.map((fd) => {
                const start = new Date(fd.createdAt).getTime();
                const end = new Date(fd.maturityAt).getTime();
                const matured = end <= Date.now();
                const pct = fd.status === 'closed' || matured ? 100 : Math.min(99, Math.max(4, Math.round(((Date.now() - start) / Math.max(1, end - start)) * 100)));
                const interest = fd.status === 'closed' ? fd.interestPaise : estimateInterest(fd.principalPaise, fd.tenureMonths);
                return (
                  <article className="card fd-card" key={fd._id}>
                    <div className="bar">
                      <div>
                        <b>{fd.tenureMonths}-month fixed deposit</b>
                        <small className="muted">Matures {new Date(fd.maturityAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}</small>
                      </div>
                      <span className={`badge ${fd.status === 'closed' || matured ? 'ok' : ''}`}>
                        {fd.status === 'closed' ? 'Closed' : matured ? 'Matured' : 'Active'}
                      </span>
                    </div>
                    <div className="fd-amounts">
                      <div><small className="muted">Principal</small><p className="balance">{rupees(fd.principalPaise)}</p></div>
                      <div className="fd-right">
                        <small className="muted">{fd.status === 'closed' ? 'Interest credited' : 'Est. interest'}</small>
                        <b className="in">+{rupees(interest)}</b>
                      </div>
                    </div>
                    <div className="fd-progress" aria-label={`Progress ${pct}%`}><i style={{ width: `${pct}%` }} /></div>
                    {fd.status === 'active' && matured && (
                      <button type="button" onClick={() => closeFd(fd)}>Close FD &amp; credit funds</button>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <form className="card fd-form" onSubmit={open}>
          <h2>Open a fixed deposit</h2>
          <p className="muted">6% simple interest per year. The principal is locked until maturity.</p>
          <div className="fd-fields">
            <label className="field">Amount (₹)
              <input name="amount" type="number" inputMode="decimal" enterKeyHint="done" min="100" max="1000000" step="0.01" placeholder="Minimum ₹100" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </label>
            <label className="field">Term
              <select name="tenureMonths" value={tenureMonths} onChange={(e) => setTenureMonths(Number(e.target.value))}>
                <option value={3}>3 months</option>
                <option value={6}>6 months</option>
                <option value={12}>12 months</option>
              </select>
            </label>
            <label className="field">From account
              <select name="accountId" required>
                {activeAccounts.map((a) => (
                  <option key={a._id} value={a._id}>{a.bankCode} •••• {a.accountNumber.slice(-4)} · {rupees(a.balancePaise)}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="fd-preview">
            <div><small>Estimated interest</small><b className="in">+{rupees(previewInterest)}</b></div>
            <div><small>Maturity value</small><b>{rupees(previewPaise + previewInterest)}</b></div>
            <div><small>Est. maturity date</small><b>{previewDate.toLocaleDateString('en-IN', { dateStyle: 'medium' })}</b></div>
          </div>
          {error && <p className="error">{error}</p>}
          {message && <p className="notice">{message}</p>}
          <button disabled={!activeAccounts.length}>Open demo FD</button>
        </form>
      </div>
    </section>
  );
}
