import { Router } from 'express';
import { Notification } from '../models/index.js';
import { allow } from '../middleware/auth.js';
import { CHANNELS, isPubSubActive, onBusMessage, publishBus } from '../config/pubsub.js';

const streams = new Map();
const MAX_RETRY_MS = 30_000;
export const MAX_SSE_PER_USER = 5;
let watcher = null;
let reconnectTimer = null;
let retryMs = 0;

function deliverLocal(userId, event) {
  const clients = streams.get(String(userId));
  if (!clients) return;
  const payload = `event: update\ndata: ${JSON.stringify(event)}\n\n`;
  for (const client of [...clients]) writeOrDrop(String(userId), clients, client, payload);
}

// Subscribe once so notifications fan out across horizontally scaled Node instances
onBusMessage(CHANNELS.REALTIME, (msg) => {
  if (msg?.userId && msg?.event) deliverLocal(msg.userId, msg.event);
});

function writeOrDrop(userId, clients, client, payload) {
  try {
    client.write(payload);
  } catch {
    clients.delete(client);
    if (!clients.size) streams.delete(userId);
  }
}

function scheduleReconnect(watchFn, baseDelayMs) {
  if (reconnectTimer) return;
  const wait = retryMs;
  retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startRealtime({ watch: watchFn, baseDelayMs });
  }, wait);
  reconnectTimer.unref?.();
}

export function startRealtime({
  watch = () => Notification.watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'updateLookup' }),
  baseDelayMs = 1000,
} = {}) {
  if (watcher) return watcher;
  if (!retryMs) retryMs = baseDelayMs;
  const stream = watch();
  watcher = stream;
  const handleDisconnect = (error) => {
    if (error) console.error('Notification change stream:', error.message);
    if (watcher !== stream) return;
    watcher = null;
    stream.removeAllListeners?.('close');
    stream.removeAllListeners?.('error');
    stream.close?.().catch?.(() => {});
    scheduleReconnect(watch, baseDelayMs);
  };
  stream.on('change', ({ fullDocument }) => {
    retryMs = baseDelayMs;
    if (!fullDocument) return;
    const userId = String(fullDocument.user);
    const event = { type: fullDocument.type, id: String(fullDocument._id), title: fullDocument.title, body: fullDocument.body };
    if (isPubSubActive()) {
      publishBus(CHANNELS.REALTIME, { userId, event }).then((sent) => {
        if (!sent) deliverLocal(userId, event);
      });
    } else {
      deliverLocal(userId, event);
    }
  });
  stream.on('error', handleDisconnect);
  stream.on('close', () => handleDisconnect());
  return stream;
}

export function stopRealtime() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const current = watcher;
  watcher = null;
  retryMs = 0;
  current?.removeAllListeners?.('close');
  current?.removeAllListeners?.('error');
  return current?.close?.().catch?.(() => {});
}

export const realtime = Router();
realtime.get('/events', allow('upi'), (req, res) => {
  const userId = String(req.user.id);
  const existing = streams.get(userId);
  if (existing && existing.size >= MAX_SSE_PER_USER) {
    return res.status(429).json({ error: 'Too many live connections open' });
  }
  res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
  res.flushHeaders?.();
  res.write(': connected\n\n');
  const clients = existing || new Set();
  clients.add(res); streams.set(userId, clients);
  const heartbeat = setInterval(() => writeOrDrop(userId, clients, res, ': keep-alive\n\n'), 20_000);
  heartbeat.unref?.();
  res.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(res);
    if (!clients.size) streams.delete(userId);
  });
});
