import { useEffect } from 'react';

// Every button gets a soft light ripple where it is tapped (skipped when reduced motion is preferred)
export function useRipple() {
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const onDown = (e) => {
      const el = e.target.closest?.('button:not(:disabled):not(.bell-button):not(.qr-button):not(.pin-key):not(.pinpad-eye), .app-link');
      if (!el || el.closest('nav') || el.closest('.ai-input')) return;
      const rect = el.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 1.6;
      const dot = document.createElement('span');
      dot.className = 'ripple';
      dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - rect.left - size / 2}px;top:${e.clientY - rect.top - size / 2}px`;
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      el.style.overflow = el.style.overflow || 'hidden';
      el.appendChild(dot);
      setTimeout(() => dot.remove(), 650);
    };
    document.addEventListener('pointerdown', onDown, { passive: true });
    return () => document.removeEventListener('pointerdown', onDown);
  }, []);
}
