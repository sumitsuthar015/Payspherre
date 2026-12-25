import { memo, useEffect, useMemo, useState } from 'react';
import Icon from '../components/Icon.jsx';
import Receipt from '../components/Receipt.jsx';
import { api, rupees } from '../lib/ui.jsx';
import { Rows } from '../components/TransactionRows.jsx';
import ReferralAndStreak from '../components/ReferralAndStreak.jsx';
import MerchantList from './MerchantList.jsx';

export const initialsOf = (name) => name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

const displayName = (name) => {
  const first = name.trim().split(/\s+/)[0] || '';
  return first ? first[0].toUpperCase() + first.slice(1) : '';
};

// Tasteful muted heritage avatar shades (not neon candy pastels)
const AVATAR_TONES = ['av-navy', 'av-teal', 'av-slate', 'av-amber'];

const ACTIONS = [
  ['Mobile number', 'phone', 'tone-sky'],
  ['Bank account', 'bank', 'tone-indigo'],
  ['Own account', 'swap', 'tone-teal'],
  ['UPI ID', 'at', 'tone-rose'],
];
const BILLS = [
  ['mobile', 'Mobile', 'phone', 'tone-sky'],
  ['electricity', 'Electricity', 'bolt', 'tone-amber'],
  ['fastag', 'FASTag', 'car', 'tone-rose'],
  ['broadband', 'Broadband', 'wifi', 'tone-indigo'],
  ['dth', 'DTH', 'tv', 'tone-rose'],
];

export function CardHead({ title, action, onAction }) {
  return (
    <div className="card-head">
      <h2>{title}</h2>
      {action && <button className="quiet" onClick={onAction}>{action} <Icon name="next" /></button>}
    </div>
  );
}

const BILL_ICON = {
  electricity: ['bolt', 'tone-amber'],
  water: ['drop', 'tone-sky'],
  broadband: ['wifi', 'tone-indigo'],
  mobile: ['phone', 'tone-sky'],
  dth: ['tv', 'tone-rose'],
};

const reminderKey = (r) => `${r.provider}|${r.reference}`;

