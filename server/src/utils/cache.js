// Lightweight in-memory TTL cache with in-flight deduplication and optional cross-instance invalidation.
import { CHANNELS, onBusMessage, publishBus } from '../config/pubsub.js';

const store = new Map();
const inflight = new Map();

onBusMessage(CHANNELS.CACHE_INVALIDATE, (msg) => {
  if (typeof msg?.key === 'string') {
    store.delete(msg.key);
    inflight.delete(msg.key);
  }
});

export function getCached(key) {
  const hit = store.get(key);
  if (!hit) return undefined;
  if (Date.now() >= hit.expiresAt) {
    store.delete(key);
    return undefined;
  }
  return hit.value;
}

export function setCached(key, value, ttlMs) {
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

export function invalidateCache(key) {
  store.delete(key);
  inflight.delete(key);
  publishBus(CHANNELS.CACHE_INVALIDATE, { key }).catch(() => {});
}

export function clearAllCaches() {
  store.clear();
  inflight.clear();
}

export function memoizeTtl(key, ttlMs, loader) {
  const cached = getCached(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const running = inflight.get(key);
  if (running) return running;
  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      setCached(key, value, ttlMs);
      return value;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}
