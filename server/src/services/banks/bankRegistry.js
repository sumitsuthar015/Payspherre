// Registry of independent Demo Bank Nodes (SAHY, KONK, NILA) + metadata-only directory lookups.
import { Account } from '../../models/index.js';
import { BANKS } from '../../utils/lib.js';
import { createBankNode } from './bankNode.js';

const nodes = new Map(BANKS.map((b) => [b.code, createBankNode(b.code)]));

export function listBankCodes() {
  return [...nodes.keys()];
}

export function getBankNode(bankCode) {
  const code = String(bankCode || '').toUpperCase();
  const node = nodes.get(code);
  if (!node) {
    const err = new Error(`Unsupported bank code: ${code}`);
    err.status = 400;
    throw err;
  }
  return node;
}

// Metadata-only lookup for Switch routing (never returns balance, card, or PIN)
export async function resolveAccountRoutingMeta(accountId) {
  const a = await Account.findById(accountId).select('bankCode accountType status customer accountNumber').lean();
  if (!a) return null;
  return {
    id: String(a._id),
    bankCode: a.bankCode,
    bankName: BANKS.find((b) => b.code === a.bankCode)?.name || a.bankCode,
    accountType: a.accountType || 'SAVINGS',
    status: a.status,
    last4: a.accountNumber.slice(-4),
    customerId: String(a.customer),
  };
}
