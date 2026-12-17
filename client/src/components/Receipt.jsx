import { rupees } from '../lib/ui.jsx';
import Sheet from './Sheet.jsx';

const stamp = (date) => new Date(date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export default function Receipt({ transaction, close }) {
  if (!transaction) return null;
  const reference = `PS-${transaction.id.toUpperCase()}`;
  const direction = transaction.self ? 'Self transfer' : transaction.sent ? 'Payment sent' : 'Payment received';
  const details = [
    'PaySphere demo receipt', `Reference: ${reference}`, `Status: ${transaction.status}`,
    `Type: ${direction}`, `Amount: ${rupees(transaction.amountPaise)}`,
    `${transaction.sent ? 'Paid to' : 'Received from'}: ${transaction.name}`,
    transaction.upiId ? `UPI ID: ${transaction.upiId}` : '',
    transaction.note ? `Note: ${transaction.note}` : '', `Date: ${stamp(transaction.at)}`,
    'Demo transaction only. Not a real bank or UPI receipt.',
  ].filter(Boolean).join('\n');

  const download = () => {
    const file = URL.createObjectURL(new Blob([details], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = file; link.download = `paysphere-receipt-${transaction.id}.txt`; link.click();
    setTimeout(() => URL.revokeObjectURL(file), 1000);
  };

  return <Sheet title="Transaction details" close={close}>
    <div className="receipt">
      <span className={`receipt-mark ${transaction.status}`}>{transaction.status === 'success' ? '✓' : '!'}</span>
      <b>{direction}</b><strong>{rupees(transaction.amountPaise)}</strong>
      <p>{transaction.name}</p><small>{stamp(transaction.at)}</small>
      <dl>
        <div><dt>Status</dt><dd>{transaction.status}</dd></div>
        <div><dt>Reference number</dt><dd className="mono">{reference}</dd></div>
        {transaction.upiId && <div><dt>UPI ID</dt><dd className="mono">{transaction.upiId}</dd></div>}
        {transaction.note && <div><dt>Note</dt><dd>{transaction.note}</dd></div>}
        {transaction.reason && <div><dt>Reason</dt><dd>{transaction.reason}</dd></div>}
      </dl>
      <small className="muted">Demo transaction only · not a real bank or UPI receipt</small>
      <button onClick={download}>Download receipt</button>
    </div>
  </Sheet>;
}
