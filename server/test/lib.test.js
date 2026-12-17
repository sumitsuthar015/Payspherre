import test from 'node:test';
import assert from 'node:assert/strict';
import { newCard, newAccountNumber, luhnCheckDigit, isValidPaise, makeUpiId, cardMatches, isPin } from '../src/utils/lib.js';

test('luhn check digit matches known value', () => {
  assert.equal(luhnCheckDigit('7992739871'), '3');
});
test('card is 16 digits, fake prefix, valid checksum, 5 year expiry', () => {
  const c = newCard(new Date(2026, 11, 4));
  assert.match(c.number, /^9999\d{12}$/);
  assert.equal(c.number.at(-1), luhnCheckDigit(c.number.slice(0, -1)));
  assert.equal(c.expiry, '12/31');
  assert.match(c.cvv, /^\d{3}$/);
});
test('account number is 12 digits', () => assert.match(newAccountNumber(), /^50\d{10}$/));
test('only positive whole paise within cap', () => {
  assert.ok(isValidPaise(100));
  for (const bad of [0, -1, 1.5, '100', NaN, 100_000_001]) assert.equal(isValidPaise(bad), false);
});

test('UPI id, card match and PIN rules', () => {
  assert.equal(makeUpiId('Rohan Kulkarni', '3210'), 'rohankulkarn.3210@paysphere');
  assert.equal(makeUpiId('123', '1'), 'user.1@paysphere');
  const card = { number: '9999000000123456', expiry: '12/31' };
  assert.ok(cardMatches(card, '123456', '12/31'));
  assert.ok(!cardMatches(card, '123457', '12/31'));
  assert.ok(!cardMatches(card, '123456', '11/31'));
  assert.ok(isPin('012345'));
  for (const bad of ['1234', 'abcdef', 123456]) assert.ok(!isPin(bad));
});
