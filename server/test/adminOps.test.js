import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';
process.env.NODE_ENV ||= 'test';

const [{ createApp }, { sign }, modelModule, sim, clk] = await Promise.all([
  import('../src/app.js'),
  import('../src/middleware/auth.js'),
  import('../src/models/index.js'),
  import('../src/services/simulator.js'),
  import('../src/utils/clock.js'),
]);

function serve(t) {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return new Promise((resolve) => server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api`)));
}

async function req(base, path, { token, body, method } = {}) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

test('adminOps routes enforce auth and manager-only RBAC', async (t) => {
  t.mock.method(modelModule.Staff, 'findById', (id) => {
    const p = Promise.resolve({ id, tokenVersion: 0 });
    p.select = () => p;
    return p;
  });
  const base = await serve(t);
  const employee = sign('emp-1', 'employee');
  const customer = sign('cust-1', 'upi');

  // Anonymous & customer tokens rejected
  assert.equal((await req(base, '/admin/transactions')).status, 401);
  assert.equal((await req(base, '/admin/simulator', { token: customer })).status, 403);
  assert.equal((await req(base, '/admin/reports/reconciliation', { token: customer })).status, 403);
  assert.equal((await req(base, '/admin/reports/settlement')).status, 401);
  assert.equal((await req(base, '/admin/reports/settlement', { token: customer })).status, 403);

  // Employee cannot mutate simulator, clock, reconcile, resolve disputes, or approve adjustments
  assert.equal((await req(base, '/admin/simulator', { token: employee, body: { bankOffline: true } })).status, 403);
  assert.equal((await req(base, '/admin/clock', { token: employee, body: { action: 'advance', days: 1 } })).status, 403);
  assert.equal((await req(base, '/admin/simulator/duplicate', { token: employee, body: {} })).status, 403);
  assert.equal((await req(base, '/admin/reconcile/run', { token: employee, body: {} })).status, 403);
  assert.equal((await req(base, '/admin/disputes/DSP-TEST/resolve', { token: employee, body: { status: 'RESOLVED' } })).status, 403);
  assert.equal((await req(base, '/admin/adjustments/507f1f77bcf86cd799439011/approve', { token: employee, body: {} })).status, 403);

  // Employee CAN read simulator status
  const simRead = await req(base, '/admin/simulator', { token: employee });
  assert.equal(simRead.status, 200);
  assert.equal(simRead.data.enabled, true);
});

test('manager simulator and test clock validate inputs and respect ENABLE_SIMULATOR=false', async (t) => {
  t.mock.method(modelModule.Staff, 'findById', (id) => {
    const p = Promise.resolve({ id, tokenVersion: 0 });
    p.select = () => p;
    return p;
  });
  t.mock.method(modelModule.AuditLog.prototype, 'save', async function saveStub() { return this; });
  t.after(() => { sim.resetSimulator(); clk.resetClock(); });

  const base = await serve(t);
  const manager = sign('mgr-1', 'manager');

  const toggled = await req(base, '/admin/simulator', { token: manager, body: { delayCredit: true, bankOffline: true } });
  assert.equal(toggled.status, 200);
  assert.equal(toggled.data.state.delayCredit, true);
  assert.equal(toggled.data.state.bankOffline, true);

  const resetRes = await req(base, '/admin/simulator', { token: manager, body: { reset: true } });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.data.state.delayCredit, false);

  const adv = await req(base, '/admin/clock', { token: manager, body: { action: 'advance', days: 5 } });
  assert.equal(adv.status, 200);
  assert.equal(adv.data.clock.simulated, true);

  const badClock = await req(base, '/admin/clock', { token: manager, body: { action: 'advance', days: 0 } });
  assert.equal(badClock.status, 400);

  const clkReset = await req(base, '/admin/clock', { token: manager, body: { action: 'reset' } });
  assert.equal(clkReset.status, 200);
  assert.equal(clkReset.data.clock.simulated, false);

  const prev = process.env.ENABLE_SIMULATOR;
  try {
    process.env.ENABLE_SIMULATOR = 'false';
    assert.equal((await req(base, '/admin/simulator', { token: manager, body: { bankOffline: true } })).status, 403);
    assert.equal((await req(base, '/admin/clock', { token: manager, body: { action: 'advance', days: 1 } })).status, 403);
    assert.equal((await req(base, '/admin/simulator/duplicate', { token: manager, body: {} })).status, 403);
  } finally {
    if (prev === undefined) delete process.env.ENABLE_SIMULATOR;
    else process.env.ENABLE_SIMULATOR = prev;
  }
});

test('maker-checker blocks a manager from approving their own manual adjustment', async (t) => {
  t.mock.method(modelModule.Staff, 'findById', (id) => {
    const p = Promise.resolve({ id, tokenVersion: 0 });
    p.select = () => p;
    return p;
  });
  t.mock.method(modelModule.AdjustmentRequest, 'findById', async () => ({
    id: '507f1f77bcf86cd799439011',
    adjustmentId: 'ADJ-SELF',
    status: 'pending',
    requestedBy: 'mgr-same',
  }));

  const base = await serve(t);
  const selfApprove = await req(base, '/admin/adjustments/507f1f77bcf86cd799439011/approve', {
    token: sign('mgr-same', 'manager'),
    body: {},
  });
  assert.equal(selfApprove.status, 403);
  assert.match(selfApprove.data.error, /second approver/i);
});
