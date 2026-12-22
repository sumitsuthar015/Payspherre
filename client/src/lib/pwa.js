/* global __APP_BUILD_ID__ */
// Unified PWA lifecycle:
// - Captures beforeinstallprompt + detects standalone / iOS install state
// - Live offline / back-online indicator + dispatches `paysphere:online`
// - Smart auto-update: applies new Service Worker automatically when idle, or prompts safely during active payments/PIN entry
// - Manual `checkForUpdatesNow()` using /version.json

const UPDATE_INTERVAL_MS = 15 * 60 * 1000;
const RELOAD_GUARD_KEY = 'ps-sw-last-reload';
const MIN_RELOAD_GAP_MS = 10_000;

let deferredPrompt = null;
let installed = false;
let swReg = null;
let initialized = false;
const listeners = new Set();

export const APP_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';

export function isStandaloneMode() {
  if (typeof window === 'undefined') return false;
  return (
    installed ||
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

export function isIosSafari() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) && !window.MSStream && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
}

export function getInstallState() {
  const standalone = isStandaloneMode();
  return {
    canInstall: Boolean(deferredPrompt) && !standalone,
    standalone,
    showIosHint: !standalone && !deferredPrompt && isIosSafari(),
  };
}

function notifyInstallListeners() {
  const state = getInstallState();
  listeners.forEach((fn) => fn(state));
}

export function subscribeInstallState(fn) {
  listeners.add(fn);
  fn(getInstallState());
  return () => listeners.delete(fn);
}

export async function promptInstall() {
  if (!deferredPrompt) return { outcome: 'unavailable' };
  const ev = deferredPrompt;
  deferredPrompt = null;
  ev.prompt();
  const choice = await ev.userChoice.catch(() => ({ outcome: 'dismissed' }));
  if (choice.outcome === 'accepted') installed = true;
  notifyInstallListeners();
  return choice;
}

// Capture install event immediately before React mounts
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    notifyInstallListeners();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
    notifyInstallListeners();
  });
}

function isBusyWithPaymentOrInput() {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('.pinpad, .scanner, dialog[open]')) return true;
  const active = document.activeElement;
  if (active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) && active.value?.length > 0) {
    return true;
  }
  return false;
}

function removeEl(id) {
  document.getElementById(id)?.remove();
}

function showNetPill(text, tone = 'warn', autoHideMs = 0) {
  const id = 'ps-net-pill';
  let pill = document.getElementById(id);
  if (!pill) {
    pill = document.createElement('div');
    pill.id = id;
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    document.body.append(pill);
  }
  const bg = tone === 'ok' ? 'var(--good,#059669)' : 'var(--warn,#b45309)';
  pill.style.cssText = [
    'position:fixed',
    'left:50%',
    'top:max(10px,env(safe-area-inset-top))',
    'transform:translateX(-50%)',
    'z-index:9998',
    'padding:7px 14px',
    'border-radius:999px',
    `background:${bg}`,
    'color:#ffffff',
    'font:600 12.5px/1.2 var(--font-sans,system-ui,sans-serif)',
    'box-shadow:0 8px 20px -6px rgb(15 23 42 / .35)',
    'max-width:calc(100vw - 24px)',
    'text-align:center',
  ].join(';');
  pill.textContent = text;
  if (autoHideMs > 0) {
    setTimeout(() => {
      const current = document.getElementById(id);
      if (current && current.textContent === text) current.remove();
    }, autoHideMs);
  }
}

function showUpdateBar(waitingWorker, autoUpdating = false) {
  removeEl('ps-sw-update');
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
  label.textContent = autoUpdating
    ? 'Updating PaySphere to the latest version…'
    : 'A new version of PaySphere is ready.';
  bar.append(label);

  if (!autoUpdating) {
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
    bar.append(btn, close);
  }
  document.body.append(bar);
}

function handleWaitingWorker(waitingWorker) {
  if (!waitingWorker) return;
  let lastReload = 0;
  try { lastReload = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || 0); } catch { /* ignore */ }
  const recentlyReloaded = Date.now() - lastReload < MIN_RELOAD_GAP_MS;

  // Smart auto-update when idle (and never loop right after a reload or interrupt PIN/payment entry)
  if (!recentlyReloaded && !isBusyWithPaymentOrInput()) {
    showUpdateBar(waitingWorker, true);
    setTimeout(() => {
      if (!isBusyWithPaymentOrInput()) {
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      } else {
        showUpdateBar(waitingWorker, false);
      }
    }, 1200);
    return;
  }
  showUpdateBar(waitingWorker, false);
}

export async function checkForUpdatesNow() {
  if (!import.meta.env.PROD) {
    return { status: 'dev', currentVersion: APP_BUILD_ID, latestVersion: APP_BUILD_ID };
  }
  if (!navigator.onLine) {
    return { status: 'offline', currentVersion: APP_BUILD_ID, latestVersion: null };
  }
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    const meta = res.ok ? await res.json() : null;
    if (swReg) await swReg.update().catch(() => {});
    if (swReg?.waiting) {
      handleWaitingWorker(swReg.waiting);
      return { status: 'updating', currentVersion: APP_BUILD_ID, latestVersion: meta?.buildId || null };
    }
    if (meta?.buildId && meta.buildId !== APP_BUILD_ID) {
      return { status: 'updating', currentVersion: APP_BUILD_ID, latestVersion: meta.buildId };
    }
    return { status: 'up-to-date', currentVersion: APP_BUILD_ID, latestVersion: meta?.buildId || APP_BUILD_ID };
  } catch {
    return { status: 'offline', currentVersion: APP_BUILD_ID, latestVersion: null };
  }
}

export function initPwaLifecycle() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  // Offline / Back online status pill (works in both dev & prod)
  if (!navigator.onLine) showNetPill('You’re offline — payments need internet', 'warn');
  window.addEventListener('offline', () => showNetPill('You’re offline — payments need internet', 'warn'));
  window.addEventListener('online', () => {
    showNetPill('Back online', 'ok', 2500);
    window.dispatchEvent(new CustomEvent('paysphere:online'));
    swReg?.update().catch(() => {});
  });

  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;

  window.addEventListener('load', async () => {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      try { sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now())); } catch { /* ignore */ }
      window.location.reload();
    });

    try {
      swReg = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none',
      });

      if (swReg.waiting && navigator.serviceWorker.controller) {
        handleWaitingWorker(swReg.waiting);
      }

      swReg.addEventListener('updatefound', () => {
        const next = swReg.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            handleWaitingWorker(next);
          }
        });
      });

      const pollUpdate = () => swReg?.update().catch(() => {});
      setInterval(pollUpdate, UPDATE_INTERVAL_MS);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') pollUpdate();
      });
    } catch {
      // Non-HTTPS or blocked SW; app continues normally
    }
  });
}
