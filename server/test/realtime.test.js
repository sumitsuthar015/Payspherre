import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startRealtime, stopRealtime, realtime, MAX_SSE_PER_USER } from '../src/routes/realtime.js';
import { Customer } from '../src/models/index.js';
import { sign } from '../src/middleware/auth.js';

function fakeStream() {
  const emitter = new EventEmitter();
  emitter.closed = false;
  emitter.close = async () => { emitter.closed = true; };
  return emitter;
}

test('startRealtime reconnects once after error + close and resets cleanly on stop', async (t) => {
  const streams = [];
  const origError = console.error;
  console.error = () => {};
  t.after(async () => {
    console.error = origError;
    await stopRealtime();
  });

  const watch = () => {
    const s = fakeStream();
    streams.push(s);
    return s;
  };

  startRealtime({ watch, baseDelayMs: 15 });
  assert.equal(streams.length, 1);

  // error followed immediately by close must only schedule one reconnect
  streams[0].emit('error', new Error('network reset'));
  streams[0].emit('close');
  assert.equal(streams[0].closed, true);

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(streams.length, 2);

  // a close without error also triggers reconnect
  streams[1].emit('close');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(streams.length, 3);

  await stopRealtime();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(streams.length, 3);
});

test('GET /events caps concurrent SSE connections per user', async (t) => {
  process.env.SESSION_SECRET = 'test-session-secret-that-is-not-for-production';
  t.mock.method(Customer, 'findById', (id) => {
    const p = Promise.resolve({ id, tokenVersion: 0 });
    p.select = () => p;
    return p;
  });
  const express = (await import('express')).default;
  const app = express();
  app.use('/api/upi', realtime);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((r) => {
    server.closeAllConnections?.();
    server.close(r);
  }));
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}/api/upi/events`;
  const token = sign('sse-user-1', 'upi', 0);

  const open = [];
  t.after(async () => {
    for (const item of open) {
      item.controller.abort();
      await item.reader.cancel().catch(() => {});
    }
  });
  for (let i = 0; i < MAX_SSE_PER_USER; i++) {
    const controller = new AbortController();
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    await reader.read();
    open.push({ controller, reader });
  }
  const blocked = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(blocked.status, 429);
  const dropped = open.pop();
  dropped.controller.abort();
  await dropped.reader.cancel().catch(() => {});
  await new Promise((r) => setTimeout(r, 30));
  const replacement = new AbortController();
  const reopened = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: replacement.signal });
  assert.equal(reopened.status, 200);
  const replacementReader = reopened.body.getReader();
  await replacementReader.read();
  open.push({ controller: replacement, reader: replacementReader });
});
