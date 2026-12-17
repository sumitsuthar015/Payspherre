import { useState } from 'react';

export async function api(path, { token, body } = {}) {
  const res = await fetch('/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || 'Server is not reachable');
    error.status = res.status;
    throw error;
  }
  return data;
}

export const rupees = (paise) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });

// Runs an action, shows its error, and logs out if the session expired
export function useRun(logout) {
  const [error, setError] = useState('');
  const run = async (action) => {
    setError('');
    try { await action(); } catch (e) {
      if (e.status === 401 && logout) logout();
      setError(e.message);
    }
  };
  return [error, run];
}

export const formData = (e) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.target));
};

export const Header = ({ title, logout }) => (
  <header>
    <strong>{title}</strong>
    {logout && <button className="ghost" onClick={logout}>Log out</button>}
  </header>
);
