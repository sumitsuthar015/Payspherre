import { createRoot } from 'react-dom/client';
import './styles/style.css';
import { SettingsProvider } from './lib/settings.jsx';

// VITE_APP is fixed at build time, so the customer build does not contain the staff screens at all
const staff = import.meta.env.VITE_APP === 'staff';
const loadPage = () => {
  if (staff) return import('./pages/Admin.jsx').then((m) => m.default);
  const wantsUpi = window.location.pathname.startsWith('/upi');
  return wantsUpi ? import('./pages/Upi.jsx').then((m) => m.default) : import('./pages/Bank.jsx').then((m) => m.default);
};
loadPage().then((Page) => createRoot(document.getElementById('root')).render(<SettingsProvider><Page /></SettingsProvider>));

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
