import { useEffect, useState } from 'react';
import { rupees } from '../lib/ui.jsx';

// Clean animated status mark (check or cross) with subtle ring pulse
export function ResultMark({ ok }) {
  return (
    <div className={`result ${ok ? 'good' : 'fail'}`}>
      <span className="ring" />
      <svg viewBox="0 0 64 64" width="76" height="76" aria-hidden="true">
        <circle className="rc" cx="32" cy="32" r="28" />
        {ok ? <path className="rt" d="M19 33l9 9 17-19" /> : <path className="rt" d="M22 22l20 20M42 22L22 42" />}
      </svg>
    </div>
  );
}

// Amount that counts up smoothly to its final value
export function CountUp({ paise }) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    const start = performance.now();
    let frame;
    const tick = (now) => {
      const t = Math.min((now - start) / 700, 1);
      setValue(Math.round(paise * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paise]);
  return <p className="balance count">{rupees(value)}</p>;
}
