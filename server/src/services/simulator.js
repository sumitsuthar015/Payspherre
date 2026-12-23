import { BANKS } from '../utils/lib.js';

const VALID_BANK_CODES = new Set(BANKS.map((b) => b.code));

// Demo-only failure simulator state. Disabled cleanly when ENABLE_SIMULATOR=false.
const DEFAULT_STATE = Object.freeze({
  failAfterDebit: false,
  delayCredit: false,
  bankOffline: false,
  failReversal: false,
  offlineBanks: [],
  slowBanks: [],
});

const state = {
  failAfterDebit: false,
  delayCredit: false,
  bankOffline: false,
  failReversal: false,
  offlineBanks: [],
  slowBanks: [],
};

function sanitizeBankList(list) {
  if (!Array.isArray(list)) return [];
  const unique = new Set();
  for (const item of list) {
    const code = String(item || '').trim().toUpperCase();
    if (VALID_BANK_CODES.has(code)) unique.add(code);
  }
  return [...unique];
}

export const isSimulatorEnabled = () => process.env.ENABLE_SIMULATOR !== 'false';

export function getSimulatorState() {
  if (!isSimulatorEnabled()) {
    return { enabled: false, ...DEFAULT_STATE, offlineBanks: [], slowBanks: [] };
  }
  return {
    enabled: true,
    ...state,
    offlineBanks: [...state.offlineBanks],
    slowBanks: [...state.slowBanks],
  };
}

export function setSimulatorState(patch = {}) {
  if (!isSimulatorEnabled()) {
    const err = new Error('Failure simulator is disabled');
    err.status = 403;
    throw err;
  }
  for (const key of ['failAfterDebit', 'delayCredit', 'bankOffline', 'failReversal']) {
    if (typeof patch[key] === 'boolean') state[key] = patch[key];
  }
  if (patch.offlineBanks !== undefined) state.offlineBanks = sanitizeBankList(patch.offlineBanks);
  if (patch.slowBanks !== undefined) state.slowBanks = sanitizeBankList(patch.slowBanks);
  return getSimulatorState();
}

export function resetSimulator() {
  state.failAfterDebit = false;
  state.delayCredit = false;
  state.bankOffline = false;
  state.failReversal = false;
  state.offlineBanks = [];
  state.slowBanks = [];
  return getSimulatorState();
}

export function shouldFailAfterDebit() {
  return isSimulatorEnabled() && state.failAfterDebit;
}

export function shouldDelayCredit(bankCode) {
  if (!isSimulatorEnabled()) return false;
  if (state.delayCredit) return true;
  if (!bankCode) return false;
  return state.slowBanks.includes(String(bankCode).toUpperCase());
}

export function isBankOffline(bankCode) {
  if (!isSimulatorEnabled()) return false;
  if (state.bankOffline) return true;
  if (!bankCode) return false;
  return state.offlineBanks.includes(String(bankCode).toUpperCase());
}

export function shouldFailReversal() {
  return isSimulatorEnabled() && state.failReversal;
}
