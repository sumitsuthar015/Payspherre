import { useState } from 'react';
import { api, rupees, useRun } from '../lib/ui.jsx';
import Sheet from '../components/Sheet.jsx';
import PinPad from '../components/PinPad.jsx';
import { statementCsv } from '../lib/csv.js';

export default function Statement({ token, account, logout, close }) {
  const [data, setData] = useState(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, run] = useRun(logout);
  const submit = (enteredPin) => {
    run(async () => {
      setBusy(true);
      try { setData(await api('/upi/statement', { token, body: { accountId: account.id, pin: enteredPin } })); }
      catch (e) { setPin(''); throw e; }
      finally { setBusy(false); }
    });
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob(['﻿' + statementCsv(data.rows)], { type: 'text/csv' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: `statement-${account.last4}.csv` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <Sheet title={`Statement • ${account.bankCode} •• ${account.last4}`} close={close}>
      {!data ? (
        <PinPad
          compact
          length={6}
          value={pin}
          onChange={setPin}
          onSubmit={submit}
          title="Enter UPI PIN"
          subtitle="Verify to view your account statement."
          error={error}
          busy={busy}
        />
      ) : (
        <>
          <p>Balance <b>{rupees(data.balancePaise)}</b></p>
          {data.rows.length === 0 && <p className="muted">No transactions yet</p>}
          <ul className="statement">
            {data.rows.map((r) => (
              <li key={r.id}>
                <span>{r.note}<small>{new Date(r.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · Bal {rupees(r.balancePaise)}</small></span>
                <b className={r.type === 'credit' ? 'in' : ''}>{r.type === 'credit' ? '+' : '-'}{rupees(r.amountPaise)}</b>
              </li>
            ))}
          </ul>
          {data.rows.length > 0 && <button onClick={download}>Download CSV</button>}
        </>
      )}
      {error && data && <p className="error">{error}</p>}
    </Sheet>
  );
}
