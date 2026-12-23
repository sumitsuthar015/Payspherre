import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

process.env.SESSION_SECRET ||= 'test-session-secret-that-is-not-for-production';

const [
  {
    SERVICE_IDS,
    secretForPair,
    createSignedEnvelope,
    verifyEnvelope,
    redactEnvelopeMeta,
    newMsgId,
    newSwitchRefId,
  },
  { computePerBankBalanceReport },
  { listBankCodes, getBankNode },
  { computeInterBankSettlementMatrix },
] = await Promise.all([
  import('../src/services/switch/envelope.js'),
  import('../src/services/ledger.js'),
  import('../src/services/banks/bankRegistry.js'),
  import('../src/services/switch/recovery.js'),
]);

const here = dirname(fileURLToPath(import.meta.url));

test('secretForPair is symmetric and honors explicit env overrides', () => {
  const a = secretForPair(SERVICE_IDS.PAYER_PSP, SERVICE_IDS.NPCI_SWITCH);
  const b = secretForPair(SERVICE_IDS.NPCI_SWITCH, SERVICE_IDS.PAYER_PSP);
  assert.equal(a, b);
  assert.match(a, /^[a-f0-9]{64}$/);

  const prev = process.env.KONK_NPCI_SWITCH_SECRET;
  process.env.KONK_NPCI_SWITCH_SECRET = 'override-pair-secret-for-test';
  try {
    assert.equal(secretForPair('KONK', SERVICE_IDS.NPCI_SWITCH), 'override-pair-secret-for-test');
    assert.equal(secretForPair(SERVICE_IDS.NPCI_SWITCH, 'KONK'), 'override-pair-secret-for-test');
  } finally {
    if (prev === undefined) delete process.env.KONK_NPCI_SWITCH_SECRET;
    else process.env.KONK_NPCI_SWITCH_SECRET = prev;
  }
});

test('signed inter-service envelopes verify round-trip and reject tampering, spoofing, expiry, and bad signatures', () => {
  const nowSec = 1_760_000_000;
  const env = createSignedEnvelope({
    msgType: 'ReqDebit',
    source: SERVICE_IDS.NPCI_SWITCH,
    target: 'SAHY',
    txnId: 'PS-SWITCH-TEST-1',
    rrn: '123456789012',
    idempotencyKey: 'idem-switch-1',
    payload: { accountId: 'acct1', amountPaise: 2500, pin: '123456' },
    timestamp: nowSec,
  });

  assert.match(newMsgId('REQ'), /^REQ-/);
  assert.match(newSwitchRefId(), /^SW-/);
  assert.deepEqual(
    verifyEnvelope(env, { expectedSource: SERVICE_IDS.NPCI_SWITCH, expectedTarget: 'SAHY', nowSec }),
    { ok: true },
  );

  // Tampered amount must fail HMAC verification
  const tampered = { ...env, payload: { ...env.payload, amountPaise: 100 } };
  assert.equal(
    verifyEnvelope(tampered, { expectedSource: SERVICE_IDS.NPCI_SWITCH, expectedTarget: 'SAHY', nowSec }).ok,
    false,
  );

  // Wrong source or target rejected
  assert.equal(
    verifyEnvelope(env, { expectedSource: SERVICE_IDS.PAYER_PSP, expectedTarget: 'SAHY', nowSec }).ok,
    false,
  );
  assert.equal(
    verifyEnvelope(env, { expectedSource: SERVICE_IDS.NPCI_SWITCH, expectedTarget: 'KONK', nowSec }).ok,
    false,
  );

  // Expired timestamp (> ±5 min) rejected
  assert.equal(
    verifyEnvelope(env, { expectedSource: SERVICE_IDS.NPCI_SWITCH, expectedTarget: 'SAHY', nowSec: nowSec + 301 }).ok,
    false,
  );

  // Malformed signature rejected
  assert.equal(
    verifyEnvelope({ ...env, signature: 'not-a-hex-sig' }, { expectedSource: SERVICE_IDS.NPCI_SWITCH, expectedTarget: 'SAHY', nowSec }).ok,
    false,
  );
});

test('redactEnvelopeMeta strips PINs, passwords, CVVs, card numbers, secrets, and tokens recursively', () => {
  const cleaned = redactEnvelopeMeta({
    accountId: 'acct1',
    amountPaise: 5000,
    pin: '123456',
    nested: {
      password: 'secret',
      cvv: '999',
      cardNumber: '4111111111111111',
      secretKey: 'abc',
      token: 'jwt',
      note: 'Coffee',
    },
  });
  const text = JSON.stringify(cleaned);
  assert.equal(text.includes('123456'), false);
  assert.equal(text.includes('secret'), false);
  assert.equal(text.includes('999'), false);
  assert.equal(text.includes('4111111111111111'), false);
  assert.equal(text.includes('jwt'), false);
  assert.equal(cleaned.amountPaise, 5000);
  assert.equal(cleaned.nested.note, 'Coffee');
});

