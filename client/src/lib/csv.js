// Quotes every cell, and stops spreadsheet apps treating names as formulas
const cell = (v) => {
  const text = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replace(/"/g, '""')}"`;
};

export const statementCsv = (rows) => [
  ['Date', 'Details', 'Debit', 'Credit', 'Balance'],
  ...rows.map((r) => [
    new Date(r.at).toLocaleString('en-IN'), r.note,
    r.type === 'debit' ? (r.amountPaise / 100).toFixed(2) : '',
    r.type === 'credit' ? (r.amountPaise / 100).toFixed(2) : '',
    (r.balancePaise / 100).toFixed(2),
  ]),
].map((row) => row.map(cell).join(',')).join('\n');
