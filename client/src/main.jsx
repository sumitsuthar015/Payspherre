import { createRoot } from 'react-dom/client';
import Bank from './Bank.jsx';
import Admin from './Admin.jsx';
import Upi from './Upi.jsx';
import './style.css';
import { SettingsProvider } from './settings.jsx';

const path = window.location.pathname;
const Page = path.startsWith('/admin') ? Admin : path.startsWith('/upi') ? Upi : Bank;
createRoot(document.getElementById('root')).render(<SettingsProvider><Page /></SettingsProvider>);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
