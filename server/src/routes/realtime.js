import { Router } from 'express';
import { Notification } from '../models/index.js';
import { allow } from '../middleware/auth.js';

const streams = new Map();
let watcher;

export function startRealtime() {
  if (watcher) return watcher;
  watcher = Notification.watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'updateLookup' });
  watcher.on('change', ({ fullDocument }) => {
    if (!fullDocument) return;
    const clients = streams.get(String(fullDocument.user));
    if (!clients) return;
    const data = JSON.stringify({ type: fullDocument.type, id: String(fullDocument._id), title: fullDocument.title, body: fullDocument.body });
    for (const client of clients) client.write(`event: update\ndata: ${data}\n\n`);
  });
  watcher.on('error', (error) => console.error('Notification change stream:', error.message));
  return watcher;
}

export const realtime = Router();
realtime.get('/events', allow('upi'), (req, res) => {
  res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
  res.flushHeaders?.();
  res.write(': connected\n\n');
  const userId = String(req.user.id);
  const clients = streams.get(userId) || new Set();
  clients.add(res); streams.set(userId, clients);
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(res);
    if (!clients.size) streams.delete(userId);
  });
});
