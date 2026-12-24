// Default MongoDB-backed bank rail adapter implementing the standard BankRailAdapter contract.
import { Customer, Account, Ledger, JournalEntry } from '../../models/index.js';
import { HttpError } from '../../middleware/auth.js';
import { BANKS, cardMatches } from '../../utils/lib.js';
import { newTxnId } from '../../utils/paymentStates.js';
import { generateBankRef, generateUtr, RESPONSE_CODES } from '../../utils/bankProtocol.js';
import { postJournal } from '../ledger.js';

const summary = (a) => ({
  id: a.id,
  bankCode: a.bankCode,
  bankName: BANKS.find((b) => b.code === a.bankCode)?.name,
  accountType: a.accountType || 'SAVINGS',
  status: a.status,
  last4: a.accountNumber.slice(-4),
});

export const providerName = 'demo';

export const findCustomerByMobile = (mobile) => Customer.findOne({ mobile }).select('name mobile');
export const findCustomerByEmail = (email) => Customer.findOne({ email: email.toLowerCase() }).select('name email');
export const getCustomer = (id) =>
  Customer.findById(id).select('name mobile email isMerchant merchantCategory merchantDescription merchantCode merchantVerified');
export const listAccounts = async (customerId) => (await Account.find({ customer: customerId })).map(summary);

export async function getAccountSummaryById(accountId, session) {
  const query = Account.findById(accountId).select('bankCode accountNumber accountType status customer');
  if (session) query.session(session);
  const a = await query;
  return a && summary(a);
}

export async function verifyCard(customerId, accountId, last6, expiry) {
  const a = await Account.findOne({ _id: accountId, customer: customerId, status: 'active' });
  return Boolean(a && cardMatches(a.card, last6, expiry));
}

export async function getBalance(customerId, accountId) {
  const a = await Account.findOne({ _id: accountId, customer: customerId });
  return a?.balancePaise;
}

export async function freezeAccount(customerId, accountId) {
  const account = await Account.findOneAndUpdate(
    { _id: accountId, customer: customerId, status: 'active' },
    { $set: { status: 'frozen' } },
    { returnDocument: 'after' },
  );
  if (!account) throw new HttpError(409, 'Account is not active or already frozen');
  return summary(account);
}

export async function debit({
  fromId,
  customerId,
  amountPaise,
  note,
  txnId = newTxnId(),
  journalPurpose = 'BILL_PAYMENT',
  counterSystemCode = 'BILLER_POOL',
}, session) {
  const filter = { _id: fromId, status: 'active', balancePaise: { $gte: amountPaise } };
  if (customerId) filter.customer = customerId;
  const from = await Account.findOneAndUpdate(
    filter,
    { $inc: { balancePaise: -amountPaise } },
    { session, returnDocument: 'after' },
  );
  if (!from) throw new HttpError(409, 'Insufficient balance or account unavailable');
  const journal = await postJournal({
    txnId,
    purpose: journalPurpose,
    note,
    lines: [
      { accountKind: 'customer', accountId: from._id, side: 'debit', amountPaise },
      { accountKind: 'system', systemCode: counterSystemCode, side: 'credit', amountPaise },
    ],
    session,
  });
  await Ledger.create([{
    account: from.id,
    type: 'debit',
    amountPaise,
    balanceAfterPaise: from.balancePaise,
    note,
    txnId,
    journalId: journal.journalId,
  }], { session });
  return {
    account: from,
    journal,
    bankRefId: generateBankRef('DBT'),
    utr: generateUtr(from.bankCode),
    responseCode: RESPONSE_CODES.SUCCESS,
  };
}

