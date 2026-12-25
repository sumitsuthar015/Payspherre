import { flushSync } from 'react-dom';

// Progressive-enhancement SPA view transition respecting prefers-reduced-motion.
export function withViewTransition(updateFn, { focusSelector } = {}) {
  const reduced = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const focusTarget = () => {
    if (!focusSelector) return;
    const el = document.querySelector(focusSelector);
    if (el && typeof el.focus === 'function') {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
  };
  if (reduced || typeof document === 'undefined' || typeof document.startViewTransition !== 'function') {
    updateFn();
    if (focusSelector) requestAnimationFrame(focusTarget);
    return;
  }
  const transition = document.startViewTransition(() => {
    flushSync(updateFn);
  });
  transition.finished.finally(focusTarget);
}
