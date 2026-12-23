// Optional Redis pub/sub bus for horizontal scaling across multiple API instances.
// Gracefully falls back to single-instance delivery when Redis pub/sub is not started (e.g. unit tests).
import { redis } from './redis.js';

export const CHANNELS = Object.freeze({
  REALTIME: 'paysphere:realtime',
  CACHE_INVALIDATE: 'paysphere:cache-invalidate',
});

let pubClient = null;
let subClient = null;
const handlers = new Map();

export function onBusMessage(channel, handler) {
  if (!handlers.has(channel)) handlers.set(channel, new Set());
  handlers.get(channel).add(handler);
  return () => handlers.get(channel)?.delete(handler);
}

export async function publishBus(channel, payload) {
  if (!pubClient?.isReady) return false;
  try {
    await pubClient.publish(channel, JSON.stringify(payload));
    return true;
  } catch (err) {
    console.error(`Pub/Sub publish error (${channel}):`, err.message);
    return false;
  }
}

export function isPubSubActive() {
  return Boolean(pubClient?.isReady && subClient?.isReady);
}

export async function startPubSub() {
  if (pubClient || !redis.isOpen) return false;
  try {
    pubClient = redis.duplicate();
    subClient = redis.duplicate();
    pubClient.on('error', (e) => console.error('Redis pub:', e.message));
    subClient.on('error', (e) => console.error('Redis sub:', e.message));
    await Promise.all([pubClient.connect(), subClient.connect()]);
    for (const channel of Object.values(CHANNELS)) {
      await subClient.subscribe(channel, (raw) => {
        let parsed;
        try { parsed = JSON.parse(raw); } catch { return; }
        for (const fn of handlers.get(channel) || []) {
          try { fn(parsed); } catch (err) { console.error(`Pub/Sub handler error (${channel}):`, err.message); }
        }
      });
    }
    return true;
  } catch (err) {
    console.error('Pub/Sub disabled:', err.message);
    await stopPubSub();
    return false;
  }
}

export async function stopPubSub() {
  const pub = pubClient;
  const sub = subClient;
  pubClient = null;
  subClient = null;
  await Promise.allSettled([
    pub?.isOpen ? pub.quit() : Promise.resolve(),
    sub?.isOpen ? sub.quit() : Promise.resolve(),
  ]);
}
