import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun, formData } from '../lib/ui.jsx';

const stamp = (d) => new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export function TransactionsTab({ token, logout }) {
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [detail, setDetail] = useState(null);
  const [error, run] = useRun(logout);

  const load = useCallback(async (search = q, mode = filter) => {
    const params = new URLSearchParams();
    if (search.trim()) params.set('q', search.trim());
    if (mode === 'FLAGGED') params.set('flagged', 'true');
    else if (mode === 'ESCALATED') params.set('escalated', 'true');
    else if (mode !== 'ALL') params.set('state', mode);
    setRows(await api(`/admin/transactions?${params.toString()}`, { token }));
  }, [token, q, filter]);

  useEffect(() => { run(() => load('', 'ALL')); }, [load]);

  const inspect = (txnId) => run(async () => setDetail(await api(`/admin/transactions/${encodeURIComponent(txnId)}`, { token })));

  return (
    <section className="card admin-panel">
      <div className="bar">
        <h2>Transactions &amp; timeline</h2>
        <button type="button" className="ghost sm-btn" onClick={() => run(() => load())}>Refresh</button>
      </div>
      <form className="inline-search" onSubmit={(e) => { e.preventDefault(); run(() => load()); }}>
        <input placeholder="Search txn ID (PS-...), payer, payee, or UPI ID" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="sm-btn">Search</button>
      </form>
      <div className="filter-pills">
        {['ALL', 'CREDIT_PENDING', 'REVERSAL_PENDING', 'REVERSED', 'ESCALATED', 'FLAGGED', 'FAILED'].map((f) => (
          <button
            key={f}
            type="button"
            className={`sm-btn ${filter === f ? '' : 'ghost'}`}
            onClick={() => { setFilter(f); run(() => load(q, f)); }}
          >
            {f.replaceAll('_', ' ')}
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

          <h4>Double-entry journal entries</h4>
          {detail.journals.length === 0 ? <p className="muted">No journal rows for this transaction.</p> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Journal</th><th>Purpose</th><th>Debit lines</th><th>Credit lines</th></tr></thead>
                <tbody>
                  {detail.journals.map((j) => (
                    <tr key={j.journalId}>
                      <td className="mono">{j.journalId}</td>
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

      <div className="table-wrap">
        <table>
          <thead><tr><th>Txn ID</th><th>Parties</th><th>Amount</th><th>State</th><th>Flags</th><th>Date</th><th>Action</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="muted">No matching transactions.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.txnId}{r.rrn && <small className="muted" style={{ display: 'block' }}>RRN {r.rrn}</small>}</td>
                <td>{r.payerName} → {r.payeeName}</td>
                <td>{rupees(r.amountPaise)}</td>
                <td><span className={`badge ${r.status === 'success' ? 'ok' : r.status === 'failed' ? 'bad' : ''}`}>{r.state}</span></td>
                <td>{r.escalated && <span className="badge bad">Escalated</span>}{r.riskFlags?.length > 0 && <small className="muted"> {r.riskFlags.join(', ')}</small>}</td>
                <td>{stamp(r.createdAt)}</td>
                <td><button type="button" className="ghost sm-btn" onClick={() => inspect(r.txnId)}>Inspect</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function DisputesTab({ token, role, logout }) {
  const [rows, setRows] = useState([]);
  const [notice, setNotice] = useState('');
  const [error, run] = useRun(logout);
  const load = useCallback(async () => setRows(await api('/admin/disputes', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const resolve = (ticketId, status) => run(async () => {
    const resolutionNote = window.prompt(`Note for marking ${ticketId} as ${status}:`) ?? '';
    await api(`/admin/disputes/${encodeURIComponent(ticketId)}/resolve`, { token, body: { status, resolutionNote } });
    setNotice(`${ticketId} updated to ${status}`);
    await load();
  });

  return (
    <section className="card admin-panel">
      <div className="bar">
        <h2>Disputes &amp; fraud queue</h2>
        <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
      </div>
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Ticket</th><th>Txn ID</th><th>Type</th><th>Amount</th><th>Parties</th><th>Status</th><th>Reason</th>{role === 'manager' && <th>Action</th>}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={8} className="muted">No disputes or fraud reports.</td></tr>}
            {rows.map((d) => (
              <tr key={d.ticketId}>
                <td className="mono">{d.ticketId}</td>
                <td className="mono">{d.txnId}</td>
                <td>{d.type}</td>
                <td>{rupees(d.amountPaise)}</td>
                <td>{d.raisedByName}{d.counterpartyName ? ` ↔ ${d.counterpartyName}` : ''}</td>
                <td><span className={`badge ${d.status === 'RETURNED' || d.status === 'RESOLVED' ? 'ok' : d.status === 'REJECTED' ? 'bad' : ''}`}>{d.status}</span></td>
                <td>{d.reason}{d.resolutionNote && <small className="muted"> ({d.resolutionNote})</small>}</td>
                {role === 'manager' && (
                  <td>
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
          <label>Amount (₹)<input name="amount" type="number" min="1" max="1000000" step="0.01" placeholder="0.00" required /></label>
          <label>Reason (min 5 chars)<input name="reason" minLength={5} maxLength={300} placeholder="Why is this adjustment needed?" required /></label>
        </div>
        <button>Submit adjustment request</button>
      </form>

      <section className="card admin-panel">
        <div className="bar">
          <h2>Manual adjustment queue</h2>
          <button type="button" className="ghost sm-btn" onClick={() => run(load)}>Refresh</button>
        </div>
        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}
        <div className="table-wrap">
          <table>
            <thead><tr><th>ID</th><th>Account</th><th>Type</th><th>Amount</th><th>Reason</th><th>Requested by</th><th>Status</th>{role === 'manager' && <th>Decision</th>}</tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={8} className="muted">No manual adjustments yet.</td></tr>}
              {rows.map((a) => {
                const isSelf = staffId && a.requestedBy?.id === String(staffId);
                return (
                  <tr key={a.id}>
                    <td className="mono">{a.adjustmentId}</td>
                    <td className="mono">{a.accountNumber}</td>
                    <td>{a.direction}</td>
                    <td>{rupees(a.amountPaise)}</td>
                    <td>{a.reason}</td>
                    <td>{a.requestedBy?.username || '—'}</td>
                    <td><span className={`badge ${a.status === 'approved' ? 'ok' : a.status === 'rejected' ? 'bad' : ''}`}>{a.status}</span></td>
                    {role === 'manager' && (
                      <td>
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
  const [sim, setSim] = useState(null);
  const [dupTxnId, setDupTxnId] = useState('');
  const [dupResult, setDupResult] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, run] = useRun(logout);

  const load = useCallback(async () => {
    const [rep, simState] = await Promise.all([
      api('/admin/reports/reconciliation', { token }),
      api('/admin/simulator', { token }),
    ]);
    setReport(rep);
    setSim(simState);
  }, [token]);
  useEffect(() => { run(load); }, [load]);

  const runReconcile = () => run(async () => {
    setNotice('');
    const result = await api('/admin/reconcile/run', { token, body: {} });
    setNotice(`Reconciliation ${result.runId} checked ${result.checkedCount} pending payment(s): ${result.creditedCount} credited, ${result.reversedCount} reversed, ${result.escalatedCount} escalated.`);
    await load();
  });

  const toggleFlag = (key, value) => run(async () => {
    setNotice('');
    setSim(await api('/admin/simulator', { token, body: { [key]: value } }));
  });

  const resetSim = () => run(async () => {
    setSim(await api('/admin/simulator', { token, body: { reset: true } }));
    setNotice('Simulator flags reset.');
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
            {role === 'manager' && <button type="button" className="sm-btn" onClick={runReconcile}>Run reconciliation now</button>}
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
              <small>Total entries</small>
              <b>{report.overall.entryCount}</b>
            </div>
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
          <span className="badge bad">{sim?.enabled ? 'Demo Only' : 'Disabled'}</span>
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
