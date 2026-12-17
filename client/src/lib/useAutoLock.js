import { useEffect } from 'react';

// Locks the app after a while without use, or after it was in the background for a short time
export function useAutoLock(active, lock, { hiddenMs = 30_000, idleMs = 180_000 } = {}) {
  useEffect(() => {
    if (!active) return undefined;
    let hiddenAt = 0;
    let timer;
    const reset = () => { clearTimeout(timer); timer = setTimeout(lock, idleMs); };
    const visibility = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > hiddenMs) lock();
      else reset();
    };
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((name) => window.addEventListener(name, reset, { passive: true }));
    document.addEventListener('visibilitychange', visibility);
    reset();
    return () => {
      clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, reset));
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [active, lock, hiddenMs, idleMs]);
}
