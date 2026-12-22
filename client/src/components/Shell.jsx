import Icon from '../components/Icon.jsx';

export function Logo() {
  return (
    <span className="logo">
      <span className="logo-mark" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="7.5" />
          <path d="M5.5 14.5c4-3 9-3 13-6" />
        </svg>
      </span>
      <span className="logo-text">PaySphere</span>
    </span>
  );
}

// Kept as a no-op export for backwards compatibility if referenced elsewhere
export function Orb() {
  return null;
}

export const NAV = [
  { label: 'Payments', items: [['Overview', 'home'], ['Send Money', 'send'], ['Bills & Recharges', 'bills'], ['Activity', 'history'], ['Rewards', 'gift']] },
  { label: 'Account', items: [['Bank Accounts', 'bank'], ['Settings', 'sliders']] },
];

// Responsive desktop sidebar (hidden below 1024px where the bottom dock is used)
export function Sidebar({ active, onNav, onSignOut }) {
  return (
    <aside className="sidebar">
      <div className="sidebar-logo"><Logo /></div>
      {NAV.map((group) => (
        <nav className="side-group" key={group.label} aria-label={group.label.toLowerCase()}>
          <p>{group.label}</p>
          <ul>
            {group.items.map(([name, icon]) => (
              <li key={name}>
                <button
                  type="button"
                  aria-current={active === name ? 'page' : undefined}
                  className={active === name ? 'on' : ''}
                  onClick={() => onNav(name)}
                >
                  <Icon name={icon} />
                  <span>{name}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      ))}
      <div className="sidebar-note">
        <b><Icon name="shield" /> Demo account</b>
        <span>Simulated balances only.</span>
        <button type="button" className="ghost" onClick={onSignOut}>Log out</button>
      </div>
    </aside>
  );
}
