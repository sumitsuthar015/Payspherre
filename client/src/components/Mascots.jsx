// Small animated drawings used around the app. Pure SVG + CSS, no images.
export function Cat({ size = 96, className = '' }) {
  return (
    <svg className={`mascot cat ${className}`} width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="Cat">
      <g className="cat-tail"><path d="M88 96c24-2 28-30 12-38" fill="none" stroke="#f0a35e" strokeWidth="9" strokeLinecap="round" /></g>
      <ellipse cx="60" cy="96" rx="32" ry="20" fill="#f6b26b" />
      <path d="M30 40l4-24 20 14zM90 40l-4-24-20 14z" fill="#f6b26b" /><path d="M36 34l2-10 9 6zM84 34l-2-10-9 6z" fill="#ffd9d9" />
      <circle cx="60" cy="58" r="30" fill="#f6b26b" />
      <path d="M44 38l3 8M60 34v9M76 38l-3 8" stroke="#e08a3c" strokeWidth="3.5" strokeLinecap="round" />
      <g className="blink"><ellipse cx="48" cy="58" rx="4.500" ry="6" fill="#17382d" /><ellipse cx="72" cy="58" rx="4.500" ry="6" fill="#17382d" /></g>
      <circle cx="49.500" cy="55.500" r="1.600" fill="#fff" /><circle cx="73.500" cy="55.500" r="1.600" fill="#fff" />
      <path d="M56 67l4 4 4-4z" fill="#e27a8d" /><path d="M60 71v4M54 76c3 3 9 3 12 0" fill="none" stroke="#17382d" strokeWidth="2" strokeLinecap="round" />
      <path d="M36 66l-14-3M36 71l-14 3M84 66l14-3M84 71l14 3" stroke="#17382d" strokeWidth="1.600" strokeLinecap="round" opacity=".5" />
    </svg>
  );
}

export function Dog({ size = 96, className = '' }) {
  return (
    <svg className={`mascot dog ${className}`} width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="Dog">
      <g className="dog-tail"><path d="M90 98c14-4 18-20 10-30" fill="none" stroke="#c98b52" strokeWidth="9" strokeLinecap="round" /></g>
      <ellipse cx="60" cy="98" rx="32" ry="19" fill="#e0a468" />
      <g className="dog-ear l"><path d="M32 40c-14 4-16 28-6 38 8-4 14-18 12-34z" fill="#8a5a2f" /></g>
      <g className="dog-ear r"><path d="M88 40c14 4 16 28 6 38-8-4-14-18-12-34z" fill="#8a5a2f" /></g>
      <circle cx="60" cy="58" r="29" fill="#e0a468" />
      <ellipse cx="60" cy="68" rx="15" ry="12" fill="#f8e3c8" />
      <g className="blink"><circle cx="48" cy="54" r="4.500" fill="#17382d" /><circle cx="72" cy="54" r="4.500" fill="#17382d" /></g>
      <circle cx="49.500" cy="52.500" r="1.500" fill="#fff" /><circle cx="73.500" cy="52.500" r="1.500" fill="#fff" />
      <ellipse cx="60" cy="63" rx="6" ry="4.500" fill="#17382d" />
      <path d="M60 67v5M52 74c4 4 12 4 16 0" fill="none" stroke="#17382d" strokeWidth="2" strokeLinecap="round" />
      <path className="tongue" d="M57 76c0 8 6 8 6 0z" fill="#ef7f8e" />
    </svg>
  );
}

export function House({ size = 110, className = '' }) {
  return (
    <svg className={`mascot house ${className}`} width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="House">
      <g className="smoke"><circle cx="86" cy="22" r="5" /><circle cx="90" cy="14" r="4" /><circle cx="86" cy="7" r="3" /></g>
      <rect x="80" y="26" width="12" height="22" fill="#a06a4a" />
      <path d="M12 58L60 18l48 40z" fill="#c2563f" /><path d="M20 58h80v46H20z" fill="#fff7ea" stroke="#e8d9bd" strokeWidth="2" />
      <rect x="52" y="72" width="18" height="32" rx="3" fill="#17382d" /><circle cx="66" cy="89" r="1.600" fill="#d9fbd5" />
      <rect className="win" x="28" y="68" width="16" height="16" rx="2" fill="#ffd66b" /><rect className="win w2" x="78" y="68" width="16" height="16" rx="2" fill="#ffd66b" />
      <path d="M36 68v16M28 76h16M86 68v16M78 76h16" stroke="#c9a24a" strokeWidth="1.500" />
      <rect x="8" y="104" width="104" height="5" rx="2.500" fill="#9fd08e" />
    </svg>
  );
}

