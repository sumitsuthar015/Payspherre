import Icon from '../components/Icon.jsx';
import { Orb } from '../components/Shell.jsx';
import { Rows } from './History.jsx';
import { Cat } from '../components/Mascots.jsx';
import MerchantList from './MerchantList.jsx';

export const initialsOf = (name) => name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

const TONES = ['indigo', 'violet', 'teal', 'sky', 'amber', 'rose'];
const ACTIONS = [['To mobile', 'phone', 'violet'], ['To bank', 'bank', 'sky'], ['To self', 'swap', 'indigo'], ['UPI ID', 'at', 'teal']];
const BILLS = [['mobile', 'Mobile', 'phone', 'indigo'], ['electricity', 'Electricity', 'bolt', 'amber'], ['fastag', 'FASTag', 'car', 'rose'], ['broadband', 'Broadband', 'wifi', 'sky'], ['dth', 'DTH', 'tv', 'violet']];

export function CardHead({ title, action, onAction }) {
  return <div className="card-head"><h2>{title}</h2>{action && <button className="quiet" onClick={onAction}>{action} <Icon name="next" /></button>}</div>;
}

export default function Home({ name, upiId, account, history, people, merchants, onTransfer, onBalance, onScan, onSend, onPerson, onHistory, onBill, onAllBills, onAllPeople, onMoney, onMerchantPay, onRewards, onMyQr }) {
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
  return (
    <>
      <div className="page-head">
        <p className="eyebrow">{today}</p>
        <h1>Hello, {name.split(' ')[0]}.</h1>
        <p className="sub">Here’s what’s happening with your money today.</p>
      </div>

      <section className="hero bank-card" aria-label="Your account">
        <Orb />
        <div className="bc-top">
          <span className="bc-chip" aria-hidden="true" />
          <span className="bc-bank">{(account.bankName || account.bankCode).toUpperCase()}</span>
        </div>
        <div className="bc-balance">
          <small>Available balance</small>
          <div><strong>₹ ••••••</strong><button aria-label="Check balance" onClick={onBalance}><Icon name="eye" /></button></div>
        </div>
        <div className="bc-number">•••• •••• •••• {account.last4}</div>
        <div className="bc-bottom">
          <span><small>ACCOUNT HOLDER</small><b>{name.toUpperCase()}</b></span>
          <span className="bc-upi"><small>UPI ID</small><b>{upiId}</b></span>
        </div>
      </section>
      <div className="card-actions">
        <button onClick={onScan}><Icon name="scan" />Scan &amp; Pay</button>
        <button onClick={onMyQr}><Icon name="qr" />My QR</button>
        <button onClick={onBalance}><Icon name="eye" />Balance</button>
        <button onClick={onHistory}><Icon name="activity" />Activity</button>
      </div>

      <section className="panel">
        <CardHead title="Quick payments" action="All ways" onAction={onSend} />
        <div className="tiles2">
          {ACTIONS.map(([label, icon, tone]) => (
            <button key={label} className={`tile2 tone-${tone}`} onClick={() => (icon === 'bank' ? onTransfer('bank') : icon === 'swap' ? onTransfer('self') : onSend())}><Icon name={icon} />{label}</button>
          ))}
        </div>
      </section>

      <section className="panel">
        <CardHead title="Quick send" action="Contacts" onAction={onAllPeople} />
        {people.length === 0 ? <div className="empty-pet"><Cat size={72} /><p className="muted">People you pay or chat with will appear here</p></div> : (
          <div className="contacts">
            {people.map((p, i) => (
              <button key={p.upiId} onClick={() => onPerson(p)} aria-label={`Pay ${p.name}`}>
                <span className={`avatar-tone tone-${TONES[(i + 1) % TONES.length]}`}>{initialsOf(p.name)}</span>{p.name.split(' ')[0]}
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <CardHead title="Recent activity" action="View all" onAction={onHistory} />
        <Rows rows={history.slice(0, 3)} />
      </section>

      <section className="panel">
        <CardHead title="Bills &amp; recharges" action="" />
        <div className="bills3">
          {BILLS.map(([type, label, icon, tone]) => <button key={type} onClick={() => onBill(type)}><span className={`badge tone-${tone}`}><Icon name={icon} /></span>{label}</button>)}
          <button onClick={onAllBills}><span className="badge tone-rose"><Icon name="bills" /></span>All bills</button>
        </div>
      </section>

      <button className="reward-banner" onClick={onRewards}>
        <span className="badge white"><Icon name="gift" /></span>
        <span><strong>Your rewards</strong><small>Explore demo offers</small></span>
        <Icon name="next" />
      </button>

      <MerchantList merchants={merchants} onPay={onMerchantPay} />
      <section className="money-tools panel">
        <CardHead title="Money tools" action="Requests" onAction={() => onMoney('activity')} />
        <div className="money-tools-grid">
          <button className="money-action" onClick={() => onMoney('request')}>
            <i className="bubble"><Icon name="down" /></i>
            <span><b>Request money</b><small>Ask a friend to pay</small></span>
            <Icon name="next" />
          </button>
          <button className="money-action" onClick={() => onMoney('split')}>
            <i className="bubble"><Icon name="people" /></i>
            <span><b>Split a bill</b><small>Share an expense</small></span>
            <Icon name="next" />
          </button>
        </div>
      </section>
    </>
  );
}
