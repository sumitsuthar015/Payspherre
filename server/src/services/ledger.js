import { randomBytes } from 'node:crypto';
import { JournalEntry, Payment, PaymentEvent, SYSTEM_ACCOUNTS } from '../models/index.js';
import {
  PAYMENT_STATES,
  assertTransition,
  sanitizeMeta,
  statusFromState,
} from '../utils/paymentStates.js';

export const newJournalId = (now = new Date()) =>
  `JRN${now.getTime().toString(36).toUpperCase()}${randomBytes(5).toString('hex').toUpperCase()}`;

// Pure invariant validator: throws if a posting is malformed or debits !== credits
export function validateBalancedLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error('Journal entry requires at least 2 lines');
  }
  let debits = 0;
  let credits = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line?.amountPaise) || line.amountPaise <= 0) {
      throw new Error('Journal line amountPaise must be a positive safe integer');
    }
    if (line.accountKind === 'customer') {
      if (!line.accountId) throw new Error('Customer journal line requires accountId');
    } else if (line.accountKind === 'system') {
      if (!SYSTEM_ACCOUNTS.includes(line.systemCode)) {
        throw new Error(`Unknown system account code: ${line.systemCode}`);
      }
    } else {
      throw new Error(`Invalid accountKind: ${line.accountKind}`);
    }
    if (line.side === 'debit') debits += line.amountPaise;
    else if (line.side === 'credit') credits += line.amountPaise;
    else throw new Error(`Invalid journal side: ${line.side}`);
  }
  if (debits !== credits) {
    throw new Error(`Unbalanced journal entry: debits=${debits}, credits=${credits}`);
  }
  return { debits, credits };
}

export async function postJournal({ txnId, bankCode, purpose, note = '', lines, session }) {
  validateBalancedLines(lines);
  const journalId = newJournalId();
  const [entry] = await JournalEntry.create(
    [{
      journalId,
      txnId,
      ...(bankCode && { bankCode }),
      purpose,
      note: String(note).slice(0, 200),
      lines,
    }],
    session ? { session } : undefined,
  );
  return entry;
}

export async function hasJournalLeg(txnId, purpose, session, bankCode) {
  const filter = { txnId, purpose };
  if (bankCode) filter.bankCode = bankCode;
  const query = JournalEntry.exists(filter);
  if (session) query.session(session);
  return Boolean(await query);
}

export async function recordPaymentEvent({
  payment,
  txnId,
  fromState = null,
  toState,
  actorType = 'system',
  actorId,
  reason,
  meta,
  session,
}) {
  const doc = {
    payment,
    txnId,
    fromState,
    toState,
    actorType,
    ...(actorId != null && { actorId: String(actorId) }),
    ...(reason && { reason: String(reason).slice(0, 200) }),
    ...(meta !== undefined && { meta: sanitizeMeta(meta) }),
  };
  const [event] = await PaymentEvent.create([doc], session ? { session } : undefined);
  return event;
}

// Validates the transition and atomically advances the payment state + appends timeline event
export async function transitionPayment({
  paymentId,
  txnId,
  fromState,
  toState,
  set = {},
  actorType = 'system',
  actorId,
  reason,
  meta,
  session,
}) {
  assertTransition(fromState, toState);
  const updated = await Payment.findOneAndUpdate(
    { _id: paymentId, state: fromState },
    {
      $set: {
        ...set,
        state: toState,
        status: statusFromState(toState),
        ...(reason !== undefined && { reason }),
      },
    },
    { returnDocument: 'after', ...(session && { session }) },
  );
  if (!updated) {
    const err = new Error(`Payment ${txnId} could not transition ${fromState} -> ${toState}`);
    err.status = 409;
    throw err;
  }
  await recordPaymentEvent({
    payment: updated._id,
    txnId: updated.txnId || txnId,
    fromState,
    toState,
    actorType,
    actorId,
    reason,
    meta,
    session,
  });
  return updated;
}

// Pure verifier for reconciliation / daily reports: checks double-entry balance per journal and overall
export function computeLedgerBalanceReport(entries = []) {
  let totalDebitPaise = 0;
  let totalCreditPaise = 0;
  const mismatches = [];
  for (const entry of entries) {
    let debits = 0;
    let credits = 0;
    for (const line of entry.lines || []) {
      if (line.side === 'debit') debits += line.amountPaise;
      else if (line.side === 'credit') credits += line.amountPaise;
    }
    totalDebitPaise += debits;
    totalCreditPaise += credits;
    if (debits !== credits) {
      mismatches.push({
        journalId: entry.journalId,
        txnId: entry.txnId,
        purpose: entry.purpose,
        debits,
        credits,
        diff: debits - credits,
      });
    }
  }
  return {
    journalCount: entries.length,
    totalDebitPaise,
    totalCreditPaise,
    balanced: totalDebitPaise === totalCreditPaise && mismatches.length === 0,
    mismatches,
  };
}

// Per-bank ledger balance report: verifies debits === credits independently for each bank node
export function computePerBankBalanceReport(entries = []) {
  const grouped = new Map();
  for (const entry of entries) {
    const key = entry.bankCode || 'LEGACY';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(entry);
  }
  const banks = {};
  let allBalanced = true;
  let totalMismatches = 0;
  for (const [bankCode, bankEntries] of grouped.entries()) {
    const report = computeLedgerBalanceReport(bankEntries);
    banks[bankCode] = report;
    if (!report.balanced) allBalanced = false;
    totalMismatches += report.mismatches.length;
  }
  return { banks, allBalanced, totalMismatches };
}

export { PAYMENT_STATES };
