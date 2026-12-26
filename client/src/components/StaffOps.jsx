import { useCallback, useEffect, useState } from 'react';
import { api, apiWithMeta, rupees, useRun, formData } from '../lib/ui.jsx';
import { useDebouncedValue } from '../lib/useDebounce.js';

const stamp = (d) => new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

const stampDate = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const stampTime = (d) => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
const humanize = (s = '') => s.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

const TXN_FILTERS = [
  ['ALL', 'All'],
  ['CREDIT_PENDING', 'Credit pending'],
  ['REVERSAL_PENDING', 'Reversal pending'],
  ['REVERSED', 'Reversed'],
  ['ESCALATED', 'Escalated'],
  ['FLAGGED', 'Flagged'],
  ['FAILED', 'Failed'],
];

export function TransactionsTab({ token, logout }) {
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState('');
  const debouncedQ = useDebouncedValue(q, 250);
  const [filter, setFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [paging, setPaging] = useState({ total: null, hasMore: false, limit: 25 });
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState(null);
  const [error, run] = useRun(logout);

  const load = useCallback(async (search = debouncedQ, mode = filter, targetPage = page) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(targetPage), limit: '25' });
      if (search.trim()) params.set('q', search.trim());
      if (mode === 'FLAGGED') params.set('flagged', 'true');
      else if (mode === 'ESCALATED') params.set('escalated', 'true');
      else if (mode !== 'ALL') params.set('state', mode);
      const { data, pagination } = await apiWithMeta(`/admin/transactions?${params.toString()}`, { token });
      setRows(data);
      setPaging({ total: pagination.total, hasMore: pagination.hasMore, limit: pagination.limit || 25 });
    } finally {
      setLoading(false);
    }
  }, [token, debouncedQ, filter, page]);

  useEffect(() => { run(() => load(debouncedQ, filter, page)); }, [debouncedQ, filter, page, load]);

  const inspect = (txnId) => run(async () => setDetail(await api(`/admin/transactions/${encodeURIComponent(txnId)}`, { token })));

  return (
    <section className="card admin-panel">
      <div className="bar">
        <div className="txn-head-group">
          <h2>Transactions &amp; timeline</h2>
          {paging.total !== null && <span className="txn-count-pill">{paging.total}</span>}
        </div>
        <button type="button" className="ghost sm-btn" onClick={() => run(() => load())}>Refresh</button>
      </div>
      <form className="inline-search txn-search-row" onSubmit={(e) => { e.preventDefault(); setPage(1); run(() => load(q, filter, 1)); }}>
        <input placeholder="Search txn ID (PS-...), payer, payee, or UPI ID" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <button type="submit" className="sm-btn">Search</button>
      </form>
      <div className="filter-pills txn-filters">
        {TXN_FILTERS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`chip${filter === key ? ' on' : ''}`}
            onClick={() => { setFilter(key); setPage(1); }}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}

      {detail && (
        <div className="ops-detail">
          <div className="bar">
            <h3>{detail.payment.txnId} · {detail.payment.state}</h3>
            <button type="button" className="ghost sm-btn" onClick={() => setDetail(null)}>Close</button>
          </div>
          <div className="ops-kv">
            <div><small>Amount</small><b>{rupees(detail.payment.amountPaise)}</b></div>
            <div><small>Refunded</small><b>{rupees(detail.payment.refundedPaise || 0)}</b></div>
            <div><small>Switch ref / route</small><b className="mono">{detail.payment.switchRefId || '—'}{detail.payment.remitterBankCode && detail.payment.beneficiaryBankCode ? ` (${detail.payment.remitterBankCode} → ${detail.payment.beneficiaryBankCode})` : ''}</b></div>
            <div><small>RRN / Resp code</small><b className="mono">{detail.payment.rrn || '—'} · {detail.payment.responseCode || '—'}</b></div>
            <div><small>UTR</small><b className="mono">{detail.payment.utr || '—'}</b></div>
            <div><small>Payer</small><b>{detail.payment.payerName}</b></div>
            <div><small>Payee</small><b>{detail.payment.payeeName}{detail.payment.mcc ? ` (MCC ${detail.payment.mcc})` : ''}</b></div>
            <div><small>Attempts (Credit / Rev)</small><b>{detail.payment.creditAttempts} / {detail.payment.reversalAttempts}</b></div>
            <div><small>Late compensation</small><b>{rupees(detail.payment.compensationPaidPaise || 0)}</b></div>
          </div>
          {detail.payment.riskFlags?.length > 0 && (
            <p className="notice">Risk flags (score {detail.payment.riskScore}): <b>{detail.payment.riskFlags.join(', ')}</b></p>
          )}
          {detail.payment.reason && <p className="muted">Reason: {detail.payment.reason}</p>}

          <h4>Append-only state timeline</h4>
          {detail.events.length === 0 ? <p className="muted">No events recorded.</p> : (
            <ul className="audit-list">
              {detail.events.map((ev, i) => (
                <li key={`${ev.toState}-${i}`}>
                  <span>
                    <b>{ev.fromState ? `${ev.fromState} → ${ev.toState}` : ev.toState}</b>
                    <small>{ev.actorType} · {stamp(ev.at)}{ev.reason ? ` · ${ev.reason}` : ''}</small>
                  </span>
                </li>
              ))}
            </ul>
          )}

          <h4>Signed Switch hop trace</h4>
          {!detail.messages?.length ? <p className="muted">No inter-service hops recorded (legacy transaction).</p> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Msg</th><th>Route</th><th>Status</th><th>Code</th><th>Sig</th><th>Latency</th><th>Summary</th></tr></thead>
                <tbody>
                  {detail.messages.map((m) => (
                    <tr key={m.msgId}>
                      <td className="mono">{m.msgType}</td>
                      <td className="mono">{m.source} → {m.target}</td>
                      <td><span className={`badge ${m.status === 'SUCCESS' || m.status === 'CREDITED' || m.status === 'DEBITED' ? 'ok' : m.status === 'FAILED' || m.status === 'BAD_SIG' || m.status === 'CIRCUIT_OPEN' ? 'bad' : ''}`}>{m.status || '—'}</span></td>
                      <td className="mono">{m.responseCode || '—'}</td>
                      <td>{m.verified ? 'OK' : 'FAIL'}</td>
                      <td className="mono">{m.latencyMs}ms</td>
                      <td>{m.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h4>Double-entry journal entries</h4>
          {detail.journals.length === 0 ? <p className="muted">No journal rows for this transaction.</p> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Journal</th><th>Bank</th><th>Purpose</th><th>Debit lines</th><th>Credit lines</th></tr></thead>
                <tbody>
                  {detail.journals.map((j) => (
                    <tr key={j.journalId}>
                      <td className="mono">{j.journalId}</td>
                      <td className="mono">{j.bankCode || 'LEGACY'}</td>
                      <td>{j.purpose}</td>
                      <td className="mono">{j.lines.filter((l) => l.side === 'debit').map((l) => `${l.systemCode || String(l.accountId).slice(-6)} ${rupees(l.amountPaise)}`).join(', ')}</td>
                      <td className="mono">{j.lines.filter((l) => l.side === 'credit').map((l) => `${l.systemCode || String(l.accountId).slice(-6)} ${rupees(l.amountPaise)}`).join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {detail.disputes.length > 0 && (
            <>
              <h4>Disputes</h4>
              <ul className="audit-list">
                {detail.disputes.map((d) => (
                  <li key={d.ticketId}>
                    <span><b>{d.ticketId} · {d.type} ({d.status})</b><small>{d.reason}{d.returnTxnId ? ` · Return ${d.returnTxnId}` : ''}</small></span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {detail.refunds.length > 0 && (
            <>
              <h4>Refunds</h4>
              <ul className="audit-list">
                {detail.refunds.map((r) => (
                  <li key={r.refundId}>
                    <span><b>{r.refundId} · {rupees(r.amountPaise)}</b><small>{stamp(r.at)} · {r.reason}</small></span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      <div className="table-wrap txn-table-wrap">
        {loading && rows.length === 0 ? (
          <div className="skeleton" aria-label="Loading transactions"><i /><i /><i /></div>
        ) : (
        <table className="txn-table">
          <thead>
            <tr>
              <th>Transaction</th>
              <th>Parties &amp; route</th>
              <th className="num-col">Amount</th>
              <th>Status &amp; flags</th>
              <th>Date</th>
              <th className="action-col">Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={6} className="muted center">No matching transactions.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="txn-id-cell mono">
                  <b>{r.txnId}</b>
                  {r.rrn && <small className="muted">RRN {r.rrn}</small>}
                </td>
                <td className="txn-parties-cell">
                  <span className="txn-parties-line">{r.payerName} → {r.payeeName}</span>
                  {r.remitterBankCode && r.beneficiaryBankCode && (
                    <span className="route-pill mono">{r.remitterBankCode} → {r.beneficiaryBankCode}</span>
                  )}
                </td>
                <td className="txn-amount-cell num-col">{rupees(r.amountPaise)}</td>
                <td className="txn-state-cell">
                  <span className={`badge ${r.status === 'success' ? 'ok' : r.status === 'failed' ? 'bad' : ''}`}>
                    {humanize(r.state)}
                  </span>
                  {(r.escalated || r.riskFlags?.length > 0) && (
                    <div className="txn-flags-row">
                      {r.escalated && <span className="badge bad">Escalated</span>}
                      {(r.riskFlags || []).map((flag) => (
                        <span key={flag} className="flag-chip">{humanize(flag)}</span>
                      ))}
                    </div>
                  )}
                </td>
                <td className="txn-date-cell">
                  <span>{stampDate(r.createdAt)}</span>
                  <small className="muted">{stampTime(r.createdAt)}</small>
                </td>
                <td className="txn-action-cell action-col">
                  <button type="button" className="ghost sm-btn" onClick={() => inspect(r.txnId)}>Inspect</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        )}
      </div>
      <div className="bar" style={{ marginTop: 10 }}>
        <small className="muted">
          Page {page}{paging.total !== null ? ` · ${paging.total} total` : ''}
        </small>
        <div className="row-actions">
          <button type="button" className="ghost sm-btn" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
          <button type="button" className="ghost sm-btn" disabled={!paging.hasMore || loading} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      </div>
    </section>
  );
}

export function DisputesTab({ token, role, logout, onRefreshAccounts }) {
  const [rows, setRows] = useState([]);
  const [unfreezeRows, setUnfreezeRows] = useState([]);
  const [notice, setNotice] = useState('');
  const [error, run] = useRun(logout);
  const load = useCallback(async () => {
    const [disputes, unfreezes] = await Promise.all([
      api('/admin/disputes', { token }),
      api('/admin/unfreeze-requests', { token }),
    ]);
    setRows(disputes);
    setUnfreezeRows(unfreezes);
  }, [token]);
  useEffect(() => { run(load); }, [load]);

  const resolve = (ticketId, status) => run(async () => {
    const resolutionNote = window.prompt(`Note for marking ${ticketId} as ${status}:`) ?? '';
    await api(`/admin/disputes/${encodeURIComponent(ticketId)}/resolve`, { token, body: { status, resolutionNote } });
    setNotice(`${ticketId} updated to ${status}`);
    await load();
  });

  const decideUnfreeze = (item, action) => run(async () => {
    const decisionNote = window.prompt(`Optional note to ${action} ${item.requestId}:`) ?? '';
    await api(`/admin/unfreeze-requests/${encodeURIComponent(item.id)}/${action}`, { token, body: { decisionNote } });
    setNotice(`${item.requestId} ${action === 'approve' ? 'approved — account unfrozen' : 'rejected'}`);
    await load();
    if (action === 'approve') onRefreshAccounts?.();
  });

  return (
    <div className="ops-stack">
      <section className="card admin-panel">
        <div className="bar">
          <div className="txn-head-group">
            <h2>Disputes &amp; fraud queue</h2>
            <span className="txn-count-pill">{rows.length}</span>
          </div>
          <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
        </div>
        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}
        <div className="table-wrap txn-table-wrap">
          <table className="txn-table">
            <thead>
              <tr>
                <th>Ticket</th>
                <th>Parties &amp; type</th>
                <th className="num-col">Amount</th>
                <th>Status</th>
                <th>Reason</th>
                {role === 'manager' && <th className="action-col">Action</th>}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={role === 'manager' ? 6 : 5} className="muted center">No disputes or fraud reports.</td></tr>}
              {rows.map((d) => (
                <tr key={d.ticketId}>
                  <td className="txn-id-cell mono">
                    <b>{d.ticketId}</b>
                    <small className="muted">{d.txnId}</small>
                  </td>
                  <td className="txn-parties-cell">
                    <span className="txn-parties-line">{d.raisedByName}{d.counterpartyName ? ` ↔ ${d.counterpartyName}` : ''}</span>
                    <span className="route-pill">{humanize(d.type)}</span>
                  </td>
                  <td className="txn-amount-cell num-col">{rupees(d.amountPaise)}</td>
                  <td className="txn-state-cell"><span className={`badge ${d.status === 'RETURNED' || d.status === 'RESOLVED' ? 'ok' : d.status === 'REJECTED' ? 'bad' : ''}`}>{humanize(d.status)}</span></td>
                  <td>
                    <span className="txn-parties-line">{d.reason}</span>
                    {d.resolutionNote && <small className="muted">{d.resolutionNote}</small>}
                  </td>
                  {role === 'manager' && (
                    <td className="txn-action-cell action-col">
                      {['OPEN', 'UNDER_REVIEW', 'AWAITING_CONSENT'].includes(d.status) && (
                        <div className="row-actions">
                          <button type="button" className="ghost sm-btn" onClick={() => resolve(d.ticketId, 'UNDER_REVIEW')}>Review</button>
                          <button type="button" className="sm-btn" onClick={() => resolve(d.ticketId, 'RESOLVED')}>Resolve</button>
                          <button type="button" className="ghost sm-btn" onClick={() => resolve(d.ticketId, 'REJECTED')}>Reject</button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card admin-panel">
        <div className="bar">
          <div className="txn-head-group">
            <h2>Account unfreeze requests</h2>
            <span className="badge">{unfreezeRows.filter((u) => u.status === 'pending').length} pending</span>
          </div>
          <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
        </div>
        <div className="table-wrap txn-table-wrap">
          <table className="txn-table">
            <thead>
              <tr>
                <th>Request</th>
                <th>Customer &amp; account</th>
                <th>Reason</th>
                <th>Status</th>
                <th>Date</th>
                {role === 'manager' && <th className="action-col">Action</th>}
              </tr>
            </thead>
            <tbody>
              {unfreezeRows.length === 0 && <tr><td colSpan={role === 'manager' ? 6 : 5} className="muted center">No account unfreeze requests.</td></tr>}
              {unfreezeRows.map((u) => (
                <tr key={u.requestId}>
                  <td className="txn-id-cell mono"><b>{u.requestId}</b></td>
                  <td className="txn-parties-cell">
                    <span className="txn-parties-line">{u.customerName} · {u.customerMobile}</span>
                    <span className="route-pill mono">{u.bankCode} •••• {u.last4}</span>
                  </td>
                  <td>
                    <span className="txn-parties-line">{u.reason}</span>
                    {u.decisionNote && <small className="muted">{u.decisionNote}</small>}
                  </td>
                  <td className="txn-state-cell"><span className={`badge ${u.status === 'approved' ? 'ok' : u.status === 'rejected' ? 'bad' : ''}`}>{humanize(u.status)}</span></td>
                  <td className="txn-date-cell">
                    <span>{stampDate(u.createdAt)}</span>
                    <small className="muted">{stampTime(u.createdAt)}</small>
                  </td>
                  {role === 'manager' && (
                    <td className="txn-action-cell action-col">
                      {u.status === 'pending' && (
                        <div className="row-actions">
                          <button type="button" className="sm-btn" onClick={() => decideUnfreeze(u, 'approve')}>Approve</button>
                          <button type="button" className="ghost sm-btn" onClick={() => decideUnfreeze(u, 'reject')}>Reject</button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function AdjustmentsTab({ token, role, staffId, accounts, logout, onRefreshAccounts }) {
  const [rows, setRows] = useState([]);
  const [notice, setNotice] = useState('');
  const [error, run] = useRun(logout);
  const load = useCallback(async () => setRows(await api('/admin/adjustments', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const submit = (e) => {
    const v = formData(e);
    const form = e.target;
    run(async () => {
      setNotice('');
      const created = await api('/admin/adjustments', {
        token,
        body: {
          accountNumber: v.accountNumber,
          direction: v.direction,
          amountPaise: Math.round(Number(v.amount) * 100),
          reason: v.reason,
        },
      });
      form.reset();
      setNotice(`Adjustment ${created.adjustmentId} submitted. A different manager must approve it.`);
      await load();
    });
  };

  const decide = (id, action) => run(async () => {
    setNotice('');
    await api(`/admin/adjustments/${id}/${action}`, { token, body: {} });
    setNotice(`Adjustment ${action}d`);
    await load();
    onRefreshAccounts?.();
  });

  return (
    <>
      <form className="card" onSubmit={submit}>
        <h2>Request manual adjustment (maker-checker)</h2>
        <p className="muted">Requires a clear reason and approval by a <b>different</b> manager before any ledger entry posts.</p>
        <div className="edit-customer-grid">
          <label>Account
            <select name="accountNumber" required>
              {accounts.map((a) => <option key={a._id} value={a.accountNumber}>{a.customer?.name} · {a.accountNumber}</option>)}
            </select>
          </label>
          <label>Direction
            <select name="direction" defaultValue="credit">
              <option value="credit">Credit (+)</option>
              <option value="debit">Debit (-)</option>
            </select>
          </label>
          <label>Amount (₹)<input name="amount" type="number" inputMode="decimal" enterKeyHint="done" min="1" max="1000000" step="0.01" placeholder="0.00" required /></label>
          <label>Reason (min 5 chars)<input name="reason" minLength={5} maxLength={300} placeholder="Why is this adjustment needed?" required /></label>
        </div>
        <button>Submit adjustment request</button>
      </form>

      <section className="card admin-panel">
        <div className="bar">
          <div className="txn-head-group">
            <h2>Manual adjustment queue</h2>
            <span className="txn-count-pill">{rows.length}</span>
          </div>
          <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
        </div>
        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}
        <div className="table-wrap txn-table-wrap">
          <table className="txn-table">
            <thead>
              <tr>
                <th>ID &amp; account</th>
                <th>Type &amp; reason</th>
                <th className="num-col">Amount</th>
                <th>Requested by</th>
                <th>Status</th>
                {role === 'manager' && <th className="action-col">Decision</th>}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={role === 'manager' ? 6 : 5} className="muted center">No manual adjustments yet.</td></tr>}
              {rows.map((a) => {
                const isSelf = staffId && a.requestedBy?.id === String(staffId);
                return (
                  <tr key={a.id}>
                    <td className="txn-id-cell mono">
                      <b>{a.adjustmentId}</b>
                      <small className="muted">{a.accountNumber}</small>
                    </td>
                    <td className="txn-parties-cell">
                      <span className="txn-parties-line">{a.reason}</span>
                      <span className="route-pill">{humanize(a.direction)}</span>
                    </td>
                    <td className="txn-amount-cell num-col">{rupees(a.amountPaise)}</td>
                    <td>{a.requestedBy?.username || '—'}</td>
                    <td className="txn-state-cell"><span className={`badge ${a.status === 'approved' ? 'ok' : a.status === 'rejected' ? 'bad' : ''}`}>{humanize(a.status)}</span></td>
                    {role === 'manager' && (
                      <td className="txn-action-cell action-col">
                        {a.status === 'pending' && (
                          <div className="row-actions">
                            <button
                              type="button"
                              className="sm-btn"
                              disabled={isSelf}
                              title={isSelf ? 'Maker-checker: a different manager must approve' : undefined}
                              onClick={() => decide(a.id, 'approve')}
                            >
                              {isSelf ? 'Needs 2nd approver' : 'Approve'}
                            </button>
                            <button type="button" className="ghost sm-btn" onClick={() => decide(a.id, 'reject')}>Reject</button>
                          </div>
                        )}
                        {a.status !== 'pending' && <small className="muted">{a.decidedBy?.username || ''}</small>}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export function ReconcileSimTab({ token, role, logout }) {
  const [report, setReport] = useState(null);
  const [settlementData, setSettlementData] = useState(null);
  const [sim, setSim] = useState(null);
  const [dupTxnId, setDupTxnId] = useState('');
  const [dupResult, setDupResult] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, run] = useRun(logout);

  const load = useCallback(async () => {
    const [rep, settle, simState] = await Promise.all([
      api('/admin/reports/reconciliation', { token }),
      api('/admin/reports/settlement', { token }),
      api('/admin/simulator', { token }),
    ]);
    setReport(rep);
    setSettlementData(settle);
    setSim(simState);
  }, [token]);
  useEffect(() => { run(load); }, [load]);

  const runReconcile = (asyncMode = false) => run(async () => {
    setNotice('');
    if (asyncMode) {
      const queued = await api('/admin/reconcile/run', { token, body: { async: true } });
      setNotice(queued.deduped ? 'Async reconciliation already queued.' : `Queued async reconciliation (active=${queued.queue.active}, queued=${queued.queue.queued}).`);
      await load();
      return;
    }
    const result = await api('/admin/reconcile/run', { token, body: {} });
    setNotice(`Reconciliation ${result.runId} checked ${result.checkedCount} pending payment(s): ${result.creditedCount} credited, ${result.reversedCount} reversed, ${result.escalatedCount} escalated.`);
    await load();
  });

  const toggleFlag = (key, value) => run(async () => {
    setNotice('');
    setSim(await api('/admin/simulator', { token, body: { [key]: value } }));
  });

  const toggleBankList = (listKey, bankCode, checked) => run(async () => {
    setNotice('');
    const current = Array.isArray(sim?.state?.[listKey]) ? sim.state[listKey] : [];
    const nextList = checked ? [...new Set([...current, bankCode])] : current.filter((b) => b !== bankCode);
    setSim(await api('/admin/simulator', { token, body: { [listKey]: nextList } }));
  });

  const resetSim = () => run(async () => {
    setSim(await api('/admin/simulator', { token, body: { reset: true } }));
    setNotice('Simulator flags and circuit breakers reset.');
    await load();
  });

  const resetBreakersOnly = () => run(async () => {
    setSim(await api('/admin/simulator', { token, body: { resetBreakers: true } }));
    setNotice('Circuit breakers reset to CLOSED.');
    await load();
  });

  const updateClock = (body) => run(async () => {
    const res = await api('/admin/clock', { token, body });
    setSim((prev) => ({ ...prev, clock: res.clock }));
    setNotice(`Test clock: ${stamp(res.clock.currentTime)}`);
  });

  const testDuplicate = (e) => {
    e.preventDefault();
    run(async () => {
      setDupResult(null);
      setNotice('');
      setDupResult(await api('/admin/simulator/duplicate', { token, body: { ...(dupTxnId.trim() && { txnId: dupTxnId.trim() }) } }));
    });
  };

  const simFlags = [
    ['failAfterDebit', 'Fail after debit', 'Commits debit (TX1), then fails before credit (leaves CREDIT_PENDING).'],
    ['delayCredit', 'Delay credit', 'Simulates beneficiary credit timeout (CREDIT_PENDING).'],
    ['bankOffline', 'Bank offline', 'Makes reconciler defer credits until retry limit -> reversal.'],
    ['failReversal', 'Fail reversal', 'Makes reversal fail until retry limit -> escalate to staff.'],
  ];

  return (
    <>
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}

      <section className="card admin-panel">
        <div className="bar">
          <h2>Ledger balance &amp; reconciliation report</h2>
          <div className="row-actions">
            <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
            {role === 'manager' && <button type="button" className="ghost sm-btn" onClick={() => runReconcile(true)}>Queue async</button>}
            {role === 'manager' && <button type="button" className="sm-btn" onClick={() => runReconcile(false)}>Run reconciliation now</button>}
          </div>
        </div>
        {report && (
          <div className="stat-row">
            <div className="stat">
              <small>Today (IST) balance</small>
              <b>{report.today.balanced ? 'Balanced' : `${report.today.mismatches.length} mismatch`}</b>
              <small className="muted">D {rupees(report.today.totalDebitPaise)} / C {rupees(report.today.totalCreditPaise)}</small>
            </div>
            <div className="stat">
              <small>All-time ledger</small>
              <b>{report.overall.balanced ? 'Balanced' : `${report.overall.mismatches.length} mismatch`}</b>
              <small className="muted">D {rupees(report.overall.totalDebitPaise)} / C {rupees(report.overall.totalCreditPaise)}</small>
            </div>
            <div className="stat">
              <small>Total journals</small>
              <b>{report.overall.journalCount}</b>
              <small className="muted">Switch mismatches: {settlementData?.switchMismatches?.length ?? 0}</small>
            </div>
          </div>
        )}
        {settlementData?.perBank?.banks && (
          <div className="ops-detail">
            <h3>Per-bank ledger balances</h3>
            <div className="bank-balance-cards">
              {Object.entries(settlementData.perBank.banks).map(([code, rep]) => (
                <div className="stat" key={code}>
                  <small>{code}</small>
                  <b><span className={`badge ${rep.balanced ? 'ok' : 'bad'}`}>{rep.balanced ? 'Balanced' : `${rep.mismatches.length} err`}</span></b>
                  <small className="muted">D {rupees(rep.totalDebitPaise)} / C {rupees(rep.totalCreditPaise)}</small>
                </div>
              ))}
            </div>
          </div>
        )}
        {settlementData?.settlement && (
          <div className="ops-detail">
            <div className="bar">
              <h3>Inter-bank net settlement matrix</h3>
              <small className="muted">{settlementData.settlement.crossBankCount} cross-bank · {rupees(settlementData.settlement.crossBankVolumePaise)}</small>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Pair</th><th>Gross A → B</th><th>Gross B → A</th><th>Net obligation</th></tr></thead>
                <tbody>
                  {settlementData.settlement.pairs.map((p) => (
                    <tr key={`${p.bankA}-${p.bankB}`}>
                      <td className="mono">{p.bankA} ↔ {p.bankB}</td>
                      <td className="mono">{rupees(p.aToBPaise)}</td>
                      <td className="mono">{rupees(p.bToAPaise)}</td>
                      <td className="mono">{p.netPaise === 0 ? 'Settled (₹0.00)' : `${p.payerBank} owes ${p.receiverBank} ${rupees(p.netPaise)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {settlementData?.switchMismatches?.length > 0 && (
          <div className="ops-detail">
            <h3>Switch vs Bank mismatches</h3>
            <ul className="audit-list">
              {settlementData.switchMismatches.map((m, i) => (
                <li key={`${m.txnId}-${i}`}><span className="mono">{m.type} · {m.txnId}: {m.detail}</span></li>
              ))}
            </ul>
          </div>
        )}
        {report?.overall?.mismatches?.length > 0 && (
          <div className="ops-detail">
            <h3>Mismatches detected</h3>
            <ul className="audit-list">
              {report.overall.mismatches.map((m, i) => (
                <li key={`${m.journalId}-${i}`}><span className="mono">{m.journalId} ({m.txnId}): debit {m.debitPaise} != credit {m.creditPaise}</span></li>
              ))}
            </ul>
          </div>
        )}
        <div className="table-wrap">
          <table>
            <thead><tr><th>Run ID</th><th>At</th><th>Checked</th><th>Credited</th><th>Pending</th><th>Reversed</th><th>Escalated</th><th>Comp paid</th><th>Ledger</th></tr></thead>
            <tbody>
              {!report?.runs?.length && <tr><td colSpan={9} className="muted">No reconciliation runs yet.</td></tr>}
              {report?.runs?.map((r) => (
                <tr key={r.runId}>
                  <td className="mono">{r.runId}</td>
                  <td>{stamp(r.runAt)}</td>
                  <td>{r.checkedCount}</td>
                  <td>{r.creditedCount}</td>
                  <td>{r.pendingCount}</td>
                  <td>{r.reversedCount}</td>
                  <td>{r.escalatedCount}</td>
                  <td>{rupees(r.compensationPaise || 0)}</td>
                  <td><span className={`badge ${r.ledgerBalanced ? 'ok' : 'bad'}`}>{r.ledgerBalanced ? 'Balanced' : `${r.mismatchCount} err`}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card admin-panel sim-panel">
        <div className="bar">
          <h2>DEMO SIMULATOR &amp; Test Clock</h2>
          <span className="badge bad">{sim?.enabled ? 'Test Only' : 'Disabled'}</span>
        </div>
        <p className="muted">Staff-only test harness to simulate failures and fast-forward T+1 (person) / T+5 (merchant) reversal &amp; ₹100/day compensation deadlines. {role !== 'manager' && 'Manager login required to change toggles.'}</p>

        {sim && (
          <>
            <div className="sim-grid">
              {simFlags.map(([key, label, desc]) => (
                <label className="sim-toggle" key={key}>
                  <input
                    type="checkbox"
                    checked={Boolean(sim.state[key])}
                    disabled={role !== 'manager' || !sim.enabled}
                    onChange={(e) => toggleFlag(key, e.target.checked)}
                  />
                  <span><b>{label}</b><small className="muted">{desc}</small></span>
                </label>
              ))}
            </div>
            <div className="ops-detail">
              <div className="bar">
                <h3>Per-bank outages &amp; circuit breakers</h3>
                {role === 'manager' && sim.enabled && (
                  <button type="button" className="ghost sm-btn" onClick={resetBreakersOnly}>Reset breakers</button>
                )}
              </div>
              <div className="breaker-strip">
                {['SAHY', 'KONK', 'NILA'].map((code) => {
                  const br = sim.breakers?.[code] || { state: 'CLOSED', consecutiveFailures: 0 };
                  return (
                    <div className="bank-sim-card" key={code}>
                      <div className="bar">
                        <b className="mono">{code}</b>
                        <span className={`badge ${br.state === 'CLOSED' ? 'ok' : br.state === 'OPEN' ? 'bad' : ''}`}>{br.state}</span>
                      </div>
                      <label className="sim-toggle compact">
                        <input
                          type="checkbox"
                          checked={Boolean(sim.state.offlineBanks?.includes(code))}
                          disabled={role !== 'manager' || !sim.enabled}
                          onChange={(e) => toggleBankList('offlineBanks', code, e.target.checked)}
                        />
                        <span>Offline</span>
                      </label>
                      <label className="sim-toggle compact">
                        <input
                          type="checkbox"
                          checked={Boolean(sim.state.slowBanks?.includes(code))}
                          disabled={role !== 'manager' || !sim.enabled}
                          onChange={(e) => toggleBankList('slowBanks', code, e.target.checked)}
                        />
                        <span>Slow credit</span>
                      </label>
                      <small className="muted">Failures: {br.consecutiveFailures}</small>
                    </div>
                  );
                })}
              </div>
              {sim.queue && (
                <small className="muted mono">
                  Async queue: queued={sim.queue.queued} · active={sim.queue.active} · completed={sim.queue.completed} · retried={sim.queue.retried} · failed={sim.queue.failed}
                </small>
              )}
            </div>

            {role === 'manager' && sim.enabled && (
              <div className="row-actions">
                <button type="button" className="ghost sm-btn" onClick={resetSim}>Reset all simulator flags</button>
              </div>
            )}

            {role === 'manager' && sim.enabled && (
              <div className="ops-detail">
                <h3>Duplicate request check (3× idempotency replay)</h3>
                <form className="inline-search" onSubmit={testDuplicate}>
                  <input placeholder="Optional Txn ID (leave blank for latest)" value={dupTxnId} onChange={(e) => setDupTxnId(e.target.value)} />
                  <button type="submit" className="sm-btn">Test duplicate</button>
                </form>
                {dupResult && (
                  <p className={dupResult.safe ? 'notice' : 'error'}>
                    <b>{dupResult.safe ? 'PASS — No double posting' : 'ALERT — Duplicate detected'}</b>: {dupResult.txnId} · records={dupResult.paymentRecords}, debit legs={dupResult.debitEntries}, credit legs={dupResult.creditEntries}, reversal legs={dupResult.reversalEntries}
                  </p>
                )}
              </div>
            )}

            <div className="ops-detail">
              <div className="bar">
                <h3>Test Clock</h3>
                <span className={`badge ${sim.clock.simulated ? '' : 'ok'}`}>
                  {sim.clock.simulated ? 'Simulated time' : 'Live time'}
                </span>
              </div>
              <p className="mono">{stamp(sim.clock.currentTime)} ({sim.clock.currentTime})</p>
              {role === 'manager' && sim.enabled && (
                <div className="filter-pills">
                  <button type="button" className="ghost sm-btn" onClick={() => updateClock({ action: 'advance', minutes: 10 })}>+10 min (QR expiry)</button>
                  <button type="button" className="ghost sm-btn" onClick={() => updateClock({ action: 'advance', days: 1 })}>+1 day (T+1)</button>
                  <button type="button" className="ghost sm-btn" onClick={() => updateClock({ action: 'advance', days: 2 })}>+2 days</button>
                  <button type="button" className="ghost sm-btn" onClick={() => updateClock({ action: 'advance', days: 5 })}>+5 days (T+5)</button>
                  <button type="button" className="sm-btn" onClick={() => updateClock({ action: 'reset' })}>Reset clock</button>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </>
  );
}

const BANK_CODES = ['SAHY', 'KONK', 'NILA'];

export function ContainersTab({ token, logout }) {
  const [mode, setMode] = useState('user'); // user | bank
  const [query, setQuery] = useState('');
  const [userData, setUserData] = useState(null);
  const [userLogView, setUserLogView] = useState('payments'); // payments | events | refunds | disputes
  const [bankCode, setBankCode] = useState('SAHY');
  const [txnFilter, setTxnFilter] = useState('');
  const [bankData, setBankData] = useState(null);
  const [bankLogView, setBankLogView] = useState('journals'); // journals | ledger
  const [error, run] = useRun(logout);

  const searchUser = (e) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q) return;
    run(async () => {
      const res = await api(`/admin/containers/user?q=${encodeURIComponent(q)}&limit=50`, { token });
      setUserData(res);
      setUserLogView('payments');
    });
  };

  const loadBank = useCallback((code = bankCode, txn = txnFilter) => run(async () => {
    const params = new URLSearchParams({ limit: '50' });
    if (txn.trim()) params.set('txnId', txn.trim());
    const res = await api(`/admin/containers/bank/${encodeURIComponent(code)}?${params.toString()}`, { token });
    setBankData(res);
  }), [token, bankCode, txnFilter]);

  useEffect(() => {
    if (mode === 'bank' && !bankData) loadBank(bankCode, '');
  }, [mode, bankData, bankCode, loadBank]);

  return (
    <>
      <section className="card">
        <div className="bar">
          <div>
            <h2>Containers Lookup</h2>
            <p className="muted">DB-first user &amp; bank containers with short-TTL Redis snapshot caching.</p>
          </div>
          <div className="filter-pills">
            <button type="button" className={mode === 'user' ? 'chip on' : 'chip'} onClick={() => setMode('user')}>User container</button>
            <button type="button" className={mode === 'bank' ? 'chip on' : 'chip'} onClick={() => setMode('bank')}>Bank container</button>
          </div>
        </div>
        {error && <p className="error">{error}</p>}

        {mode === 'user' && (
          <>
            <form className="inline-search" onSubmit={searchUser}>
              <input
                placeholder="Email or 10-digit mobile number"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                required
              />
              <button type="submit" className="sm-btn">Search</button>
            </form>

            {userData && (
              <div className="ops-detail">
                <div className="bar">
                  <div>
                    <h3>{userData.profile.name}</h3>
                    <small className="muted mono">{userData.profile.userId}</small>
                  </div>
                  <div className="row-actions">
                    <span className="badge">Matched: {userData.matchedBy}</span>
                    <span className={`badge ${userData.source === 'redis-cache+db' ? 'ok' : ''}`}>{userData.source}</span>
                    {userData.indexHit && <span className="badge ok">Index hit</span>}
                    <span className="badge">{userData.profile.isMerchant ? (userData.profile.merchantVerified ? 'Verified merchant' : 'Merchant') : 'Person'}</span>
                  </div>
                </div>

                <dl className="acct-dl">
                  <dt>Mobile</dt><dd>{userData.profile.mobile}</dd>
                  <dt>Email</dt><dd>{userData.profile.email || '—'}</dd>
                  <dt>UPI ID</dt><dd>{userData.profile.upiId || '—'}</dd>
                  {userData.profile.isMerchant && <><dt>MCC</dt><dd>{userData.profile.mcc || '—'}</dd></>}
                </dl>

                <h3>Linked &amp; bank accounts ({userData.accounts.length})</h3>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Bank</th><th>Type</th><th>Last 4</th><th>IFSC</th><th>Status</th><th>UPI</th><th>Balance</th></tr></thead>
                    <tbody>
                      {userData.accounts.length === 0 ? (
                        <tr><td colSpan={7} className="muted">No accounts</td></tr>
                      ) : userData.accounts.map((a) => (
                        <tr key={a.id}>
                          <td>{a.bankName} ({a.bankCode})</td>
                          <td>{a.accountType}</td>
                          <td className="mono">•••• {a.last4}</td>
                          <td className="mono">{a.ifsc}</td>
                          <td><span className={`badge ${a.status === 'active' ? 'ok' : 'bad'}`}>{a.status}</span></td>
                          <td>{a.linked ? 'Linked' : 'No'}</td>
                          <td className="mono">{rupees(a.balancePaise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="filter-pills">
                  {[
                    ['payments', `Payments (${userData.logs.payments.length})`],
                    ['events', `Events (${userData.logs.events.length})`],
                    ['refunds', `Refunds (${userData.logs.refunds.length})`],
                    ['disputes', `Disputes (${userData.logs.disputes.length})`],
                  ].map(([id, label]) => (
                    <button key={id} type="button" className={userLogView === id ? 'chip on' : 'chip'} onClick={() => setUserLogView(id)}>{label}</button>
                  ))}
                </div>

                {userLogView === 'payments' && (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Txn ID</th><th>Dir</th><th>Counterparty</th><th>Route</th><th>Amount</th><th>Refunded</th><th>State</th><th>When</th></tr></thead>
                      <tbody>
                        {userData.logs.payments.length === 0 ? (
                          <tr><td colSpan={8} className="muted">No payments yet</td></tr>
                        ) : userData.logs.payments.map((p) => (
                          <tr key={p.txnId}>
                            <td className="mono">{p.txnId}</td>
                            <td>{p.direction}</td>
                            <td>{p.counterparty}</td>
                            <td className="mono">{p.remitterBankCode || '—'} → {p.beneficiaryBankCode || '—'}</td>
                            <td className="mono">{rupees(p.amountPaise)}</td>
                            <td className="mono">{p.refundedPaise ? rupees(p.refundedPaise) : '—'}</td>
                            <td><span className={`badge ${p.status === 'success' ? 'ok' : p.status === 'failed' || p.escalated ? 'bad' : ''}`}>{p.state || p.status}</span></td>
                            <td>{stamp(p.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {userLogView === 'events' && (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Txn ID</th><th>Transition</th><th>Actor</th><th>Reason</th><th>When</th></tr></thead>
                      <tbody>
                        {userData.logs.events.length === 0 ? (
                          <tr><td colSpan={5} className="muted">No state events</td></tr>
                        ) : userData.logs.events.map((ev, i) => (
                          <tr key={`${ev.txnId}-${ev.toState}-${i}`}>
                            <td className="mono">{ev.txnId}</td>
                            <td className="mono">{ev.fromState || 'START'} → {ev.toState}</td>
                            <td>{ev.actorType}</td>
                            <td>{ev.reason || '—'}</td>
                            <td>{stamp(ev.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {userLogView === 'refunds' && (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Refund ID</th><th>Txn ID</th><th>Role</th><th>Amount</th><th>Journal</th><th>Status</th><th>When</th></tr></thead>
                      <tbody>
                        {userData.logs.refunds.length === 0 ? (
                          <tr><td colSpan={7} className="muted">No refunds</td></tr>
                        ) : userData.logs.refunds.map((r) => (
                          <tr key={r.refundId}>
                            <td className="mono">{r.refundId}</td>
                            <td className="mono">{r.txnId}</td>
                            <td>{r.role}</td>
                            <td className="mono">{rupees(r.amountPaise)}</td>
                            <td className="mono">{r.journalId}</td>
                            <td><span className="badge ok">{r.status}</span></td>
                            <td>{stamp(r.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {userLogView === 'disputes' && (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Ticket</th><th>Txn ID</th><th>Type</th><th>Status</th><th>Amount</th><th>Return Txn</th><th>When</th></tr></thead>
                      <tbody>
                        {userData.logs.disputes.length === 0 ? (
                          <tr><td colSpan={7} className="muted">No disputes</td></tr>
                        ) : userData.logs.disputes.map((d) => (
                          <tr key={d.ticketId}>
                            <td className="mono">{d.ticketId}</td>
                            <td className="mono">{d.txnId}</td>
                            <td>{d.type}</td>
                            <td><span className="badge">{d.status}</span></td>
                            <td className="mono">{rupees(d.amountPaise)}</td>
                            <td className="mono">{d.returnTxnId || '—'}</td>
                            <td>{stamp(d.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {mode === 'bank' && (
          <>
            <div className="filter-pills">
              {BANK_CODES.map((code) => (
                <button
                  key={code}
                  type="button"
                  className={bankCode === code ? 'chip on' : 'chip'}
                  onClick={() => { setBankCode(code); loadBank(code, txnFilter); }}
                >
                  {code}
                </button>
              ))}
            </div>
            <form className="inline-search" onSubmit={(e) => { e.preventDefault(); loadBank(bankCode, txnFilter); }}>
              <input
                placeholder="Optional Txn ID filter (exact)"
                value={txnFilter}
                onChange={(e) => setTxnFilter(e.target.value)}
              />
              <button type="submit" className="sm-btn">Load {bankCode}</button>
            </form>

            {bankData && (
              <div className="ops-detail">
                <div className="bar">
                  <h3>{bankData.bankName} ({bankData.bankCode})</h3>
                  <span className={`badge ${bankData.summary.balanced ? 'ok' : 'bad'}`}>
                    {bankData.summary.balanced ? 'Ledger Balanced' : 'IMBALANCE'}
                  </span>
                </div>

                <div className="stat-row">
                  <div className="stat"><small>Accounts (active / frozen)</small><b>{bankData.summary.accountCount} ({bankData.summary.activeAccounts} / {bankData.summary.frozenAccounts})</b></div>
                  <div className="stat"><small>Total balance</small><b>{rupees(bankData.summary.totalBalancePaise)}</b></div>
                  <div className="stat"><small>Debits / Credits</small><b>{rupees(bankData.summary.debitTotalPaise)} / {rupees(bankData.summary.creditTotalPaise)}</b></div>
                </div>

                <div className="filter-pills">
                  <button type="button" className={bankLogView === 'journals' ? 'chip on' : 'chip'} onClick={() => setBankLogView('journals')}>
                    Journals ({bankData.logs.journals.length})
                  </button>
                  <button type="button" className={bankLogView === 'ledger' ? 'chip on' : 'chip'} onClick={() => setBankLogView('ledger')}>
                    Account ledger ({bankData.logs.ledger.length})
                  </button>
                </div>

                {bankLogView === 'journals' && (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Journal ID</th><th>Txn ID</th><th>Purpose</th><th>Note</th><th>Lines</th><th>When</th></tr></thead>
                      <tbody>
                        {bankData.logs.journals.length === 0 ? (
                          <tr><td colSpan={6} className="muted">No journal entries found</td></tr>
                        ) : bankData.logs.journals.map((j) => (
                          <tr key={j.journalId}>
                            <td className="mono">{j.journalId}</td>
                            <td className="mono">{j.txnId}</td>
                            <td><span className="badge">{j.purpose}</span></td>
                            <td>{j.note || '—'}</td>
                            <td className="mono">{j.lines.map((l) => `${l.side[0].toUpperCase()}:${l.accountKind === 'system' ? l.systemCode : 'ACCT'} ${rupees(l.amountPaise)}`).join(' | ')}</td>
                            <td>{stamp(j.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {bankLogView === 'ledger' && (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Txn ID</th><th>Journal ID</th><th>Type</th><th>Amount</th><th>Balance After</th><th>Note</th><th>When</th></tr></thead>
                      <tbody>
                        {bankData.logs.ledger.length === 0 ? (
                          <tr><td colSpan={7} className="muted">No ledger rows found</td></tr>
                        ) : bankData.logs.ledger.map((l, i) => (
                          <tr key={`${l.journalId || l.txnId}-${i}`}>
                            <td className="mono">{l.txnId || '—'}</td>
                            <td className="mono">{l.journalId || '—'}</td>
                            <td><span className={`badge ${l.type === 'credit' ? 'ok' : ''}`}>{l.type}</span></td>
                            <td className="mono">{rupees(l.amountPaise)}</td>
                            <td className="mono">{rupees(l.balanceAfterPaise)}</td>
                            <td>{l.note}</td>
                            <td>{stamp(l.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
