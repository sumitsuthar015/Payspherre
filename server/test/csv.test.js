import test from 'node:test';
import assert from 'node:assert/strict';
import { statementCsv } from '../../client/src/lib/csv.js';

test('statement CSV escapes quotes and formulas', () => {
  const csv = statementCsv([{ at: 0, note: '=HYPERLINK("x")', type: 'debit', amountPaise: 150, balancePaise: 850 }]);
  assert.match(csv, /"'=HYPERLINK\(""x""\)","1\.50","","8\.50"$/);
});
