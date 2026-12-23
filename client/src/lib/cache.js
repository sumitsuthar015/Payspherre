// Client-side TTL cache (memory + sessionStorage) for static menus & catalogs (billers, banks, etc.)
const mem = new Map();
const inflight = new Map();
const PREFIX = 'ps-cache:';

function readStored(key) {
  try {
    const raw = sessionStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || Date.now() >= entry.expiresAt) {
      sessionStorage.removeItem(PREFIX + key);
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

function writeStored(key, entry) {
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify(entry));
  } catch { /* storage blocked or quota exceeded */ }
}

export function cachedFetch(key, ttlMs, loader) {
  const inMem = mem.get(key);
  if (inMem && Date.now() < inMem.expiresAt) return Promise.resolve(inMem.value);

  const stored = readStored(key);
  if (stored) {
    mem.set(key, stored);
    return Promise.resolve(stored.value);
  }

  const running = inflight.get(key);
  if (running) return running;

  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      const entry = { value, expiresAt: Date.now() + ttlMs };
      mem.set(key, entry);
      writeStored(key, entry);
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}