export async function credit({
  toId,
  amountPaise,
  note,
  txnId = newTxnId(),
  journalPurpose = 'DEPOSIT',
  counterSystemCode = 'DEPOSIT_POOL',
}, session) {
  const to = await Account.findOneAndUpdate(
    { _id: toId, status: 'active' },
    { $inc: { balancePaise: amountPaise } },
    { session, returnDocument: 'after' },
  );
  if (!to) throw new HttpError(409, 'Account is not active');
  const journal = await postJournal({
    txnId,
    purpose: journalPurpose,
    note,
    lines: [
      { accountKind: 'system', systemCode: counterSystemCode, side: 'debit', amountPaise },
      { accountKind: 'customer', accountId: to._id, side: 'credit', amountPaise },
    ],
    session,
  });
  await Ledger.create([{
    account: to.id,
    type: 'credit',
    amountPaise,
    balanceAfterPaise: to.balancePaise,
    note,
    txnId,
    journalId: journal.journalId,
  }], { session });
  return {
    account: to,
    journal,
    bankRefId: generateBankRef('CRD'),
    utr: generateUtr(to.bankCode),
    responseCode: RESPONSE_CODES.SUCCESS,
  };
}

export async function transfer({
  fromId,
  toId,
  customerId,
  amountPaise,
  fromNote,
  toNote,
  txnId = newTxnId(),
  journalPurpose = 'BANK_TRANSFER',
}, session) {
  const filter = { _id: fromId, status: 'active', balancePaise: { $gte: amountPaise } };
  if (customerId) filter.customer = customerId;
  const from = await Account.findOneAndUpdate(
    filter,
    { $inc: { balancePaise: -amountPaise } },
    { session, returnDocument: 'after' },
  );
  if (!from) throw new HttpError(409, 'Insufficient balance or account unavailable');
  const to = await Account.findOneAndUpdate(
    { _id: toId, status: 'active' },
    { $inc: { balancePaise: amountPaise } },
    { session, returnDocument: 'after' },
  );
  if (!to) throw new HttpError(409, "Receiver's account is not active");
  const journal = await postJournal({
    txnId,
    purpose: journalPurpose,
    note: fromNote,
    lines: [
      { accountKind: 'customer', accountId: from._id, side: 'debit', amountPaise },
      { accountKind: 'customer', accountId: to._id, side: 'credit', amountPaise },
    ],
    session,
  });
  await Ledger.create([
    { account: from.id, type: 'debit', amountPaise, balanceAfterPaise: from.balancePaise, note: fromNote, txnId, journalId: journal.journalId },
    { account: to.id, type: 'credit', amountPaise, balanceAfterPaise: to.balancePaise, note: toNote, txnId, journalId: journal.journalId },
  ], { session, ordered: true });
  return {
    from,
    to,
    journal,
    bankRefId: generateBankRef('TRF'),
    utr: generateUtr(from.bankCode),
    responseCode: RESPONSE_CODES.SUCCESS,
  };
}

export async function findAccount(accountNumber, ifsc) {
  const a = await Account.findOne({ accountNumber, ifsc, status: 'active' });
  return a && { id: a.id, customerId: String(a.customer), accountType: a.accountType || 'SAVINGS' };
}

export async function getStatement(customerId, accountId) {
  const a = await Account.findOne({ _id: accountId, customer: customerId });
  if (!a) throw new HttpError(404, 'Account not found');
  const rows = await Ledger.find({ account: a.id }).sort({ createdAt: -1 }).limit(100);
  return {
    balancePaise: a.balancePaise,
    accountType: a.accountType || 'SAVINGS',
    rows: rows.map((r) => ({
      id: r.id,
      at: r.createdAt,
      note: r.note,
      type: r.type,
      amountPaise: r.amountPaise,
      balancePaise: r.balanceAfterPaise,
      txnId: r.txnId || null,
    })),
  };
}

// Authoritative status query used by reconciler (mirrors real bank/NPCI ReqChkTxn)
export async function checkStatus({ txnId }) {
  const entries = await JournalEntry.find({ txnId }).select('purpose journalId').lean();
  const purposes = new Set(entries.map((e) => e.purpose));
  if (purposes.has('PAYMENT_CREDIT')) return { status: 'CREDITED', responseCode: RESPONSE_CODES.SUCCESS };
  if (purposes.has('PAYMENT_REVERSAL')) return { status: 'REVERSED', responseCode: RESPONSE_CODES.REVERSED };
  if (purposes.has('PAYMENT_DEBIT')) return { status: 'DEBITED', responseCode: RESPONSE_CODES.PENDING };
  return { status: 'NOT_FOUND', responseCode: RESPONSE_CODES.DEBIT_FAILED };
}
