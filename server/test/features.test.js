import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCustomUpiId, computeBillReminders, UPI_HANDLES, demoBill } from '../src/utils/lib.js';
import { generateReferralCode, computePaymentStreak } from '../src/services/referrals.js';
import { UpiProfile } from '../src/models/index.js';

test('normalizeCustomUpiId validates aliases, handles, and reserved names', () => {
  for (const h of UPI_HANDLES) {
    assert.deepEqual(normalizeCustomUpiId('Sumit.Pay', `@${h}`), {
      ok: true,
      upiId: `sumit.pay@${h}`,
    });
  }
  assert.deepEqual(normalizeCustomUpiId('  rahul_99  ', 'sahy'), {
    ok: true,
    upiId: 'rahul_99@sahy',
  });
  assert.equal(normalizeCustomUpiId('ab', 'paysphere').ok, false);
  assert.equal(normalizeCustomUpiId('a'.repeat(25), 'paysphere').ok, false);
  assert.equal(normalizeCustomUpiId('-bad', 'paysphere').ok, false);
  assert.equal(normalizeCustomUpiId('bad space', 'paysphere').ok, false);
  assert.equal(normalizeCustomUpiId('admin', 'paysphere').ok, false);
  assert.equal(normalizeCustomUpiId('support', 'sahy').ok, false);
  assert.equal(normalizeCustomUpiId('sumit.pay', 'unknown').ok, false);
});

test('computeBillReminders deduplicates, skips paid bills, sorts by due date, and computes amounts', () => {
  const fixedNow = new Date('2026-06-15T06:00:00Z'); // 11:30 AM IST on 15 Jun 2026
  const pastBills = [
    { payeeName: 'Sahyadri Demo Power', note: '1234567890', amountPaise: 100, createdAt: new Date('2026-05-10T06:00:00Z') },
    { payeeName: 'Sahyadri Demo Power', note: '1234567890', amountPaise: 200, createdAt: new Date('2026-04-10T06:00:00Z') },
    { payeeName: 'FiberNest Demo', note: 'BB123456', amountPaise: 79900, createdAt: new Date('2026-05-12T06:00:00Z') },
    { payeeName: 'Airwave Demo', note: '9876543210', amountPaise: 29900, createdAt: new Date('2026-05-12T06:00:00Z') },
    { payeeName: 'Unknown Utility', note: '999999', amountPaise: 50000, createdAt: new Date('2026-05-01T06:00:00Z') },
  ];
  const paidThisMonthKeys = new Set(['Airwave Demo|9876543210']);
  const reminders = computeBillReminders(pastBills, paidThisMonthKeys, fixedNow);

  assert.equal(reminders.length, 2);
  assert.ok(reminders[0].daysLeft <= reminders[1].daysLeft);

  const elec = reminders.find((r) => r.provider === 'Sahyadri Demo Power');
  assert.ok(elec);
  assert.equal(elec.type, 'electricity');
  assert.equal(elec.amountPaise, demoBill('Sahyadri Demo Power', '1234567890', fixedNow).amountPaise);

  const bb = reminders.find((r) => r.provider === 'FiberNest Demo');
  assert.ok(bb);
  assert.equal(bb.type, 'broadband');
  assert.equal(bb.amountPaise, 79900);

  for (const r of reminders) {
    assert.ok(['overdue', 'due_today', 'due_soon', 'upcoming'].includes(r.status));
  }
});

test('computeBillReminders caps output at 5 reminders', () => {
  const fixedNow = new Date('2026-06-15T06:00:00Z');
  const pastBills = Array.from({ length: 8 }, (_, i) => ({
    payeeName: 'Sahyadri Demo Power',
    note: String(10000000 + i),
    amountPaise: 50000,
    createdAt: new Date('2026-05-10T06:00:00Z'),
  }));
  assert.equal(computeBillReminders(pastBills, new Set(), fixedNow).length, 5);
});

test('generateReferralCode produces PS + 6 unambiguous uppercase chars', () => {
  const seen = new Set();
  for (let i = 0; i < 50; i += 1) {
    const code = generateReferralCode();
    assert.match(code, /^PS[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    seen.add(code);
  }
  assert.ok(seen.size >= 49);
});

test('computePaymentStreak tracks IST days, broken streaks, and badges', () => {
  const empty = computePaymentStreak([], new Date('2026-06-15T06:00:00Z'));
  assert.equal(empty.currentDays, 0);
  assert.equal(empty.longestDays, 0);
  assert.ok(empty.badges.every((b) => !b.earned));

  // 2026-06-14T20:00:00Z is 2026-06-15 01:30 AM IST!
  const now = new Date('2026-06-15T10:00:00Z'); // 15 Jun 2026 IST
  const active = computePaymentStreak([
    '2026-06-14T20:00:00Z', // 15 Jun IST
    '2026-06-14T21:00:00Z', // duplicate 15 Jun IST
    '2026-06-14T05:00:00Z', // 14 Jun IST
    '2026-06-13T05:00:00Z', // 13 Jun IST
  ], now);
  assert.equal(active.currentDays, 3);
  assert.equal(active.longestDays, 3);
  assert.equal(active.badges.find((b) => b.id === 'first_step').earned, true);
  assert.equal(active.badges.find((b) => b.id === 'streak_3').earned, true);
  assert.equal(active.badges.find((b) => b.id === 'streak_7').earned, false);

  // Streak ending yesterday stays active
  const yesterday = computePaymentStreak([
    '2026-06-14T05:00:00Z',
    '2026-06-13T05:00:00Z',
  ], now);
  assert.equal(yesterday.currentDays, 2);
  assert.equal(yesterday.longestDays, 2);

  // Old 7-day streak followed by a gap resets currentDays but keeps longestDays + badge
  const oldDates = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 5, 1 + i, 6, 0)));
  const broken = computePaymentStreak(oldDates, now);
  assert.equal(broken.currentDays, 0);
  assert.equal(broken.longestDays, 7);
  assert.equal(broken.badges.find((b) => b.id === 'streak_7').earned, true);
  assert.equal(broken.badges.find((b) => b.id === 'streak_30').earned, false);
});

test('UpiProfile aliases unique index excludes empty arrays via partialFilterExpression', () => {
  const aliasesIdx = UpiProfile.schema.indexes().find(([fields]) => fields.aliases === 1);
  assert.ok(aliasesIdx, 'Expected aliases index to exist');
  const [, opts] = aliasesIdx;
  assert.equal(opts.unique, true);
  assert.equal(opts.sparse, undefined);
  assert.deepEqual(opts.partialFilterExpression, { aliases: { $type: 'string' } });
});
