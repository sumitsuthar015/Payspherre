import test from 'node:test';
import assert from 'node:assert/strict';
import { istMidnight, nextMandateDate, mandatePeriod } from '../src/utils/schedule.js';

test('istMidnight returns the start of the current India day in UTC', () => {
  // 2026-12-22 23:59:59 IST is 2026-12-22 18:29:59 UTC -> midnight IST is 2026-12-21 18:30:00 UTC
  assert.equal(istMidnight(new Date('2026-12-22T18:29:59.000Z')).toISOString(), '2026-12-21T18:30:00.000Z');
  // 2026-12-23 00:00:00 IST is 2026-12-22 18:30:00 UTC
  assert.equal(istMidnight(new Date('2026-12-22T18:30:00.000Z')).toISOString(), '2026-12-22T18:30:00.000Z');
  // Midday UTC (17:30 IST) stays on the same IST date
  assert.equal(istMidnight(new Date('2026-12-22T12:00:00.000Z')).toISOString(), '2026-12-21T18:30:00.000Z');
});

test('mandate helpers use IST calendar month boundaries', () => {
  const now = new Date('2026-01-10T10:00:00.000Z');
  assert.equal(nextMandateDate(now, 15).toISOString(), '2026-01-14T18:30:00.000Z');
  assert.equal(nextMandateDate(now, 5).toISOString(), '2026-02-04T18:30:00.000Z');
  assert.equal(mandatePeriod(new Date('2026-01-31T18:30:00.000Z')), '2026-02');
});
