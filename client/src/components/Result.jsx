import { useEffect, useState } from 'react';
import { rupees } from '../lib/ui.jsx';
import { Confetti, Dog, Cat } from './Mascots.jsx';

// Big animated tick (or cross) with rings, confetti and a cheering pet
export function ResultMark({ ok }) {
  return (
    <div className={`result ${ok ? 'good' : 'fail'}`}>
      {ok && <Confetti />}
      <span className="ring r1" /><span className="ring r2" />
      <svg viewBox="0 0 64 64" width="84" height="84" aria-hidden="true">
        <circle className="rc" cx="32" cy="32" r="28" />
        {ok ? <path className="rt" d="M19 33l9 9 17-19" /> : <path className="rt" d="M21 21l22 22M43 21L21 43" />}
      </svg>
      <div className="pet">{ok ? <Dog size={64} className="cheer" /> : <Cat size={64} />}</div>
    </div>
  );
}

// Amount that counts up to its value
export function CountUp({ paise }) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    const start = performance.now(); let frame;
    const tick = (now) => {
      const t = Math.min((now - start) / 900, 1);
      setValue(Math.round(paise * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paise]);
  return <p className="balance count">{rupees(value)}</p>;
}
