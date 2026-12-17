import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { makeQrText } from '../lib/qr.js';

export default function MyQr({ upiId, name, title = 'My QR code' }) {
  const [src, setSrc] = useState('');
  const [amount, setAmount] = useState('');
  const fixedAmount = Number(amount);
  const validAmount = Number.isFinite(fixedAmount) && fixedAmount >= 1 && fixedAmount <= 100000;
  useEffect(() => { QRCode.toDataURL(makeQrText(upiId, name, validAmount ? amount : ''), { width: 480, margin: 2 }).then(setSrc); }, [upiId, name, amount, validAmount]);
  return (
    <div className="card center">
      <h2>{title}</h2>
      <label className="fixed-qr-amount">Fixed amount (optional, ₹)<input type="number" min="1" max="100000" step="0.01" inputMode="decimal" placeholder="Leave blank for any amount" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      {src && <img className="qr" src={src} alt={`QR code for ${upiId}`} />}
      <p className="muted">{upiId}{validAmount && ` · ₹${fixedAmount.toFixed(2)} fixed`}</p>
      {amount && !validAmount && <small className="error">Enter an amount from ₹1 to ₹1,00,000</small>}
      {src && <a href={src} download={`${upiId}-paysphere-qr.png`}>Download QR</a>}
    </div>
  );
}