function reminderLabel(r) {
  if (r.daysLeft < 0) return `Overdue ${Math.abs(r.daysLeft)}d`;
  if (r.daysLeft === 0) return 'Due today';
  if (r.daysLeft === 1) return 'Due tomorrow';
  if (r.daysLeft <= 7) return `Due in ${r.daysLeft}d`;
  return `Due ${new Date(r.dueAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
}

function Home({ token, logout, name, upiId, account, accounts = [], isMerchant = false, onChanged, history, people, merchants, onTransfer, onBalance, onScan, onSend, onPerson, onHistory, onBill, onAllBills, onAllPeople, onMoney, onMerchantPay, onMerchantHub, onRewards, onMyQr }) {
  const [selectedTx, setSelectedTx] = useState(null);
  const [reminders, setReminders] = useState([]);
  const [dismissed, setDismissed] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('ps-dismissed-reminders') || '[]'); } catch { return []; }
  });

  useEffect(() => {
    let active = true;
    api('/upi/bills/reminders', { token })
      .then((rows) => { if (active && Array.isArray(rows)) setReminders(rows); })
      .catch(() => {});
    return () => { active = false; };
  }, [token, history.length]);

  const dismissReminder = (key) => {
    setDismissed((prev) => {
      const next = prev.includes(key) ? prev : [...prev, key];
      try { sessionStorage.setItem('ps-dismissed-reminders', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };

  const visibleReminders = useMemo(
    () => reminders.filter((r) => !dismissed.includes(reminderKey(r))).slice(0, 3),
    [reminders, dismissed],
  );
  const { greeting, monthLabel, monthOut, monthIn } = useMemo(() => {
    const now = new Date();
    const hour = now.getHours();
    const monthRows = history.filter((r) => {
      const d = new Date(r.at);
      return r.status === 'success' && !r.self && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    });
    return {
      greeting: hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening',
      monthLabel: now.toLocaleString('en-IN', { month: 'long' }),
      monthOut: monthRows.filter((r) => r.sent).reduce((s, r) => s + r.amountPaise, 0),
      monthIn: monthRows.filter((r) => !r.sent).reduce((s, r) => s + r.amountPaise, 0),
    };
  }, [history]);

  return (
    <div className="home-layout">
      <div className="page-head home-area-head">
        <h1>{greeting}, {displayName(name)}</h1>
      </div>

      <div className="home-main home-area-card">
        <section className="hero bank-card" aria-label="Primary account">
          <div className="bc-top">
            <span className="bc-bank">{account.bankName || account.bankCode}</span>
            <span className="bc-badge">DEBIT</span>
          </div>
          <div className="bc-mid">
            <div className="bc-chip-row">
              <span className="bc-chip" aria-hidden="true" />
              <svg className="bc-wave" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M8.5 9.5a4 4 0 0 1 0 5" />
                <path d="M12 7a7.5 7.5 0 0 1 0 10" />
                <path d="M15.5 4.5a11 11 0 0 1 0 15" />
              </svg>
            </div>
            <div className="bc-balance">
              <small>Available balance</small>
              <div>
                <strong>₹ ••••••</strong>
                <button aria-label="Check balance" onClick={onBalance}><Icon name="eye" /></button>
              </div>
            </div>
          </div>
          <div className="bc-bottom">
            <span>
              <small>Account</small>
              <b className="bc-number"><span className="bc-dots-mid">•••• •••• </span>•••• {account.last4}</b>
            </span>
            <span className="bc-upi">
              <small>UPI ID</small>
              <b>{upiId}</b>
            </span>
          </div>
        </section>

        <div className="card-actions">
          <button className="primary-act" onClick={onScan}><Icon name="scan" /><span>Scan &amp; pay</span></button>
          <button onClick={onMyQr}><Icon name="qr" /><span>My QR</span></button>
          <button onClick={onBalance}><Icon name="eye" /><span>Balance</span></button>
          <button onClick={onHistory}><Icon name="activity" /><span>Activity</span></button>
        </div>

        <div className="month-strip">
          <div className="month-cell">
            <span className="month-dot out" />
            <div><small>Spent in {monthLabel}</small><b>{rupees(monthOut)}</b></div>
          </div>
          <div className="month-cell">
            <span className="month-dot in" />
            <div><small>Received in {monthLabel}</small><b className="in">+{rupees(monthIn)}</b></div>
          </div>
        </div>
      </div>

      {visibleReminders.length > 0 && (
        <section className="bill-reminders home-area-reminders" aria-label="Upcoming bill reminders">
          {visibleReminders.map((r) => {
            const key = reminderKey(r);
            const [icon, tone] = BILL_ICON[r.type] || ['bills', 'tone-teal'];
            const statusCls = r.status === 'overdue' ? 'overdue' : r.status === 'due_today' || r.status === 'due_soon' ? 'soon' : 'upcoming';
            const preset = {
              provider: r.provider,
              reference: r.reference,
              ...((r.type === 'mobile' || r.type === 'broadband') && r.amountPaise ? { amountPaise: r.amountPaise } : {}),
            };
            return (
              <div key={key} className={`bill-reminder ${statusCls}`}>
                <span className={`bill-reminder-icon ${tone}`} aria-hidden="true"><Icon name={icon} /></span>
                <div className="bill-reminder-copy">
                  <div className="bill-reminder-top">
                    <b>{r.provider}</b>
                    <em className={`bill-due-pill ${statusCls}`}>{reminderLabel(r)}</em>
                  </div>
                  <small>{r.reference} · {rupees(r.amountPaise)}</small>
                </div>
                <button type="button" className="bill-reminder-pay" onClick={() => onBill(r.type, preset)}>Pay bill</button>
                <button type="button" className="bill-reminder-dismiss" aria-label={`Dismiss ${r.provider} reminder`} onClick={() => dismissReminder(key)}>
                  <Icon name="close" />
                </button>
              </div>
            );
          })}
        </section>
      )}

      {/* Contacts & Bills come right BEFORE Recent activity on both mobile and desktop */}
      <section className="panel home-area-contacts">
        <CardHead title="Send again" action="Contacts" onAction={onAllPeople} />
        {people.length === 0 ? (
          <p className="muted">People you pay will appear here.</p>
        ) : (
          <div className="contacts">
            {people.map((p, i) => (
              <button key={p.upiId} onClick={() => onPerson(p)} aria-label={`Pay ${p.name}`}>
                <span className={`avatar-plain ${AVATAR_TONES[i % AVATAR_TONES.length]}`}>{initialsOf(p.name)}</span>
                <span className="contact-name">{displayName(p.name)}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="panel home-area-bills">
        <CardHead title="Bills &amp; recharges" action="View all" onAction={onAllBills} />
        <div className="bills3">
          {BILLS.map(([type, label, icon, tone]) => (
            <button key={type} onClick={() => onBill(type)}>
              <span className={`bill-icon ${tone}`}><Icon name={icon} /></span>
              <span>{label}</span>
            </button>
          ))}
          <button onClick={onAllBills}>
            <span className="bill-icon tone-teal"><Icon name="bills" /></span>
            <span>All bills</span>
          </button>
        </div>
      </section>

      <section className="panel home-area-recent">
        <CardHead title="Recent activity" action="View all" onAction={onHistory} />
        <Rows rows={history.slice(0, 5)} onSelect={setSelectedTx} />
      </section>

      <div className="home-rail home-area-transfer">
        <section className="panel transfer-panel">
          <CardHead title="Transfer" action="All ways" onAction={onSend} />
          <div className="quick-list">
            {ACTIONS.map(([label, icon, tone]) => (
              <button
                key={label}
                className="quick-row"
                onClick={() => (icon === 'bank' ? onTransfer('bank') : icon === 'swap' ? onTransfer('self') : onSend())}
              >
                <span className={`ql-icon ${tone}`}><Icon name={icon} /></span>
                <span>{label}</span>
                <Icon name="next" />
              </button>
            ))}
          </div>
        </section>

        <div className="rail-split">
          <button className="rail-btn" onClick={() => onMoney('request')}>
            <span className="rb-icon tone-teal"><Icon name="down" /></span>
            <span>Request</span>
          </button>
          <button className="rail-btn" onClick={() => onMoney('split')}>
            <span className="rb-icon tone-sky"><Icon name="people" /></span>
            <span>Split bill</span>
          </button>
        </div>
      </div>

      <div className="home-area-rewards stack">
        {isMerchant && (
          <button className="reward-banner" onClick={onMerchantHub}>
            <span className="reward-icon"><Icon name="cash" /></span>
            <span>
              <strong>Merchant sales &amp; soundbox</strong>
              <small>Today&apos;s verified collections, live voice alerts &amp; refunds</small>
            </span>
            <Icon name="next" />
          </button>
        )}

        <button className="reward-banner" onClick={onRewards}>
          <span className="reward-icon"><Icon name="gift" /></span>
          <span>
            <strong>Cashback &amp; rewards</strong>
            <small>Scratch cards from ₹100+ payments</small>
          </span>
          <Icon name="next" />
        </button>
      </div>

      {merchants.length > 0 && (
        <div className="home-area-merchants">
          <MerchantList token={token} logout={logout} merchants={merchants} onPay={onMerchantPay} />
        </div>
      )}

      <ReferralAndStreak token={token} logout={logout} refreshKey={history.length} className="home-area-referrals" />
      {selectedTx && (
        <Receipt
          transaction={selectedTx}
          token={token}
          accounts={accounts.length ? accounts : [account].filter(Boolean)}
          isMerchant={isMerchant}
          logout={logout}
          onPayAgain={(upi, nm) => { setSelectedTx(null); onMerchantPay?.(upi, nm); }}
          onSplit={() => { setSelectedTx(null); onMoney?.('split'); }}
          onUpdated={onChanged}
          close={() => setSelectedTx(null)}
        />
      )}
    </div>
  );
}

export default memo(Home);
