import { useState } from 'react';

// In production the API can live on another address (set VITE_API_URL when building, e.g. https://paysphere-api.onrender.com)
export const API = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '') + '/api';

export async function api(path, { token, body, headers, method } = {}) {
  const res = await fetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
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

export const newRequestId = () => {
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

export const Header = ({ title, logout }) => (
  <header>
    <strong>{title}</strong>
    {logout && <button className="ghost" onClick={logout}>Log out</button>}
  </header>
);
