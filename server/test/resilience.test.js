import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BREAKER_STATES,
  createCircuitBreaker,
  getBreakerSnapshot,
  canAttemptBank,
  recordBankFailure,
  recordBankSuccess,
  resetBreakers,
} from '../src/services/switch/circuitBreaker.js';
import { createJobQueue } from '../src/services/jobQueue.js';
import { CHANNELS, isPubSubActive, onBusMessage, publishBus } from '../src/config/pubsub.js';

test('circuit breaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED and re-opens on failed probe', () => {
  let now = 1_000_000;
  const breaker = createCircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 5_000, nowFn: () => now });

  assert.equal(breaker.snapshot().state, BREAKER_STATES.CLOSED);
  assert.equal(breaker.canAttempt(), true);

  breaker.recordFailure('timeout 1');
  breaker.recordFailure('timeout 2');
  assert.equal(breaker.snapshot().state, BREAKER_STATES.CLOSED);

  breaker.recordFailure('timeout 3');
  assert.equal(breaker.snapshot().state, BREAKER_STATES.OPEN);
  assert.equal(breaker.canAttempt(), false);
  assert.equal(breaker.snapshot().retryAfterMs, 5_000);

  // Cooldown expires -> HALF_OPEN allows exactly one probe call
  now += 5_001;
  assert.equal(breaker.canAttempt(), true);
  assert.equal(breaker.snapshot().state, BREAKER_STATES.HALF_OPEN);
  assert.equal(breaker.canAttempt(), false);

  // Failed probe re-opens the circuit
  breaker.recordFailure('still offline');
  assert.equal(breaker.snapshot().state, BREAKER_STATES.OPEN);

  // After second cooldown, successful probe closes the circuit cleanly
  now += 5_001;
  assert.equal(breaker.canAttempt(), true);
  breaker.recordSuccess();
  assert.equal(breaker.snapshot().state, BREAKER_STATES.CLOSED);
  assert.equal(breaker.snapshot().consecutiveFailures, 0);
});

test('bank circuit breaker registry isolates banks and resets cleanly', () => {
  resetBreakers();
  recordBankFailure('KONK', 'down 1');
  recordBankFailure('KONK', 'down 2');
  recordBankFailure('KONK', 'down 3');

  assert.equal(canAttemptBank('KONK'), false);
  assert.equal(canAttemptBank('SAHY'), true);
  assert.equal(canAttemptBank('NILA'), true);
  assert.equal(getBreakerSnapshot().KONK.state, BREAKER_STATES.OPEN);

  recordBankSuccess('KONK');
  assert.equal(canAttemptBank('KONK'), true);
  resetBreakers();
});

test('job queue deduplicates active keys, caps concurrency, and retries with backoff', async () => {
  let active = 0;
  let maxActive = 0;
  const errors = [];
  const queue = createJobQueue({
    concurrency: 2,
    maxRetries: 2,
    baseDelayMs: 10,
    onError: (job, err) => errors.push(`${job.name}:${err.message}`),
  });

  const makeWork = () => async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 25));
    active -= 1;
  };

  assert.deepEqual(queue.enqueue('task-1', makeWork(), { dedupeKey: 'dup' }), { accepted: true, deduped: false });
  assert.deepEqual(queue.enqueue('task-dup', makeWork(), { dedupeKey: 'dup' }), { accepted: false, deduped: true });
  queue.enqueue('task-2', makeWork());
  queue.enqueue('task-3', makeWork());

  let flakyAttempts = 0;
  queue.enqueue('flaky', async () => {
    flakyAttempts += 1;
    if (flakyAttempts < 2) throw new Error('transient');
  });

  queue.enqueue('always-fail', async () => {
    throw new Error('permanent');
  });

  await new Promise((r) => setTimeout(r, 220));
  const stats = queue.getStats();
  assert.ok(maxActive <= 2);
  assert.equal(flakyAttempts, 2);
  assert.equal(stats.completed, 4);
  assert.equal(stats.failed, 1);
  assert.equal(stats.retried, 3); // 1 retry for flaky + 2 retries for always-fail
  assert.deepEqual(errors, ['always-fail:permanent']);
});

test('pub/sub bus reports inactive without Redis and safely returns false on publish', async () => {
  assert.equal(isPubSubActive(), false);
  const off = onBusMessage(CHANNELS.CACHE_INVALIDATE, () => {});
  assert.equal(await publishBus(CHANNELS.CACHE_INVALIDATE, { key: 'merchants' }), false);
  off();
});
