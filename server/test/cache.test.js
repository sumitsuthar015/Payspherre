import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAllCaches,
  getCached,
  invalidateCache,
  memoizeTtl,
  setCached,
} from '../src/utils/cache.js';

test('TTL cache returns hits, expires cleanly, deduplicates in-flight calls, and invalidates', async () => {
  clearAllCaches();
  setCached('k1', { ok: true }, 5000);
  assert.deepEqual(getCached('k1'), { ok: true });

  invalidateCache('k1');
  assert.equal(getCached('k1'), undefined);

  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return ['merchant-a'];
  };
  const [a, b, c] = await Promise.all([
    memoizeTtl('merchants', 5000, loader),
    memoizeTtl('merchants', 5000, loader),
    memoizeTtl('merchants', 5000, loader),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, ['merchant-a']);
  assert.deepEqual(b, ['merchant-a']);
  assert.deepEqual(c, ['merchant-a']);

  // Second call hits memory cache without calling loader
  assert.deepEqual(await memoizeTtl('merchants', 5000, loader), ['merchant-a']);
  assert.equal(calls, 1);

  // Expiry forces reload
  setCached('short', 'old', -1);
  assert.equal(getCached('short'), undefined);

  // Rejected promises are never cached
  let failCalls = 0;
  await assert.rejects(() => memoizeTtl('flaky', 5000, async () => {
    failCalls += 1;
    throw new Error('boom');
  }), /boom/);
  assert.equal(getCached('flaky'), undefined);
  assert.equal(failCalls, 1);
});
