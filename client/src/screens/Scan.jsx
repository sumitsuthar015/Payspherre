import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { readQrText } from '../lib/qr.js';
import Icon from '../components/Icon.jsx';
import Sheet from '../components/Sheet.jsx';
import MyQr from './MyQr.jsx';
import { initialsOf } from './Home.jsx';

// Returns the text inside a QR code drawn from a video frame or picture
function decode(source, width, height) {
  const scale = Math.min(1, 800 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(data, canvas.width, canvas.height)?.data;
}

export default function Scan({ me, history, onResult, close }) {
  const video = useRef(null);
  const [message, setMessage] = useState('Align a PaySphere QR code inside the frame');
  const found = useRef(false);
  const track = useRef(null);
  const [torch, setTorch] = useState(false);
  const [showQr, setShowQr] = useState(false);
  // Latest four different people (bills have no UPI ID)
  const people = [...new Map(history.filter((r) => r.upiId).map((r) => [r.upiId, r])).values()].slice(0, 4);

  const pay = (to) => onResult({ to, amount: '' });
  const submit = (e) => {
    e.preventDefault();
    const to = new FormData(e.target).get('to').trim();
    if (to) pay(to);
  };
  // Only some phone cameras let a web page switch the torch on
  const toggleTorch = async () => {
    if (!track.current?.getCapabilities?.().torch) return setMessage('Torch is not available on this device');
    try {
      await track.current.applyConstraints({ advanced: [{ torch: !torch }] });
      setTorch(!torch);
    } catch {
      setMessage('Could not switch the torch');
    }
  };

  const handle = (text) => {
    if (!text || found.current) return;
    const result = readQrText(text);
    if (!result) return setMessage('This is not a PaySphere QR code');
    found.current = true;
    onResult(result);
  };

  useEffect(() => {
    let stream, timer, stopped = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        track.current = stream.getVideoTracks()[0];
        video.current.srcObject = stream;
        await video.current.play();
        timer = setInterval(() => {
          const v = video.current;
          if (v?.videoWidth) handle(decode(v, v.videoWidth, v.videoHeight));
        }, 300);
      } catch {
        if (!stopped) setMessage('Camera not available. Upload a QR picture instead');
      }
    })();
    return () => { stopped = true; clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  const upload = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return setMessage('Choose an image file');
    if (file.size > 5 * 1024 * 1024) return setMessage('Image must be 5 MB or smaller');
    let image;
    try {
      image = await createImageBitmap(file);
      const text = decode(image, image.width, image.height);
      if (text) handle(text); else setMessage('No QR code found in that picture');
    } catch {
      setMessage('Could not read that file');
    } finally {
      image?.close?.();
    }
  };

  return (
    <div className="scanner">
      <div className="viewfinder">
        <video ref={video} muted playsInline />
        <div className="scan-top">
          <button aria-label="Back" onClick={close}><Icon name="back" /></button>
          <b>Scan &amp; pay</b>
          <button aria-label="My QR code" onClick={() => setShowQr(true)}><Icon name="qr" /></button>
        </div>
        <div className="frame"><i /><i /><i /><i /><hr /></div>
        <p className="hint">{message}</p>
        <div className="scan-tools">
          <label><Icon name="image" />Upload QR<input type="file" accept="image/*" onChange={upload} hidden /></label>
          <button onClick={toggleTorch} aria-pressed={torch}><Icon name="torch" />{torch ? 'Torch on' : 'Torch'}</button>
        </div>
      </div>

      <div className="drawer">
        <span className="handle" />
        <form className="pay-search" onSubmit={submit}>
          <Icon name="search" />
          <input name="to" placeholder="Enter phone number or UPI ID" aria-label="Phone number or UPI ID" />
          <button>Pay</button>
        </form>
        <div className="heading"><h2>Pay again</h2><small>Instant demo UPI</small></div>
        {people.length === 0 ? <p className="muted">People you pay will appear here</p> : (
          <div className="grid">
            {people.map((p) => (
              <button key={p.upiId} className="person-button" onClick={() => pay(p.upiId)}>
                <span className="avatar big">{initialsOf(p.name)}</span>{p.name.split(' ')[0]}
              </button>
            ))}
          </div>
        )}
        <div className="supports">Supports <span className="chip">PaySphere QR</span><span className="chip">Demo money</span></div>
      </div>

      {showQr && <Sheet title="Receive money" close={() => setShowQr(false)}><MyQr upiId={me.upiId} name={me.name} /></Sheet>}
    </div>
  );
}