export function Car({ size = 110, className = '' }) {
  return (
    <svg className={`mascot car ${className}`} width={size} height={size * 0.62} viewBox="0 0 140 86" role="img" aria-label="Car">
      <g className="speed"><path d="M2 40h18M0 50h14M6 60h16" stroke="#17382d" strokeWidth="3" strokeLinecap="round" opacity=".25" /></g>
      <g className="car-body">
        <path d="M26 52l10-20c2-4 6-6 10-6h38c5 0 9 2 12 6l12 14c6 1 10 5 10 10v6H26z" fill="#2f9e6e" />
        <path d="M43 32h20v14H36zM68 32h18c2 0 3 1 4 2l8 12H68z" fill="#d9fbd5" />
        <rect x="112" y="52" width="10" height="5" rx="2" fill="#ffe28a" />
      </g>
      {[48, 104].map((x) => (
        <g key={x} className="wheel" style={{ transformOrigin: `${x}px 66px` }}>
          <circle cx={x} cy="66" r="12" fill="#17382d" /><circle cx={x} cy="66" r="5" fill="#d9fbd5" />
          <path d={`M${x} 56v20M${x - 10} 66h20`} stroke="#d9fbd5" strokeWidth="1.500" />
        </g>
      ))}
    </svg>
  );
}

// Home scenery: house and a car driving along the road
export function Scenery({ onHome, onCar }) {
  return (
    <div className="scenery">
      <div className="sun" />
      <i className="cloud c1" /><i className="cloud c2" />
      <button className="scene-house" onClick={onHome} aria-label="Pay electricity bill"><House size={104} /><span>Home bills</span></button>
      <button className="scene-car" onClick={onCar} aria-label="Recharge FASTag"><Car size={104} /><span>FASTag</span></button>
      <div className="road"><b /></div>
    </div>
  );
}

export function Confetti({ count = 34 }) {
  const colors = ['#d9fbd5', '#7ad39a', '#17382d', '#ffd66b', '#ff9bb3', '#8bc5ff'];
  return (
    <div className="confetti" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <i key={i} style={{ '--x': `${(Math.sin(i * 12.9898) * 43758.5453 % 1 + 1) % 1 * 100 - 50}px`, '--r': `${i * 47}deg`, '--d': `${(i % 7) * 60}ms`, '--c': colors[i % colors.length], left: `${(i * 29) % 100}%` }} />
      ))}
    </div>
  );
}

// Background layer: pets, houses and cars that keep moving across the screen behind the content
export function Ambient() {
  const walkers = [
    ['cat', 12, 26, 26, 0, <Cat size={54} />], ['dog', 38, 20, 14, -6, <Dog size={58} />], ['car', 70, 16, 8, -3, <Car size={92} />],
    ['house', 22, 46, 36, -10, <House size={70} />], ['cat', 86, 30, 22, -14, <Cat size={46} />, true], ['dog', 56, 24, 30, -20, <Dog size={46} />, true],
    ['car', 92, 14, 12, -8, <Car size={70} />, true], ['house', 8, 52, 44, -26, <House size={52} />, true],
  ];
  return (
    <div className="ambient" aria-hidden="true">
      {walkers.map(([kind, top, , secs, delay, node, back], i) => (
        <div key={i} className={`walker ${kind} ${back ? 'back' : ''}`} style={{ top: `${top}%`, animationDuration: `${secs}s`, animationDelay: `${delay}s` }}><div className="step">{node}</div></div>
      ))}
      {[0, 1, 2, 3, 4].map((i) => <i key={i} className="floaty" style={{ left: `${12 + i * 19}%`, animationDelay: `${i * -3.2}s` }}>{['₹', '★', '₹', '♥', '★'][i]}</i>)}
    </div>
  );
}
