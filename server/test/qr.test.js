import test from 'node:test';
import assert from 'node:assert/strict';
import { makeQrText, readQrText } from '../../client/src/lib/qr.js';

test('QR text round trip and rejection of other codes', () => {
  assert.deepEqual(readQrText(makeQrText('a.1@paysphere', 'A B')), { to: 'a.1@paysphere', amount: '' });
  assert.equal(readQrText('upi://pay?pa=a.1@paysphere&am=240').amount, '240');
  assert.equal(readQrText('upi://pay?pa=a.1@paysphere&am=-5').amount, '');
  for (const bad of ['hello', 'https://x.test/?pa=a@paysphere', 'upi://pay?pa=shop@otherbank']) assert.equal(readQrText(bad), null);
});
