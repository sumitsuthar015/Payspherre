import { Suspense, lazy, useState } from 'react';
import Icon from '../components/Icon.jsx';
import Sheet from '../components/Sheet.jsx';

const MyQr = lazy(() => import('./MyQr.jsx'));

export default function MerchantList({ token, logout, merchants, onPay }) {
  const [qrFor, setQrFor] = useState(null);
  if (!merchants.length) return null;
  return <>
    <div className="row"><h2>Demo merchants</h2><span className="chip">Pay by QR</span></div>
    <div className="merchant-grid">
      {merchants.map((m) => <article className="merchant-card" key={m.upiId}>
        <div className="merchant-brand"><i className="bubble"><Icon name="cash" /></i><span><b>{m.name}</b><small>{m.category}{m.mcc ? ` · MCC ${m.mcc}` : ''}</small></span></div>
        <p>{m.description}</p>
        <div className="merchant-actions"><button className="chip on" onClick={() => onPay(m.upiId)}>Pay shop</button><button className="chip" onClick={() => setQrFor(m)}><Icon name="qr" /> QR code</button></div>
      </article>)}
    </div>
    {qrFor && <Sheet title={qrFor.name} close={() => setQrFor(null)}><Suspense fallback={<p className="muted">Loading QR…</p>}><MyQr token={token} logout={logout} upiId={qrFor.upiId} merchantUpiId={qrFor.upiId} name={qrFor.name} title="Merchant payment QR" /></Suspense></Sheet>}
  </>;
}
