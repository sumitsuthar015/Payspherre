import test from 'node:test';
import assert from 'node:assert/strict';
import { statementCsv } from '../../client/src/lib/csv.js';

test('statement CSV escapes quotes and formulas including tab and CR prefixes', () => {
  const csv = statementCsv([
    { at: 0, note: '=HYPERLINK("x")', type: 'debit', amountPaise: 150, balancePaise: 850 },
    { at: 0, note: '\t+cmd', type: 'credit', amountPaise: 200, balancePaise: 1050 },
    { at: 0, note: '\r@sum(1)', type: 'credit', amountPaise: 100, balancePaise: 1150 },
  ]);
  assert.match(csv, /"'=HYPERLINK\(""x""\)","1\.50","","8\.50"/);
  assert.match(csv, /"'\t\+cmd","","2\.00","10\.50"/);
  assert.match(csv, /"'\r@sum\(1\)","","1\.00","11\.50"$/);
});
