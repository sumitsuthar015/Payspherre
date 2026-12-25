import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, rupees, useRun } from '../lib/ui.jsx';
import Icon from './Icon.jsx';
import PinPad from './PinPad.jsx';
import Receipt from './Receipt.jsx';

const AVATAR_COLORS = [
  { bg: '#6d4c41', fg: '#ffffff' },
  { bg: '#1e3a5f', fg: '#ffffff' },
  { bg: '#1d4ed8', fg: '#ffffff' },
  { bg: '#047857', fg: '#ffffff' },
  { bg: '#4338ca', fg: '#ffffff' },
  { bg: '#475569', fg: '#ffffff' },
];

const initialOf = (name = '') => name.trim()[0]?.toUpperCase() || '?';
const displayAmt = (paise) => rupees(paise).replace(/\.00$/, '');
const fmtShortDate = (date) => {
  const d = new Date(date);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long' });
};

export default function BalanceScreen({
  token,
  account,
  accounts = [],
  history = [],
  isMerchant = false,
  logout,
  onVerified,
  onSeeAll,
  onStatement,
  onUpdated,
  close,
}) {
  const dialogRef = useRef(null);
  const closeRef = useRef(close);
  closeRef.current = close;

  const [balance, setBalance] = useState(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedTx, setSelectedTx] = useState(null);
  const [error, run] = useRun(logout);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    const onCancel = (e) => {
      e.preventDefault();
      if (!selectedTx) closeRef.current?.();
    };
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      if (dialog.open) dialog.close();
    };
  }, [selectedTx]);

  const submit = (enteredPin) => {
    run(async () => {
      setBusy(true);
      try {
        const res = await api('/upi/balance', { token, body: { accountId: account.id, pin: enteredPin } });
        const paise = Number(res.balancePaise ?? 0);
        setBalance(paise);
        onVerified?.(account.id, paise);
      } catch (e) {
        setPin('');
        throw e;
      } finally {
        setBusy(false);
      }
    });
  };

  const recentRows = history.slice(0, 8);
  const acctTypeLabel = account.accountType === 'CURRENT' ? 'Current account' : 'Savings account';

  return createPortal(
    <dialog ref={dialogRef} className="rcp-dialog" aria-label="Bank balance">
      <div className="gbal-screen">
        <header className="gbal-topbar">
          <button type="button" className="rcp-icon-btn" aria-label="Back" disabled={busy} onClick={close}>
            <Icon name="back" />
          </button>
        </header>

        {balance === null ? (
          <div className="gbal-pin-wrap">
            <PinPad
              length={6}
              value={pin}
              onChange={setPin}
              onSubmit={submit}
              meta={`${account.bankName} •••• ${account.last4}`}
              title="Enter UPI PIN"
              subtitle={`Verify to check your ${acctTypeLabel.toLowerCase()} balance.`}
              error={error}
              busy={busy}
            />
          </div>
        ) : (
          <div className="gbal-scroll">
            <h1 className="gbal-title">Bank balance</h1>

            <section className="gbal-hero-card">
              <strong className="gbal-amount">{rupees(balance)}</strong>
              <div className="gbal-acct-meta">
                <b>{account.bankName} •••• {account.last4}</b>
                <span>{acctTypeLabel}</span>
              </div>
            </section>

            <section className="gbal-history">
              <div className="gbal-history-head">
                <h2>Transaction history</h2>
                {onSeeAll && (
                  <button type="button" className="gbal-see-all" onClick={onSeeAll}>
                    <span>See all</span>
                    <Icon name="next" />
                  </button>
                )}
              </div>

              {recentRows.length === 0 ? (
                <p className="muted gbal-empty">Your recent transactions will appear here.</p>
              ) : (
                <ul className="gbal-list">
                  {recentRows.map((r, i) => {
                    const tone = AVATAR_COLORS[i % AVATAR_COLORS.length];
                    const isFailed = r.status === 'failed';
                    const isPending = r.status === 'pending';
                    const isReversed = r.status === 'reversed';
                    return (
                      <li key={r.id}>
                        <button type="button" className="gbal-row" onClick={() => setSelectedTx(r)}>
                          <span className="gbal-avatar" style={{ background: tone.bg, color: tone.fg }} aria-hidden="true">
                            {initialOf(r.name)}
                          </span>
                          <span className="gbal-row-mid">
                            <b>{r.name}</b>
                            <small>{fmtShortDate(r.at)}</small>
                          </span>
                          <span className="gbal-row-right">
                            <b className={isFailed ? 'muted' : (!r.sent && r.status === 'success' ? 'in' : '')}>
                              {!r.sent && r.status === 'success' ? '+' : ''}{displayAmt(r.amountPaise)}
                            </b>
                            {isFailed && <small className="gbal-status bad"><i aria-hidden="true">×</i>Failed</small>}
                            {isPending && <small className="gbal-status warn"><i aria-hidden="true">…</i>Pending</small>}
                            {isReversed && <small className="gbal-status info"><i aria-hidden="true">↺</i>Reversed</small>}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {onStatement && (
              <button type="button" className="gbal-promo" onClick={onStatement}>
                <span className="gbal-promo-icon" aria-hidden="true"><Icon name="bank" /></span>
                <span className="gbal-promo-copy">
                  <b>Account statement for {account.bankCode} •••• {account.last4}</b>
                  <span className="gbal-promo-link">Check now</span>
                </span>
              </button>
            )}

            <small className="gbal-foot-note">PaySphere · Test only</small>
          </div>
        )}
      </div>

      {selectedTx && (
        <Receipt
          transaction={selectedTx}
          token={token}
          accounts={accounts}
          isMerchant={isMerchant}
          logout={logout}
          onUpdated={onUpdated}
          close={() => setSelectedTx(null)}
        />
      )}
    </dialog>,
    document.body,
  );
}
