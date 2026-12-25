// Shared TTL cache: uses Redis when ready (stateless multi-instance caching)
// with automatic in-memory fallback and in-flight deduplication.
import { CHANNELS, onBusMessage, publishBus } from '../config/pubsub.js';
import { redis } from '../config/redis.js';

const REDIS_PREFIX = 'ps:cache:';
const store = new Map();
const inflight = new Map();

function redisReady() {
  return Boolean(redis && redis.isReady && typeof redis.get === 'function');
}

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
  if (redisReady() && typeof redis.set === 'function') {
    const ttlSec = Math.max(1, Math.ceil(ttlMs / 1000));
    redis.set(`${REDIS_PREFIX}${key}`, JSON.stringify(value), { EX: ttlSec }).catch(() => {});
  }
  return value;
}

export function invalidateCache(key) {
  store.delete(key);
  inflight.delete(key);
  if (redisReady() && typeof redis.del === 'function') {
    redis.del(`${REDIS_PREFIX}${key}`).catch(() => {});
  }
  publishBus(CHANNELS.CACHE_INVALIDATE, { key }).catch(() => {});
}

export function clearAllCaches() {
  store.clear();
  inflight.clear();
}

export async function memoizeTtl(key, ttlMs, loader) {
  const cached = getCached(key);
  if (cached !== undefined) return cached;

  if (redisReady()) {
    try {
      const raw = await redis.get(`${REDIS_PREFIX}${key}`);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        store.set(key, { value: parsed, expiresAt: Date.now() + Math.min(ttlMs, 5_000) });
        return parsed;
      }
    } catch {
      // Fall through cleanly to loader on Redis read/parse failure
    }
  }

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
