import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { makeQrText } from './qr.js';

export default function MyQr({ upiId, name }) {
  const [src, setSrc] = useState('');
  useEffect(() => { QRCode.toDataURL(makeQrText(upiId, name), { width: 480, margin: 2 }).then(setSrc); }, [upiId, name]);
  return (
    <div className="card center">
      <h2>My QR code</h2>
      {src && <img className="qr" src={src} alt={`QR code for ${upiId}`} />}
      <p className="muted">{upiId}</p>
      {src && <a href={src} download="my-paysphere-qr.png">Download QR</a>}
    </div>
  );
}
