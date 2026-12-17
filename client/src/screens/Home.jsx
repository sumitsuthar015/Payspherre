import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import Receipt from '../components/Receipt.jsx';
import { Rows } from './History.jsx';
import MerchantList from './MerchantList.jsx';

export const initialsOf = (name) => name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

const ACTIONS = [['To mobile', 'phone', true], ['To bank', 'bank', true], ['To self', 'swap', true], ['UPI ID', 'at', true]];
const BILLS = [['mobile', 'Mobile', 'phone'], ['electricity', 'Electricity', 'bolt'], ['fastag', 'FASTag', 'car'], ['broadband', 'Broadband', 'wifi']];

export default function Home({ upiId, account, history, people, merchants, onTransfer, onBalance, onScan, onSend, onPerson, onHistory, onBill, onAllBills, onAllPeople, onMoney, onMerchantPay }) {
  const [selectedTransaction, setSelectedTransaction] = useState(null);
  return (
    <>
      <div className="row">
        <button className="chip" onClick={() => navigator.clipboard?.writeText(upiId)} title="Copy UPI ID">⧉ {upiId}</button>
        <button className="chip soft" onClick={onBalance}>Check balance</button>
      </div>
      <div className="hero">
        <div>
          <h1>Scan &amp;<br />pay anywhere</h1>
          <p>Instant demo UPI payments</p>
          <button className="scan" onClick={onScan}><Icon name="scan" /> Scan any QR</button>
        </div>
        <span><Icon name="scan" />{account.bankCode} •• {account.last4}</span>
      </div>
      <div className="grid">
        {ACTIONS.map(([label, icon, ready]) => (
          <button key={label} className="tile" disabled={!ready} onClick={() => (icon === 'bank' ? onTransfer('bank') : icon === 'swap' ? onTransfer('self') : onSend())}><i className="bubble"><Icon name={icon} /></i>{label}</button>
        ))}
      </div>
      <div className="row"><h2>People</h2><button className="chip" onClick={onAllPeople}>See all</button></div>
      {people.length === 0 ? <p className="muted">People you pay or chat with will appear here</p> : (
        <div className="grid">
          {people.map((p) => (
            <button key={p.upiId} className="person-button" onClick={() => onPerson(p)}>
              <span className="avatar big">{initialsOf(p.name)}</span>{p.name.split(' ')[0]}
            </button>
          ))}
        </div>
      )}
      <div className="row"><h2>Bills &amp; recharges</h2><button className="chip" onClick={onAllBills}>View all</button></div>
      <div className="grid">
        {BILLS.map(([type, label, icon]) => <button key={type} className="tile" onClick={() => onBill(type)}><i className="bubble"><Icon name={icon} /></i>{label}</button>)}
      </div>
      <MerchantList merchants={merchants} onPay={onMerchantPay} />
      <section className="money-tools">
        <div className="money-tools-head">
          <span><b>Money tools</b><small>Make shared payments easier</small></span>
          <button onClick={() => onMoney('activity')}>Requests <Icon name="next" /></button>
        </div>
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
      <div className="row"><h2>Recent activity</h2><button className="chip" onClick={onHistory}>History</button></div>
      <Rows rows={history.slice(0, 4)} onSelect={setSelectedTransaction} />
      {selectedTransaction && <Receipt transaction={selectedTransaction} close={() => setSelectedTransaction(null)} />}
    </>
  );
}
