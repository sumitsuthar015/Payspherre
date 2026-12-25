import { createRoot } from 'react-dom/client';
import './styles/style.css';
import { SettingsProvider } from './lib/settings.jsx';
import { initPwaLifecycle } from './lib/pwa.js';
import { initResponsiveTables } from './lib/responsiveTables.js';

// Pre-warm DNS + TLS handshake to the remote API origin while app bundles load
const apiUrl = import.meta.env.VITE_API_URL;
if (apiUrl && typeof document !== 'undefined') {
  try {
    const origin = new URL(apiUrl).origin;
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
  } catch { /* ignore invalid URL */ }
}

// VITE_APP is fixed at build time, so the customer build does not contain the staff screens at all
const staff = import.meta.env.VITE_APP === 'staff';
const loadPage = () => {
  if (staff) return import('./pages/Admin.jsx').then((m) => m.default);
  const wantsUpi = window.location.pathname.startsWith('/upi');
  return wantsUpi ? import('./pages/Upi.jsx').then((m) => m.default) : import('./pages/Bank.jsx').then((m) => m.default);
};
loadPage().then((Page) => createRoot(document.getElementById('root')).render(<SettingsProvider><Page /></SettingsProvider>));

initResponsiveTables();
initPwaLifecycle();
