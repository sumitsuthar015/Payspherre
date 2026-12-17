// A 4-digit PIN box. Digits are hidden as dots and only numbers are accepted.
export default function PinInput({ value, onChange, label, autoFocus, name }) {
  return (
    <label className="pin-field">
      {label}
      <input
        className="pin-input" name={name} type="password" inputMode="numeric" autoComplete="off"
        maxLength={4} pattern="\d{4}" placeholder="••••" autoFocus={autoFocus} required
        value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
      />
    </label>
  );
}
