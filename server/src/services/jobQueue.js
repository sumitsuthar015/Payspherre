// Bounded-concurrency in-process job queue with exponential backoff retries and deduplication.
// Runs async background tasks (e.g. reconciliation runs) cleanly on Render without an external broker.
export function createJobQueue({
  concurrency = 2,
  maxRetries = 2,
  baseDelayMs = 200,
  onError = (job, err) => console.error(`Job failed (${job.name}):`, err.message),
} = {}) {
  const pending = [];
  const activeKeys = new Set();
  let activeCount = 0;
  let completed = 0;
  let failed = 0;
  let retried = 0;

  function pump() {
    while (activeCount < concurrency && pending.length > 0) {
      const job = pending.shift();
      activeCount += 1;
      Promise.resolve()
        .then(() => job.handler())
        .then(() => {
          completed += 1;
          if (job.dedupeKey) activeKeys.delete(job.dedupeKey);
        })
        .catch((err) => {
          if (job.attempt < maxRetries) {
            job.attempt += 1;
            retried += 1;
            const delay = baseDelayMs * (2 ** (job.attempt - 1));
            const timer = setTimeout(() => {
              pending.push(job);
              pump();
            }, delay);
            timer.unref?.();
          } else {
            failed += 1;
            if (job.dedupeKey) activeKeys.delete(job.dedupeKey);
            onError(job, err);
          }
        })
        .finally(() => {
          activeCount -= 1;
          pump();
        });
    }
  }

  function enqueue(name, handler, { dedupeKey } = {}) {
    if (dedupeKey && activeKeys.has(dedupeKey)) {
      return { accepted: false, deduped: true };
    }
    if (dedupeKey) activeKeys.add(dedupeKey);
    pending.push({ name, handler, dedupeKey, attempt: 0 });
    pump();
    return { accepted: true, deduped: false };
  }

  function getStats() {
    return {
      queued: pending.length,
      active: activeCount,
      completed,
      failed,
      retried,
    };
  }

  return { enqueue, getStats };
}

export const backgroundQueue = createJobQueue({ concurrency: 2, maxRetries: 2, baseDelayMs: 500 });
