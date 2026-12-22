// Bank rail facade: swaps between the MongoDB demo bank and an external HTTP bank server via BANK_PROVIDER.
// Default is "demo". Setting BANK_PROVIDER=http requires BANK_API_URL (and BANK_API_KEY / BANK_WEBHOOK_SECRET).
import * as demoBank from './providers/demoBank.js';
import { createHttpBankAdapter } from './providers/httpBank.js';

export function getBankProviderName() {
  return (process.env.BANK_PROVIDER || 'demo').trim().toLowerCase();
}

export function getBankAdapter() {
  const provider = getBankProviderName();
  if (provider === 'http') {
    return createHttpBankAdapter();
  }
  return demoBank;
}

export const findCustomerByMobile = demoBank.findCustomerByMobile;
export const findCustomerByEmail = demoBank.findCustomerByEmail;
export const getCustomer = demoBank.getCustomer;
export const listAccounts = demoBank.listAccounts;
export const getAccountSummaryById = demoBank.getAccountSummaryById;
export const verifyCard = demoBank.verifyCard;
export const getBalance = demoBank.getBalance;
export const findAccount = demoBank.findAccount;
export const getStatement = demoBank.getStatement;

export const freezeAccount = (...args) => demoBank.freezeAccount(...args);
export const debit = (...args) => demoBank.debit(...args);
export const credit = (...args) => demoBank.credit(...args);
export const transfer = (...args) => demoBank.transfer(...args);
export const checkBankStatus = (...args) => demoBank.checkStatus(...args);
