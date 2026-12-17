// The only door between the UPI side and the bank's data
import { Customer, Account, Ledger } from '../models/index.js';
import { HttpError } from '../middleware/auth.js';
import { BANKS, cardMatches } from '../utils/lib.js';

const summary = (a) => ({
  id: a.id,
  bankCode: a.bankCode,
  bankName: BANKS.find((b) => b.code === a.bankCode)?.name,
  last4: a.accountNumber.slice(-4),
});

export const findCustomerByMobile = (mobile) => Customer.findOne({ mobile }).select('name mobile');
export const findCustomerByEmail = (email) => Customer.findOne({ email: email.toLowerCase() }).select('name email');
export const getCustomer = (id) => Customer.findById(id).select('name mobile email isMerchant merchantCategory merchantDescription');
export const listAccounts = async (customerId) => (await Account.find({ customer: customerId })).map(summary);

export async function verifyCard(customerId, accountId, last6, expiry) {
  const a = await Account.findOne({ _id: accountId, customer: customerId, status: 'active' });
  return Boolean(a && cardMatches(a.card, last6, expiry));
}

export async function getBalance(customerId, accountId) {
  const a = await Account.findOne({ _id: accountId, customer: customerId });
  return a?.balancePaise;
}

// Must run inside a transaction: both sides change or neither does
export async function transfer({ fromId, toId, amountPaise, fromNote, toNote }, session) {
  const from = await Account.findOneAndUpdate(
    { _id: fromId, status: 'active', balancePaise: { $gte: amountPaise } },
    { $inc: { balancePaise: -amountPaise } }, { session, new: true });
  if (!from) throw new HttpError(409, 'Insufficient balance or account frozen');
  const to = await Account.findOneAndUpdate(
    { _id: toId, status: 'active' },
    { $inc: { balancePaise: amountPaise } }, { session, new: true });
  if (!to) throw new HttpError(409, "Receiver's account is not active");
  await Ledger.create([
    { account: from.id, type: 'debit', amountPaise, balanceAfterPaise: from.balancePaise, note: fromNote },
    { account: to.id, type: 'credit', amountPaise, balanceAfterPaise: to.balancePaise, note: toNote },
  ], { session, ordered: true });
}

// Bill payment: money leaves the account. Must run inside a transaction
export async function debit({ fromId, amountPaise, note }, session) {
  const from = await Account.findOneAndUpdate(
    { _id: fromId, status: 'active', balancePaise: { $gte: amountPaise } },
    { $inc: { balancePaise: -amountPaise } }, { session, new: true });
  if (!from) throw new HttpError(409, 'Insufficient balance or account frozen');
  await Ledger.create([{ account: from.id, type: 'debit', amountPaise, balanceAfterPaise: from.balancePaise, note }], { session });
}

// Cashback into an account. Must run inside a transaction
export async function credit({ toId, amountPaise, note }, session) {
  const to = await Account.findOneAndUpdate(
    { _id: toId, status: 'active' }, { $inc: { balancePaise: amountPaise } }, { session, new: true });
  if (!to) throw new HttpError(409, 'Account is not active');
  await Ledger.create([{ account: to.id, type: 'credit', amountPaise, balanceAfterPaise: to.balancePaise, note }], { session });
}

// For "pay to bank account": both account number and IFSC must match
export async function findAccount(accountNumber, ifsc) {
  const a = await Account.findOne({ accountNumber, ifsc, status: 'active' });
  return a && { id: a.id, customerId: String(a.customer) };
}

export async function getStatement(customerId, accountId) {
  const a = await Account.findOne({ _id: accountId, customer: customerId });
  if (!a) throw new HttpError(404, 'Account not found');
  const rows = await Ledger.find({ account: a.id }).sort({ createdAt: -1 }).limit(100);
  return {
    balancePaise: a.balancePaise,
    rows: rows.map((r) => ({ id: r.id, at: r.createdAt, note: r.note, type: r.type, amountPaise: r.amountPaise, balancePaise: r.balanceAfterPaise })),
  };
}
