import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUpiQrUri,
  detectSpoofedQrClaims,
  formatAmountRupees,
  parseAmountToPaise,
  parseUpiQrUri,
  signQrPayload,
  verifyQrSignature,
} from '../src/utils/qr.js';

const SECRET = 'unit-test-qr-signing-secret-123456';

test('parseAmountToPaise avoids floating-point rounding drift and rejects bad inputs', () => {
  assert.equal(parseAmountToPaise('19.99'), 1999);
  assert.equal(parseAmountToPaise('1.1'), 110);
  assert.equal(parseAmountToPaise('500'), 50000);
  assert.equal(parseAmountToPaise(''), null);
  assert.equal(parseAmountToPaise(null), null);
  assert.ok(Number.isNaN(parseAmountToPaise('-10')));
  assert.ok(Number.isNaN(parseAmountToPaise('10.123')));
  assert.ok(Number.isNaN(parseAmountToPaise('abc')));
  assert.ok(Number.isNaN(parseAmountToPaise('1e3')));
  assert.equal(formatAmountRupees(1999), '19.99');
  assert.equal(formatAmountRupees(50000), '500.00');
});

test('parseUpiQrUri parses pa, pn, mc, am, tr, sign cleanly', () => {
  const tr = 'QR-11223344AABBCCDD';
  const sign = signQrPayload({ pa: 'chai.0201@paysphere', amountPaise: 25050, tr, mode: 'DYNAMIC' }, SECRET);
  const uri = buildUpiQrUri({
    pa: 'chai.0201@paysphere',
    pn: 'Chai Point',
    mc: '5812',
    amountPaise: 25050,
    tr,
    sign,
  });
  const parsed = parseUpiQrUri(uri);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.pa, 'chai.0201@paysphere');
  assert.equal(parsed.data.pn, 'Chai Point');
  assert.equal(parsed.data.mc, '5812');
  assert.equal(parsed.data.amountPaise, 25050);
  assert.equal(parsed.data.tr, tr);
  assert.equal(parsed.data.sign, sign);
  assert.equal(parsed.data.cu, 'INR');
});

test('parseUpiQrUri rejects unreadable, non-UPI, foreign handles, bad currency, and bad amounts', () => {
  assert.equal(parseUpiQrUri('').ok, false);
  assert.equal(parseUpiQrUri('not a uri').ok, false);
  assert.equal(parseUpiQrUri('https://example.com?pa=a@paysphere').ok, false);
  assert.equal(parseUpiQrUri('upi://collect?pa=a.1234@paysphere').ok, false);
  assert.equal(parseUpiQrUri('upi://pay?pa=alice@otherbank').ok, false);
  assert.equal(parseUpiQrUri('upi://pay?pa=alice.1234@paysphere&cu=USD').ok, false);
  assert.equal(parseUpiQrUri('upi://pay?pa=alice.1234@paysphere&am=0').ok, false);
  assert.equal(parseUpiQrUri('upi://pay?pa=alice.1234@paysphere&am=-50').ok, false);
  assert.equal(parseUpiQrUri('upi://pay?pa=alice.1234@paysphere&am=10.555').ok, false);
  assert.equal(parseUpiQrUri('upi://pay?pa=alice.1234@paysphere&am=999999').ok, false);
});

test('HMAC signature verification detects tampered pa, amount, tr, mode, or sign', () => {
  const tr = 'QR-AABBCCDDEEFF0011';
  const base = { pa: 'kabir.0104@paysphere', amountPaise: 50000, tr, mode: 'DYNAMIC' };
  const sign = signQrPayload(base, SECRET);
  assert.equal(verifyQrSignature(base, sign, SECRET), true);
  assert.equal(verifyQrSignature({ ...base, amountPaise: 50001 }, sign, SECRET), false);
  assert.equal(verifyQrSignature({ ...base, pa: 'other.0104@paysphere' }, sign, SECRET), false);
  assert.equal(verifyQrSignature({ ...base, tr: 'QR-0000000000000000' }, sign, SECRET), false);
  assert.equal(verifyQrSignature({ ...base, mode: 'STATIC' }, sign, SECRET), false);
  assert.equal(verifyQrSignature(base, '0'.repeat(64), SECRET), false);
  assert.equal(verifyQrSignature(base, 'short', SECRET), false);
  assert.equal(verifyQrSignature(base, sign, 'different-secret'), false);
});

test('detectSpoofedQrClaims flags mismatched pn and mc so server records always win', () => {
  const customer = { name: 'Kabir Khan', merchantCode: null };
  assert.deepEqual(
    detectSpoofedQrClaims({ pn: 'Kabir Khan', mc: null }, customer),
    [],
  );
  assert.deepEqual(
    detectSpoofedQrClaims({ pn: 'Fake Merchant Pvt Ltd', mc: '5812' }, customer),
    ['name', 'mcc'],
  );
  assert.deepEqual(
    detectSpoofedQrClaims({ pn: 'chai  point', mc: '5411' }, { name: 'Chai Point', merchantCode: '5812' }),
    ['mcc'],
  );
});
