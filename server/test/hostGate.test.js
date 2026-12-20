import test from 'node:test';
import assert from 'node:assert/strict';
import { hostGate } from '../src/middleware/security.js';

const run = (envName, hostname, origin = '') => {
  let out = 'next';
  const res = { status: (c) => ({ json: () => { out = c; } }) };
  hostGate(envName)({ hostname, get: (h) => (h === 'origin' ? origin : '') }, res, () => { out = 'next'; });
  return out;
};

test('host gate: empty setting allows every host (development)', () => {
  delete process.env.STAFF_HOST;
  assert.equal(run('STAFF_HOST', 'localhost'), 'next');
});

test('host gate: staff routes only answer on the staff address', () => {
  process.env.STAFF_HOST = 'bank.example.com';
  assert.equal(run('STAFF_HOST', 'bank.example.com'), 'next');
  assert.equal(run('STAFF_HOST', 'BANK.example.com'), 'next');
  assert.equal(run('STAFF_HOST', 'pay.example.com'), 404);
  delete process.env.STAFF_HOST;
});

test('host gate: works when the site is on another address and calls the API', () => {
  process.env.STAFF_HOST = 'paysphere-bank.pages.dev';
  assert.equal(run('STAFF_HOST', 'api.onrender.com', 'https://paysphere-bank.pages.dev'), 'next');
  assert.equal(run('STAFF_HOST', 'api.onrender.com', 'https://paysphere-pay.pages.dev'), 404);
  assert.equal(run('STAFF_HOST', 'api.onrender.com'), 404);
  delete process.env.STAFF_HOST;
});
