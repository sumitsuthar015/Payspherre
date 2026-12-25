import { useEffect } from 'react';

// Tracks the on-screen virtual keyboard height via VisualViewport (for iOS Safari & overlay PWAs)
// and publishes it as CSS variable --kb-inset so bottom action bars stay above the keyboard.
export function useKeyboardInset() {
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const root = document.documentElement;
    const vv = window.visualViewport;
    const update = () => {
      if (!vv) {
        root.style.setProperty('--kb-inset', '0px');
        return;
      }
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      root.style.setProperty('--kb-inset', `${inset}px`);
    };
    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      root.style.setProperty('--kb-inset', '0px');
    };
  }, []);
}
