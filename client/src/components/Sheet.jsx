import { createPortal } from 'react-dom';

// Panel that slides up from the bottom. It is drawn on the page body so a blurred
// header or any other parent cannot move it out of place.
export default function Sheet({ title, close, children }) {
  return createPortal(
    <div className="sheet" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="card">
        <h2>{title}</h2>
        {children}
        <button className="ghost" onClick={close}>Close</button>
      </div>
    </div>,
    document.body,
  );
}
