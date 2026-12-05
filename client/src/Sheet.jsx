// Panel that slides over the bottom of the screen
export default function Sheet({ title, close, children }) {
  return (
    <div className="sheet" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="card">
        <h2>{title}</h2>
        {children}
        <button className="ghost" onClick={close}>Close</button>
      </div>
    </div>
  );
}
