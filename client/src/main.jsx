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

function showUpdateBanner(waitingWorker) {
  if (document.getElementById('ps-sw-update')) return;
  const bar = document.createElement('div');
  bar.id = 'ps-sw-update';
  bar.setAttribute('role', 'status');
  bar.style.cssText = [
    'position:fixed',
    'left:50%',
    'bottom:max(16px,env(safe-area-inset-bottom))',
    'transform:translateX(-50%)',
    'z-index:9999',
    'display:flex',
    'align-items:center',
    'gap:12px',
    'padding:10px 14px',
    'border-radius:12px',
    'background:var(--surface,#0f172a)',
    'color:var(--text,#f8fafc)',
    'border:1px solid var(--border-strong,#334155)',
    'box-shadow:var(--shadow-lg,0 14px 30px rgb(15 23 42 / .3))',
    'font:500 14px/1.3 var(--font-sans,system-ui,sans-serif)',
    'max-width:calc(100vw - 32px)',
  ].join(';');
  const label = document.createElement('span');
  label.textContent = 'A new version of PaySphere is ready.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Update';
  btn.style.cssText = 'padding:6px 12px;border-radius:8px;font-size:13px;font-weight:600;white-space:nowrap;';
  btn.onclick = () => {
    btn.disabled = true;
    btn.textContent = 'Updating…';
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  };
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'ghost';
  close.setAttribute('aria-label', 'Dismiss update notice');
  close.textContent = '×';
  close.style.cssText = 'padding:4px 8px;border-radius:8px;font-size:16px;line-height:1;';
  close.onclick = () => bar.remove();
  bar.append(label, btn, close);
  document.body.append(bar);
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', async () => {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    try {
      const reg = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none',
      });

      if (reg.waiting && navigator.serviceWorker.controller) {
        showUpdateBanner(reg.waiting);
      }

      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateBanner(next);
          }
        });
      });

      // Check for updates periodically and when returning to the app
      const checkUpdate = () => reg.update().catch(() => {});
      setInterval(checkUpdate, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkUpdate();
      });
    } catch {
      // Service worker registration failed (e.g. non-HTTPS context); app continues normally
    }
  });
}
