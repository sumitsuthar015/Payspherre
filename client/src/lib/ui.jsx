import { useCallback, useRef, useState } from 'react';

// In production the API can live on another address (set VITE_API_URL when building, e.g. https://paysphere-api.onrender.com)
export const API = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '') + '/api';

const DEFAULT_TIMEOUT_MS = 15_000;

export async function apiWithMeta(path, { token, body, headers, method, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: body && JSON.stringify(body),
      ...(timeoutMs > 0 && typeof AbortSignal?.timeout === 'function' && { signal: AbortSignal.timeout(timeoutMs) }),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError';
    const error = new Error(timedOut ? 'Request timed out. Please try again.' : 'Server is not reachable');
    error.status = timedOut ? 504 : 0;
    throw error;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || 'Server is not reachable');
    error.status = res.status;
    throw error;
  }
  return {
    data,
    pagination: {
      page: Number(res.headers.get('X-Page')) || 1,
      limit: Number(res.headers.get('X-Limit')) || 0,
      total: res.headers.get('X-Total-Count') !== null ? Number(res.headers.get('X-Total-Count')) : null,
      hasMore: res.headers.get('X-Has-More') === 'true',
    },
    requestId: res.headers.get('X-Request-Id') || null,
  };
}

export async function api(path, options = {}) {
  const { data } = await apiWithMeta(path, options);
  return data;
}

export const rupees = (paise) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });

// Runs an action, shows its error, and logs out if the session expired
export function useRun(logout) {
  const [error, setError] = useState('');
  const logoutRef = useRef(logout);
  logoutRef.current = logout;
  const run = useCallback(async (action) => {
    setError('');
    try { await action(); } catch (e) {
      if (e.status === 401 && logoutRef.current) logoutRef.current();
      setError(e.message);
    }
  }, []);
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
