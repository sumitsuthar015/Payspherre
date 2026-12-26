import { useCallback, useEffect, useState } from 'react';
import Icon from '../components/Icon.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';
import NumericKeypad, { OtpSlots } from '../components/NumericKeypad.jsx';
import MyQr from './MyQr.jsx';
import { initialsOf } from './Home.jsx';
import { api, rupees, useRun } from '../lib/ui.jsx';
import { APP_BUILD_ID, checkForUpdatesNow, promptInstall, subscribeInstallState } from '../lib/pwa.js';
import AutoPay from './AutoPay.jsx';
import PinManager from './PinManager.jsx';
import ScheduledPayments from './ScheduledPayments.jsx';
import { AppSettings } from '../lib/settings.jsx';
import AppLockPanel from './AppLockPanel.jsx';

function DisputesSheet({ token, accounts, logout, onRefresh, close }) {
  const [rows, setRows] = useState([]);
  const [consenting, setConsenting] = useState(null); // { ticket, accountId }
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, run] = useRun(logout);

  const load = useCallback(async () => setRows(await api('/upi/disputes', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const answer = (ticketId, action, extra = {}) => run(async () => {
    setBusy(true);
    setMsg('');
    try {
      const res = await api(`/upi/disputes/${encodeURIComponent(ticketId)}/consent`, {
        token, body: { action, ...extra },
      });
      setConsenting(null);
      setPin('');
      setMsg(action === 'approve' ? `Returned (${res.returnTxnId}).` : 'Return request declined. No money moved.');
      await load();
      onRefresh?.();
    } catch (e) {
      if (action === 'approve') setPin('');
      throw e;
    } finally { setBusy(false); }
  });

  return (
    <Sheet title="Disputes & tickets" close={close}>
      {consenting ? (
        <PinPad
          compact
          length={6}
          value={pin}
          onChange={setPin}
          onSubmit={(entered) => answer(consenting.ticket.ticketId, 'approve', { accountId: consenting.accountId, pin: entered })}
          meta="Return consent"
          amount={rupees(consenting.ticket.amountPaise)}
          title="Enter UPI PIN to return"
          subtitle={`Approving ${consenting.ticket.ticketId} sends money back to ${consenting.ticket.raisedByName}.`}
          error={error}
          busy={busy}
          extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={busy} onClick={() => { setConsenting(null); setPin(''); }}>Back</button></div>}
        />
      ) : (
        <div className="stack">
          {msg && <p className="notice">{msg}</p>}
          {error && <p className="error">{error}</p>}
          {rows.length === 0 ? <p className="muted">No disputes or complaint tickets yet. Open any payment receipt in Activity to raise one.</p> : (
            <div className="ticket-list">
              {rows.map((d) => (
                <div className="ticket-item" key={d.ticketId}>
                  <div className="row">
                    <b className="mono">{d.ticketId}</b>
                    <span className={`badge-pill ${d.status === 'RETURNED' || d.status === 'RESOLVED' ? 'verified' : d.status === 'REJECTED' ? 'warn' : 'person'}`}>{d.status}</span>
                  </div>
                  <p><b>{d.type.replaceAll('_', ' ')}</b> · {rupees(d.amountPaise)}</p>
                  <small className="muted">{d.raisedByMe ? `Against ${d.txnId}` : `From ${d.raisedByName} (${d.txnId})`}</small>
                  <small>{d.reason}</small>
                  {d.returnTxnId && <small className="mono muted">Return Txn: {d.returnTxnId}</small>}
                  {!d.raisedByMe && d.type === 'WRONG_RECIPIENT' && d.status === 'AWAITING_CONSENT' && (
                    <div className="row start" style={{ marginTop: 6 }}>
                      <button type="button" className="chip on" onClick={() => { setPin(''); setConsenting({ ticket: d, accountId: accounts[0]?.id }); }}>Approve &amp; return</button>
                      <button type="button" className="chip" disabled={busy} onClick={() => answer(d.ticketId, 'decline')}>Decline</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function BlockedSheet({ token, logout, close }) {
  const [rows, setRows] = useState([]);
  const [error, run] = useRun(logout);
  const load = useCallback(async () => setRows(await api('/upi/blocked', { token })), [token]);
  useEffect(() => { run(load); }, [load]);

  const unblock = (upiId) => run(async () => {
    const prev = rows;
    // Optimistic UI: remove immediately and restore if the server request fails
    setRows((curr) => curr.filter((r) => r.upiId !== upiId));
    try {
      await api(`/upi/block/${encodeURIComponent(upiId)}`, { token, method: 'DELETE' });
    } catch (err) {
      setRows(prev);
      throw err;
    }
  });

  return (
    <Sheet title="Blocked payees" close={close}>
      {error && <p className="error">{error}</p>}
      {rows.length === 0 ? <p className="muted">No blocked payees.</p> : (
        <div className="ticket-list">
          {rows.map((r) => (
            <div className="ticket-item" key={r.id}>
              <div className="row">
                <span><b>{r.name}</b><small className="mono muted" style={{ display: 'block' }}>{r.upiId}</small></span>
                <button type="button" className="chip" onClick={() => unblock(r.upiId)}>Unblock</button>
              </div>
              {r.reason && <small className="muted">{r.reason}</small>}
            </div>
          ))}
        </div>
      )}
    </Sheet>
  );
}

function UnfreezeSheet({ account, token, logout, onSubmitted, close }) {
  const [step, setStep] = useState('intro'); // intro | verify | done
  const [emailHint, setEmailHint] = useState('');
  const [otp, setOtp] = useState('');
  const [reason, setReason] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);

  const sendOtp = () => run(async () => {
    setBusy(true);
    try {
      const res = await api(`/upi/accounts/${account.id}/unfreeze/otp`, { token, body: {} });
      setEmailHint(res.emailHint || 'your registered email');
      setStep('verify');
    } finally { setBusy(false); }
  });

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      setBusy(true);
      try {
        const res = await api(`/upi/accounts/${account.id}/unfreeze-request`, {
          token,
          body: { otp: otp.trim(), reason: reason.trim() },
        });
        setResult(res);
        setStep('done');
        onSubmitted?.();
      } finally { setBusy(false); }
    });
  };

  return (
    <Sheet title={`Unfreeze ${account.bankName} •••• ${account.last4}`} close={close}>
      {step === 'intro' && (
        <div className="stack">
          <p className="muted">Verify your registered email with a 6-digit OTP to submit an unfreeze request for bank manager review.</p>
          {error && <p className="error">{error}</p>}
          <button type="button" disabled={busy} onClick={sendOtp}>{busy ? 'Sending OTP…' : 'Send email OTP'}</button>
        </div>
      )}
      {step === 'verify' && (
        <form className="stack" onSubmit={submit}>
          <p className="notice">OTP sent to {emailHint}. Tap the digits below and enter your reason.</p>
          <OtpSlots length={6} value={otp} busy={busy} label="6-digit email OTP" />
          <NumericKeypad
            compact
            bare
            value={otp}
            onChange={setOtp}
            canSubmit={otp.length === 6}
            maxLength={6}
            busy={busy}
            ariaLabel="Unfreeze OTP keypad"
          />
          <label className="field">Reason for unfreeze
            <textarea name="reason" rows={2} minLength={5} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Phone recovered, account safe to restore" required />
          </label>
          {error && <p className="error">{error}</p>}
          <button disabled={busy || otp.length !== 6}>{busy ? 'Submitting…' : 'Submit unfreeze request'}</button>
          <button type="button" className="ghost" disabled={busy} onClick={sendOtp}>Resend OTP</button>
        </form>
      )}
      {step === 'done' && (
        <div className="stack">
          <p className="notice">Request <b className="mono">{result?.requestId}</b> submitted for review.</p>
          <p className="muted">A bank manager will review and update your account status. You will receive a notification once decided.</p>
          <button type="button" onClick={close}>Done</button>
        </div>
      )}
    </Sheet>
  );
}

function UpiHandlesSheet({ me, token, logout, onRefresh, close }) {
  const handles = me.handles?.length ? me.handles : ['paysphere', 'sahy', 'konk', 'nila'];
  const [primary, setPrimary] = useState(me.upiId || '');
  const [aliases, setAliases] = useState(me.aliases || []);
  const [mapperOn, setMapperOn] = useState(me.phoneMapperEnabled !== false);
  const [aliasInput, setAliasInput] = useState('');
  const [handle, setHandle] = useState(handles[0]);
  const [copiedId, setCopiedId] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);

  useEffect(() => {
    setPrimary(me.upiId || '');
    setAliases(me.aliases || []);
    setMapperOn(me.phoneMapperEnabled !== false);
  }, [me.upiId, me.aliases, me.phoneMapperEnabled]);

  const copy = (id) => {
    navigator.clipboard?.writeText(id).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 1400);
  };

  const toggleMapper = (next) => run(async () => {
    const prev = mapperOn;
    setMapperOn(next);
    setMsg('');
    try {
      const res = await api('/upi/phone-mapper', { token, body: { enabled: next } });
      setMapperOn(Boolean(res.phoneMapperEnabled));
      setMsg(res.phoneMapperEnabled ? 'Mobile number payments enabled.' : 'Mobile number payments paused. Payers must use a UPI ID.');
      onRefresh?.();
    } catch (e) {
      setMapperOn(prev);
      throw e;
    }
  });

  const addAlias = (e) => {
    e.preventDefault();
    run(async () => {
      setBusy(true);
      setMsg('');
      try {
        const res = await api('/upi/aliases', { token, body: { alias: aliasInput.trim().toLowerCase(), handle } });
        setAliases(res.aliases || []);
        setAliasInput('');
        setMsg(`Added ${res.added}. Payments route to your primary bank account.`);
        onRefresh?.();
      } finally { setBusy(false); }
    });
  };

  const makePrimary = (alias) => run(async () => {
    setBusy(true);
    setMsg('');
    try {
      const res = await api('/upi/aliases/primary', { token, body: { alias } });
      setPrimary(res.upiId);
      setAliases(res.aliases || []);
      setMsg(`${res.upiId} is now your primary UPI ID.`);
      onRefresh?.();
    } finally { setBusy(false); }
  });

  const removeAlias = (alias) => run(async () => {
    const prev = aliases;
    setMsg('');
    setAliases((curr) => curr.filter((a) => a !== alias));
    try {
      const res = await api(`/upi/aliases/${encodeURIComponent(alias)}`, { token, method: 'DELETE' });
      setAliases(res.aliases || []);
      setMsg(`Removed ${alias}.`);
      onRefresh?.();
    } catch (e) {
      setAliases(prev);
      throw e;
    }
  });

  const cleanAlias = aliasInput.trim().toLowerCase();
  const formattedMobile = me.mobile ? `+91 ${me.mobile.slice(0, 5)} ${me.mobile.slice(5)}` : '';

  return (
    <Sheet title="UPI IDs & mobile mapper" close={close}>
      <div className="stack">
        <label className="setting-toggle upi-mapper-row">
          <span className="setting-copy">
            <b>Receive via mobile number</b>
            <small>{mapperOn ? `Anyone can pay ${formattedMobile} directly` : `Paused — payers must use your UPI ID`}</small>
          </span>
          <input
            className="setting-switch"
            type="checkbox"
            role="switch"
            checked={mapperOn}
            disabled={busy}
            onChange={(e) => toggleMapper(e.target.checked)}
          />
        </label>

        <div className="upi-handles-list">
          {primary && (
            <div className="upi-handle-item primary">
              <div className="upi-handle-meta">
                <b className="mono">{primary}</b>
                <em className="primary-tag">Primary</em>
              </div>
              <button type="button" className="chip" onClick={() => copy(primary)}>
                {copiedId === primary ? 'Copied' : 'Copy'}
              </button>
            </div>
          )}
          {aliases.map((a) => (
            <div className="upi-handle-item" key={a}>
              <div className="upi-handle-meta">
                <b className="mono">{a}</b>
              </div>
              <div className="upi-handle-actions">
                <button type="button" className="chip" disabled={busy} onClick={() => makePrimary(a)}>Set primary</button>
                <button type="button" className="chip danger" disabled={busy} onClick={() => removeAlias(a)}>Remove</button>
              </div>
            </div>
          ))}
        </div>

        {aliases.length < 5 ? (
          <form className="stack upi-handle-form" onSubmit={addAlias}>
            <b>Add custom UPI ID</b>
            <div className="upi-handle-inputs">
              <input
                name="alias"
                value={aliasInput}
                onChange={(e) => setAliasInput(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24))}
                placeholder="your.name"
                pattern="[a-z0-9][a-z0-9._-]{2,23}"
                aria-label="Custom UPI alias"
                required
              />
              <select value={handle} onChange={(e) => setHandle(e.target.value)} aria-label="UPI handle">
                {handles.map((h) => <option key={h} value={h}>@{h}</option>)}
              </select>
            </div>
            {cleanAlias && (
              <small className="muted mono">Preview: {cleanAlias}@{handle}</small>
            )}
            <button disabled={busy || cleanAlias.length < 3}>{busy ? 'Adding…' : 'Add UPI ID'}</button>
            <small className="muted">Up to 5 extra IDs. All route to your primary linked bank account.</small>
          </form>
        ) : (
          <small className="muted">Maximum of 5 extra UPI IDs reached. Remove one to add another.</small>
        )}

        {msg && <p className="notice">{msg}</p>}
        {error && <p className="error">{error}</p>}
      </div>
    </Sheet>
  );
}

export default function Profile({ me, accounts, verifiedBalances = {}, onHideBalance, onAdd, onBalance, onPrimary, onStatement, onRefresh, logout, token, signOut, lockApp, pinOn, onPinSet, onPinRemoved, section }) {
  const [open, setOpen] = useState(null); // which panel is showing
  const [selectedAcct, setSelectedAcct] = useState(null);
  const [freezing, setFreezing] = useState(null);
  const [unfreezing, setUnfreezing] = useState(null);
  const [unfreezeRows, setUnfreezeRows] = useState([]);
  const [freezePin, setFreezePin] = useState('');
  const [freezeBusy, setFreezeBusy] = useState(false);
  const [freezeError, runFreeze] = useRun(logout);
  const [activeMandates, setActiveMandates] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(section === 'settings');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [installState, setInstallState] = useState({ canInstall: false, standalone: false, showIosHint: false });
  const [updateMsg, setUpdateMsg] = useState('');
  const [logoutError, runLogout] = useRun(logout);
  const updateMandateCount = useCallback((count) => setActiveMandates(count), []);
  const close = () => { setOpen(null); setSelectedAcct(null); setFreezing(null); setUnfreezing(null); setFreezePin(''); };
  const hasFrozen = accounts.some((a) => a.status === 'frozen');
  const loadUnfreeze = useCallback(() => {
    if (!hasFrozen) return Promise.resolve();
    return api('/upi/unfreeze-requests', { token }).then(setUnfreezeRows).catch(() => {});
  }, [hasFrozen, token]);
  const pendingUnfreezeFor = (acctId) => unfreezeRows.find((r) => r.accountId === acctId && r.status === 'pending');
  const copyUpi = () => {
    if (!me.upiId) return;
    navigator.clipboard?.writeText(me.upiId).catch(() => {});
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 1600);
  };
  useEffect(() => { setSettingsOpen(section === 'settings'); }, [section]);
  useEffect(() => subscribeInstallState(setInstallState), []);
  useEffect(() => {
    api('/upi/mandates', { token }).then((rows) => setActiveMandates(rows.filter((m) => m.status === 'active').length)).catch(() => {});
  }, [token]);
  useEffect(() => { loadUnfreeze(); }, [loadUnfreeze]);

  const checkUpdates = async () => {
    setUpdateMsg('Checking for updates…');
    const res = await checkForUpdatesNow();
    setUpdateMsg(
      res.status === 'updating' ? 'Update found — applying automatically…'
        : res.status === 'up-to-date' ? `You’re on the latest version (${res.currentVersion}).`
          : res.status === 'dev' ? 'Auto-updates run in the production build.'
            : 'Offline — reconnect to check for updates.',
    );
  };

  const confirmFreeze = (enteredPin) => runFreeze(async () => {
    setFreezeBusy(true);
    try {
      await api(`/upi/accounts/${freezing.id}/freeze`, { token, body: { pin: enteredPin } });
      close();
      onRefresh?.();
    } catch (e) {
      setFreezePin('');
      throw e;
    } finally { setFreezeBusy(false); }
  });

  const securityMenu = [
    { icon: 'lock', tone: pinOn ? 'ok' : 'sky', label: 'App lock PIN', meta: pinOn ? 'On' : 'Off', metaTone: pinOn ? 'ok' : 'muted', action: () => setOpen('applock') },
    { icon: 'pin', tone: 'indigo', label: 'Manage UPI PIN', action: () => setOpen('pin') },
    { icon: 'shield', tone: 'rose', label: 'Blocked payees', action: () => setOpen('blocked') },
    { icon: 'alert', tone: 'amber', label: 'Disputes & tickets', action: () => setOpen('disputes') },
  ];
  const paymentsMenu = [
    { icon: 'at', tone: 'sky', label: 'UPI IDs & mobile mapper', meta: `${(me.upiId ? 1 : 0) + (me.aliases?.length || 0)} ID${me.aliases?.length ? 's' : ''}`, metaTone: 'primary', action: () => setOpen('handles') },
    { icon: 'repeat', tone: 'teal', label: 'AutoPay mandates', meta: activeMandates ? `${activeMandates} active` : 'None', metaTone: activeMandates ? 'primary' : 'muted', action: () => setOpen('autopay') },
    { icon: 'calendar', tone: 'sky', label: 'Scheduled payments', action: () => setOpen('scheduled') },
    { icon: 'cash', tone: 'indigo', label: 'Daily limit', meta: '₹1,00,000', metaTone: 'muted', action: () => setOpen('limit') },
  ];
  const renderMenuRow = ({ icon, tone, label, meta, metaTone, action }) => (
    <button type="button" className="profile-menu-row" key={label} onClick={action}>
      <i className={`menu-icon ${tone || 'sky'}`} aria-hidden="true"><Icon name={icon} /></i>
      <span className="menu-label">{label}</span>
      {meta && <em className={`menu-meta ${metaTone || 'muted'}`}>{meta}</em>}
      <Icon name="next" />
    </button>
  );

  return (
    <div className="profile">
      <div className="who">
        <span className="avatar large">{initialsOf(me.name)}</span>
        <div className="who-info">
          <div className="who-name-row">
            <h2>{me.name}</h2>
            <em className={`who-badge ${me.merchant ? 'merchant' : ''}`}>{me.merchant ? 'Merchant' : 'Verified UPI'}</em>
          </div>
          {me.upiId && (
            <button type="button" className="who-upi-btn" onClick={copyUpi} aria-label="Copy UPI ID" title="Copy UPI ID">
              <span className="mono">{me.upiId}</span>
              <span className="who-copy-pill">{copiedUpi ? 'Copied' : 'Copy'}</span>
            </button>
          )}
          <p className="who-mobile">+91 {me.mobile.slice(0, 5)} {me.mobile.slice(5)}</p>
        </div>
        <button type="button" className="qr-button" aria-label="My QR code" title="My QR code" onClick={() => setOpen('qr')}><Icon name="qr" /></button>
      </div>

      {section !== 'settings' && <><div className="heading"><h2>Bank accounts</h2><button type="button" onClick={onAdd}>+ Add bank</button></div>
      {section === 'accounts' ? (
        <div className="upi-acct-list">
          {accounts.map((a, i) => {
            const shownBal = verifiedBalances[a.id];
            const hasBal = typeof shownBal === 'number';
            return (
              <section key={a.id} className="upi-acct-card">
                <div className="upi-acct-top">
                  <i className={i === 0 ? 'bubble' : 'bubble plain'}><Icon name="bank" /></i>
                  <div className="upi-acct-meta">
                    <b>{a.bankName} <span className="acct-last4">•••• {a.last4}</span></b>
                    <small className="upi-acct-sub">
                      {i === 0 && <em className="primary-tag">Primary</em>}
                      {a.status === 'frozen' && <em className="frozen-tag">Frozen</em>}
                      <span>{a.accountType === 'CURRENT' ? 'Current' : 'Savings'}</span>
                    </small>
                  </div>
                  <div className="upi-acct-bal-wrap">
                    <strong className={hasBal ? 'upi-acct-bal' : 'upi-acct-bal masked'}>
                      {hasBal ? rupees(shownBal) : '₹ ••••••'}
                    </strong>
                    {hasBal && (
                      <button type="button" className="upi-acct-hide" onClick={() => onHideBalance?.(a.id)}>
                        Hide
                      </button>
                    )}
                  </div>
                </div>

                <div className="upi-acct-actions">
                  <button type="button" onClick={() => onBalance(a)}>
                    <Icon name="eye" />
                    <span>{hasBal ? 'Refresh' : 'Check balance'}</span>
                  </button>
                  <button type="button" className="ghost" onClick={() => onStatement(a)}>
                    <Icon name="bills" />
                    <span>Statement</span>
                  </button>
                  {a.id !== accounts[0].id && a.status === 'active' && (
                    <button type="button" className="ghost" onClick={() => onPrimary(a.id)}>
                      Set primary
                    </button>
                  )}
                  {a.status === 'active' && (
                    <button type="button" className="ghost danger-btn acct-freeze-btn" onClick={() => { setFreezing(a); setFreezePin(''); }}>
                      Freeze
                    </button>
                  )}
                </div>
                {a.status === 'frozen' && (() => {
                  const pend = pendingUnfreezeFor(a.id);
                  return (
                    <div className="stack" style={{ marginTop: 8 }}>
                      <p className="spoof-alert danger">
                        {pend ? `Unfreeze request ${pend.requestId} is pending bank manager review.` : 'This account is frozen. Submit an OTP-verified unfreeze request or contact bank staff.'}
                      </p>
                      {!pend && <button type="button" className="ghost sm-btn" onClick={() => setUnfreezing(a)}>Request unfreeze</button>}
                    </div>
                  );
                })()}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="list upi-acct-compact-list">
          {accounts.map((a, i) => {
            const shownBal = verifiedBalances[a.id];
            const hasBal = typeof shownBal === 'number';
            return (
              <button type="button" key={a.id} className="upi-acct-row" onClick={() => setSelectedAcct(a)}>
                <i className={i === 0 ? 'bubble' : 'bubble plain'} aria-hidden="true"><Icon name="bank" /></i>
                <span className="upi-acct-row-meta">
                  <b>{a.bankName} <span className="acct-last4">•••• {a.last4}</span></b>
                  <small className="upi-acct-sub">
                    {i === 0 && <em className="primary-tag">Primary</em>}
                    {a.status === 'frozen' && <em className="frozen-tag">Frozen</em>}
                    <span>{a.accountType === 'CURRENT' ? 'Current' : 'Savings'}</span>
                  </small>
                </span>
                {hasBal && <strong className="upi-acct-row-bal">{rupees(shownBal)}</strong>}
                <Icon name="next" />
              </button>
            );
          })}
        </div>
      )}

      </>}
      {section !== 'accounts' && <>
      <div className="profile-section">
        <div className="heading"><h2>Preferences</h2></div>
        <div className="list menu">
          <button
            type="button"
            className={`profile-menu-row settings-accordion-btn ${settingsOpen ? 'open' : ''}`}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <i className="menu-icon sky" aria-hidden="true"><Icon name="sliders" /></i>
            <span className="menu-label">App settings</span>
            <Icon name="next" />
          </button>
          {settingsOpen && <AppSettings />}
        </div>
      </div>

      <div className="profile-grid">
        <div className="profile-section">
          <div className="heading"><h2>Security</h2></div>
          <div className="list menu">
            {securityMenu.map(renderMenuRow)}
          </div>
        </div>

        <div className="profile-section">
          <div className="heading"><h2>Payments &amp; limits</h2></div>
          <div className="list menu">
            {paymentsMenu.map(renderMenuRow)}
          </div>
        </div>
      </div>

      <div className="profile-section">
        <div className="heading"><h2>Support</h2></div>
        <div className="list menu">
          <button type="button" className="profile-menu-row" onClick={() => setOpen('help')}>
            <i className="menu-icon sky" aria-hidden="true"><Icon name="help" /></i>
            <span className="menu-label">Help &amp; support</span>
            <Icon name="next" />
          </button>
          <button type="button" className="profile-menu-row logout-row" onClick={signOut}>
            <i className="menu-icon bad" aria-hidden="true"><Icon name="lock" /></i>
            <span className="menu-label">Log out</span>
            <Icon name="next" />
          </button>
        </div>
      </div>
      </>}
      {open === 'applock' && <AppLockPanel token={token} pinSet={pinOn} logout={logout} close={close} onPinSet={onPinSet} onPinRemoved={onPinRemoved} onLockNow={lockApp} />}
      {open === 'handles' && <UpiHandlesSheet me={me} token={token} logout={logout} onRefresh={onRefresh} close={close} />}
      {open === 'disputes' && <DisputesSheet token={token} accounts={accounts} logout={logout} onRefresh={onRefresh} close={close} />}
      {open === 'blocked' && <BlockedSheet token={token} logout={logout} close={close} />}

      {freezing && (
        <Sheet title={`Freeze ${freezing.bankName} •••• ${freezing.last4}`} close={close}>
          <PinPad
            compact
            length={6}
            value={freezePin}
            onChange={setFreezePin}
            onSubmit={confirmFreeze}
            meta="Emergency freeze"
            title="Enter UPI PIN to freeze"
            subtitle="Stops all payments from this account until bank staff unfreezes it."
            error={freezeError}
            busy={freezeBusy}
            extra={<div className="pinpad-links"><button type="button" className="ghost" disabled={freezeBusy} onClick={() => { setFreezing(null); setFreezePin(''); }}>Cancel</button></div>}
          />
        </Sheet>
      )}

      {selectedAcct && !freezing && !unfreezing && (
        <Sheet title={`${selectedAcct.bankName} •••• ${selectedAcct.last4}`} close={close}>
          {typeof verifiedBalances[selectedAcct.id] === 'number' && (
            <div className="upi-acct-sheet-bal">
              <small className="muted">Available balance</small>
              <strong>{rupees(verifiedBalances[selectedAcct.id])}</strong>
              <button type="button" className="upi-acct-hide" onClick={() => onHideBalance?.(selectedAcct.id)}>Hide</button>
            </div>
          )}
          <button type="button" onClick={() => { onBalance(selectedAcct); close(); }}>
            {typeof verifiedBalances[selectedAcct.id] === 'number' ? 'Refresh balance' : 'Check balance'}
          </button>
          <button type="button" className="ghost" onClick={() => { onStatement(selectedAcct); close(); }}>Bank statement</button>
          {selectedAcct.id !== accounts[0].id && selectedAcct.status === 'active' && (
            <button type="button" className="ghost" onClick={() => { onPrimary(selectedAcct.id); close(); }}>Set as primary</button>
          )}
          {selectedAcct.status === 'active' && (
            <button type="button" className="ghost danger-btn" onClick={() => { setFreezing(selectedAcct); setFreezePin(''); setSelectedAcct(null); }}>
              Freeze this account
            </button>
          )}
          {selectedAcct.status === 'frozen' && (() => {
            const pend = pendingUnfreezeFor(selectedAcct.id);
            return (
              <>
                <p className="spoof-alert danger">
                  {pend ? `Unfreeze request ${pend.requestId} is pending bank manager review.` : 'This account is frozen. Verify your email with OTP to request an unfreeze.'}
                </p>
                {!pend && <button type="button" onClick={() => { setUnfreezing(selectedAcct); setSelectedAcct(null); }}>Request unfreeze</button>}
              </>
            );
          })()}
        </Sheet>
      )}
      {unfreezing && (
        <UnfreezeSheet
          account={unfreezing}
          token={token}
          logout={logout}
          onSubmitted={() => { loadUnfreeze(); onRefresh?.(); }}
          close={close}
        />
      )}

      {open === 'qr' && <Sheet title="Receive money" close={close}><MyQr token={token} logout={logout} upiId={me.upiId} name={me.name} account={accounts[0]} title={me.merchant ? 'Merchant QR code' : 'My QR code'} /></Sheet>}
      {open === 'autopay' && <AutoPay token={token} accounts={accounts} logout={logout} close={close} onCount={updateMandateCount} />}
      {open === 'pin' && <PinManager token={token} accounts={accounts} logout={logout} close={close} />}
      {open === 'scheduled' && <ScheduledPayments token={token} logout={logout} close={close} />}
      {open === 'limit' && <Sheet title="Daily limit" close={close}><p>You can send up to ₹1,00,000 each day, including bills.</p></Sheet>}
      {open === 'help' && (
        <Sheet title="Help & support" close={close}>
          <p className="muted">PaySphere is a demo. All banks, money and billers are fake.</p>
          <p className="muted">Change your PIN with your current PIN, or reset it by verifying your linked demo debit card in Manage UPI PIN.</p>
          <p className="muted mono">App build: {APP_BUILD_ID}{installState.standalone ? ' · Installed PWA' : ''}</p>
          {installState.canInstall && (
            <button type="button" onClick={() => promptInstall()}>Install PaySphere app</button>
          )}
          {installState.showIosHint && (
            <p className="notice">To install on iPhone/iPad: tap Share in Safari, then choose Add to Home Screen.</p>
          )}
          <button type="button" className="ghost" onClick={checkUpdates}>Check for updates</button>
          {updateMsg && <p className="notice">{updateMsg}</p>}
          <a className="app-link plain" href="/">Go to demo bank</a>
          <button onClick={signOut}>Log out</button>
          <button className="ghost" onClick={() => runLogout(async () => { await api('/upi/logout-all', { token, body: {} }); signOut(); })}>Log out all devices</button>
          {logoutError && <p className="error">{logoutError}</p>}
        </Sheet>
      )}
    </div>
  );
}
