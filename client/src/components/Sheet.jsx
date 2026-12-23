import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

// Native modal dialog: renders in the top layer with built-in Esc handling, focus
// management, light-dismiss via closedby="any", and a pointer fallback for Safari.
export default function Sheet({ title, close, children }) {
  const ref = useRef(null);
  const titleId = useId();
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    if (!dialog.open) {
      dialog.showModal();
      const target = dialog.querySelector('[data-dialog-autofocus]');
      if (target) target.focus({ preventScroll: true });
    }

    const handleClose = () => {
      dialog.returnValue = '';
      closeRef.current?.();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback light-dismiss for browsers without <dialog closedby="any">
    let removeFallback;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onDown = (e) => { pressedOutside = isOutside(e); };
      const onUp = (e) => { if (pressedOutside && isOutside(e)) dialog.close(); };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      removeFallback = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      removeFallback?.();
      if (dialog.open) dialog.close();
    };
  }, []);

  return createPortal(
    <dialog ref={ref} className="sheet" closedby="any" aria-labelledby={titleId}>
      <div className="sheet-card">
        <div className="sheet-head">
          <h2 id={titleId}>{title}</h2>
          <form method="dialog">
            <button type="submit" className="ghost sheet-close" aria-label="Close">✕</button>
          </form>
        </div>
        <div className="sheet-body">{children}</div>
        <form method="dialog">
          <button type="submit" className="ghost sheet-done">Close</button>
        </form>
      </div>
    </dialog>,
    document.body,
  );
}
