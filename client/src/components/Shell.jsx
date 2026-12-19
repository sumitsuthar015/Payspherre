import Icon from './Icon.jsx';

export function Logo() {
  return (
    <span className="logo">
      <span className="logo-mark"><svg width="25" height="25" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true"><circle cx="14" cy="14" r="7" /><ellipse cx="14" cy="14" rx="11.5" ry="4.2" transform="rotate(-38 14 14)" /><circle cx="22" cy="7" r="2" fill="currentColor" /></svg></span>
      <span className="logo-text">PaySphere</span>
    </span>
  );
}

// Decorative orbit drawing used on the home card
export function Orb() {
  return (
    <svg className="orb" viewBox="0 0 350 320" aria-hidden="true">
      <defs>
        <radialGradient id="halo"><stop stopColor="#86efaa" stopOpacity=".38" /><stop offset="1" stopColor="#86efaa" stopOpacity="0" /></radialGradient>
        <linearGradient id="orbit" x1="80" y1="240" x2="273" y2="75" gradientUnits="userSpaceOnUse"><stop stopColor="#59957d" stopOpacity=".32" /><stop offset=".48" stopColor="#a4e6b8" stopOpacity=".72" /><stop offset="1" stopColor="#e8ffd3" /></linearGradient>
      </defs>
      <ellipse cx="193" cy="166" rx="157" ry="151" fill="url(#halo)" />
      <g fill="none" stroke="#b5e4c1" strokeOpacity=".25"><circle cx="188" cy="163" r="132" strokeDasharray="1 6" /><circle cx="188" cy="163" r="147" strokeDasharray="1 8" /></g>
      <g className="orb-float" fill="none" stroke="url(#orbit)" strokeWidth="1.45">
        {Array.from({ length: 27 }, (_, i) => <ellipse key={i} cx="188" cy="163" rx={46 + i * 0.6} ry="107" transform={`rotate(${i * 6.67 + 12} 188 163)`} />)}
        <path d="M182 147h17m-17 8h17m-13-8c14 0 14 17 0 17l12 12" stroke="#e7ffdb" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <circle cx="275" cy="66" r="3" fill="#d6ffc2" /><circle cx="80" cy="231" r="2.5" fill="#d6ffc2" />
    </svg>
  );
}

export const NAV = [
  { label: 'PAYMENTS', items: [['Overview', 'home'], ['Send Money', 'send'], ['Bills & Recharges', 'bills'], ['Activity', 'history'], ['Rewards', 'gift']] },
  { label: 'ACCOUNT', items: [['Bank Accounts', 'bank'], ['Settings', 'sliders'], ['Help & Support', 'help']] },
];

// Desktop sidebar (hidden on phones, where the bottom dock is used)
export function Sidebar({ active, onNav, onSignOut }) {
  return (
    <aside className="sidebar">
      <div className="sidebar-logo"><Logo /></div>
      {NAV.map((group) => (
        <div className="side-group" role="navigation" key={group.label} aria-label={group.label.toLowerCase()}>
          <p>{group.label}</p>
          <ul>{group.items.map(([name, icon]) => (
            <li key={name}><button aria-current={active === name ? 'page' : undefined} className={active === name ? 'on' : ''} onClick={() => onNav(name)}><Icon name={icon} />{name}</button></li>
          ))}</ul>
        </div>
      ))}
      <div className="sidebar-note">
        <b><Icon name="shield" /> Demo workspace</b>
        <span>Try payments without moving real money.</span>
        <button onClick={onSignOut}>Log out</button>
      </div>
    </aside>
  );
}