test('computePerBankBalanceReport verifies each bank ledger independently and isolates imbalances', () => {
  const entries = [
    {
      journalId: 'J1', txnId: 'T1', bankCode: 'SAHY', purpose: 'PAYMENT_DEBIT',
      lines: [
        { accountKind: 'customer', accountId: 'a1', side: 'debit', amountPaise: 500 },
        { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'credit', amountPaise: 500 },
      ],
    },
    {
      journalId: 'J2', txnId: 'T1', bankCode: 'KONK', purpose: 'PAYMENT_CREDIT',
      lines: [
        { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise: 500 },
        { accountKind: 'customer', accountId: 'a2', side: 'credit', amountPaise: 500 },
      ],
    },
    {
      journalId: 'J3', txnId: 'T2', bankCode: 'NILA', purpose: 'PAYMENT_CREDIT',
      lines: [
        { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise: 200 },
        { accountKind: 'customer', accountId: 'a3', side: 'credit', amountPaise: 200 },
      ],
    },
  ];
  const ok = computePerBankBalanceReport(entries);
  assert.equal(ok.allBalanced, true);
  assert.equal(ok.totalMismatches, 0);
  assert.equal(ok.banks.SAHY.balanced, true);
  assert.equal(ok.banks.KONK.balanced, true);
  assert.equal(ok.banks.NILA.balanced, true);

  const badEntries = [
    ...entries,
    {
      journalId: 'J4', txnId: 'T3', bankCode: 'KONK', purpose: 'PAYMENT_CREDIT',
      lines: [
        { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise: 300 },
        { accountKind: 'customer', accountId: 'a2', side: 'credit', amountPaise: 250 },
      ],
    },
  ];
  const bad = computePerBankBalanceReport(badEntries);
  assert.equal(bad.allBalanced, false);
  assert.equal(bad.totalMismatches, 1);
  assert.equal(bad.banks.SAHY.balanced, true);
  assert.equal(bad.banks.KONK.balanced, false);
  assert.equal(bad.banks.KONK.mismatches[0].diff, 50);
});

test('computeInterBankSettlementMatrix nets cross-bank SUCCESS flows and ignores same-bank or pending rows', () => {
  const txns = [
    { remitterBankCode: 'SAHY', beneficiaryBankCode: 'KONK', amountPaise: 1000, state: 'SUCCESS' },
    { remitterBankCode: 'KONK', beneficiaryBankCode: 'SAHY', amountPaise: 350, state: 'SUCCESS' },
    { remitterBankCode: 'SAHY', beneficiaryBankCode: 'NILA', amountPaise: 200, state: 'SUCCESS' },
    { remitterBankCode: 'SAHY', beneficiaryBankCode: 'SAHY', amountPaise: 5000, state: 'SUCCESS' }, // same-bank ignored
    { remitterBankCode: 'KONK', beneficiaryBankCode: 'NILA', amountPaise: 900, state: 'CREDIT_PENDING' }, // non-final ignored
    { remitterBankCode: 'NILA', beneficiaryBankCode: 'KONK', amountPaise: 400, state: 'REVERSED' }, // reversed ignored
  ];
  const matrix = computeInterBankSettlementMatrix(txns);
  assert.equal(matrix.crossBankCount, 3);
  assert.equal(matrix.crossBankVolumePaise, 1550);

  const sahyKonk = matrix.pairs.find((p) => p.bankA === 'KONK' && p.bankB === 'SAHY');
  assert.equal(sahyKonk.aToBPaise, 350);
  assert.equal(sahyKonk.bToAPaise, 1000);
  assert.equal(sahyKonk.payerBank, 'SAHY');
  assert.equal(sahyKonk.receiverBank, 'KONK');
  assert.equal(sahyKonk.netPaise, 650);

  assert.deepEqual(matrix.netPositions, { SAHY: -850, KONK: 650, NILA: 200 });
  assert.equal(Object.values(matrix.netPositions).reduce((s, v) => s + v, 0), 0);
});

test('bankRegistry exposes SAHY, KONK, NILA nodes and rejects unknown banks', () => {
  assert.deepEqual(listBankCodes(), ['SAHY', 'KONK', 'NILA']);
  assert.equal(getBankNode('sahy').bankCode, 'SAHY');
  assert.equal(getBankNode('KONK').bankCode, 'KONK');
  assert.equal(getBankNode('NILA').bankCode, 'NILA');
  for (const fn of [
    'handleReqDebit',
    'handleReqCredit',
    'handleReqChkTxn',
    'handleReqReversal',
    'handleReqCompensate',
    'handleReqReturnDebit',
    'handleReqReturnCredit',
  ]) {
    assert.equal(typeof getBankNode('SAHY')[fn], 'function');
  }
  assert.throws(() => getBankNode('XXXX'), (err) => err.status === 400);
});

test('architectural boundary: NPCI switch and Payer PSP never import bank ledgers, Account, or bcrypt', () => {
  const switchSrc = readFileSync(join(here, '../src/services/switch/npciSwitch.js'), 'utf8');
  const pspSrc = readFileSync(join(here, '../src/services/psp/payerPsp.js'), 'utf8');

  const stripCommentsAndStrings = (src) =>
    src
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''");
  const forbiddenImports = [/\bAccount\b/, /\bLedger\b/, /\bJournalEntry\b/, /\bbcrypt\b/, /\bbcryptjs\b/];
  const forbiddenFields = [/\bbalancePaise\b/, /\bpinHash\b/];

  for (const [label, src] of [['npciSwitch.js', switchSrc], ['payerPsp.js', pspSrc]]) {
    // Check raw import statements (including module paths inside quotes)
    const importsOnly = (src.match(/^\s*import[\s\S]*?from\s+['"][^'"]+['"]/gm) || []).join('\n');
    for (const pattern of forbiddenImports) {
      assert.equal(pattern.test(importsOnly), false, `${label} must not import ${pattern}`);
    }
    const code = stripCommentsAndStrings(src);
    for (const pattern of forbiddenImports) {
      assert.equal(pattern.test(code), false, `${label} must not reference ${pattern}`);
    }
    for (const pattern of forbiddenFields) {
      assert.equal(pattern.test(code), false, `${label} must not touch ${pattern}`);
    }
  }
});
