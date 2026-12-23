import { useCallback, useEffect, useState } from 'react';
import { api, rupees, useRun } from '../lib/ui.jsx';
import { cachedFetch } from '../lib/cache.js';
import Icon from '../components/Icon.jsx';

const CATEGORIES = [['fastag', 'car', 'FASTag'], ['broadband', 'wifi', 'Broadband'], ['dth', 'tv', 'DTH'], ['water', 'drop', 'Water']];
const short = (paise) => rupees(paise).replace('.00', '');

export default function Bills({ token, mobile, logout, onBill, close }) {
  const [billers, setBillers] = useState(null);
  const [due, setDue] = useState(null);
  const [error, run] = useRun(logout);
  // Each demo user gets a sample electricity connection based on the mobile number
  const reference = mobile.slice(-8);

  const load = useCallback(async () => {
    const all = await cachedFetch('upi-billers', 3_600_000, () => api('/upi/billers', { token }));
    setBillers(all);
    const provider = all.electricity.providers[0];
    setDue({ provider, ...(await api('/upi/bill-fetch', { token, body: { type: 'electricity', provider, reference } })) });
  }, [token, reference]);
  useEffect(() => { run(load); }, [load]);

  return (
    <>
      <div className="pay-top">
        <button className="round" aria-label="Back" onClick={close}><Icon name="back" /></button>
        <b>Bills &amp; recharges</b>
        <em className="zero">Zero fee</em>
      </div>
      <div className="body">
        <div className="heading"><h2>Due soon</h2><button onClick={() => onBill('electricity')}>Other consumer no.</button></div>
        {due && (
          <div className="card">
            <div className="due">
              <i className="bubble yellow"><Icon name="bolt" /></i>
              <span><b>{due.provider}</b><small>Demo consumer #{reference} · {due.month}</small></span>
              <b>{short(due.amountPaise)}</b>
            </div>
            <div className="due-foot">
              <small>{due.paid ? 'Paid this month' : 'Scratch card on ₹100+'}</small>
              {due.paid ? <span className="in">✓ Paid</span>
                : <button onClick={() => onBill('electricity', { provider: due.provider, reference })}>Pay {short(due.amountPaise)}</button>}
            </div>
          </div>
        )}

        <h2>Mobile recharge</h2>
        {billers && (
          <div className="card">
            <div className="heading flat">
              <span><b>+91 {mobile.slice(0, 5)} {mobile.slice(5)}</b><small>{billers.mobile.providers[0]} • Prepaid</small></span>
              <button onClick={() => onBill('mobile')}>Change</button>
            </div>
            <div className="plans">
              {billers.mobile.plans.slice(0, 3).map((p) => (
                <button key={p.id} onClick={() => onBill('mobile', { provider: billers.mobile.providers[0], reference: mobile, amountPaise: p.amountPaise })}>
                  <b>{short(p.amountPaise)}</b><small>{p.text.split(' · ').slice(0, 2).join(' · ')}</small>
                </button>
              ))}
            </div>
          </div>
        )}

        <h2>All categories</h2>
        <div className="grid">
          {CATEGORIES.map(([type, icon, label]) => (
            <button key={type} className="tile" onClick={() => onBill(type)}><i className="bubble"><Icon name={icon} /></i>{label}</button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    </>
  );
}
