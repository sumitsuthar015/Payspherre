import { memo } from 'react';
import { rupees } from '../lib/ui.jsx';
import Icon from './Icon.jsx';
import { useSettings } from '../lib/settings.jsx';

export const Rows = memo(function Rows({ rows, onSelect }) {
  const { hideActivityAmounts } = useSettings();
  if (rows.length === 0) return <p className="muted">No transactions yet</p>;
  return (
    <ul className="card">
      {rows.map((r) => {
        const failed = r.status === 'failed';
        const pending = r.status === 'pending';
        const reversed = r.status === 'reversed';
        const kind = failed ? 'bad' : pending ? 'yellow' : reversed ? '' : r.sent ? '' : 'ok';
        const label = failed ? 'Payment failed' : pending ? `Pending · ${r.state || 'DEBITED'}` : reversed ? 'Reversed' : r.self ? 'Self transfer' : r.sent ? 'Sent' : 'Received';
        const refundNote = r.refundedPaise > 0 ? (r.refundedPaise >= r.amountPaise ? ' · Refunded' : ` · Partial refund ${rupees(r.refundedPaise)}`) : '';
        const flagNote = r.escalated || r.riskFlags?.length ? ' · Flagged' : '';
        return (
          <li key={r.id} className={onSelect ? 'transaction-row clickable' : 'transaction-row'} role={onSelect ? 'button' : undefined} tabIndex={onSelect ? 0 : undefined}
            onClick={onSelect ? () => onSelect(r) : undefined}
            onKeyDown={onSelect ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(r); } } : undefined}>
            <i className={`bubble ${kind}`}><Icon name={failed || pending ? 'alert' : reversed ? 'repeat' : r.sent ? 'up' : 'down'} /></i>
            <span><b>{r.name}</b><small>{new Date(r.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · {label}{refundNote}{flagNote}{r.note && ` · ${r.note}`}</small></span>
            {failed ? null : hideActivityAmounts ? (
              <span className="amount-hidden-tag">Hidden</span>
            ) : (
              <b className={kind === 'ok' ? 'in' : ''}>{`${reversed ? '' : r.sent ? '-' : '+'}${rupees(r.amountPaise)}`}</b>
            )}
            {onSelect && (
              <span className="tx-arrow" aria-hidden="true">
                <Icon name="next" />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
});
