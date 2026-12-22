// Demo-only failure simulator state. Disabled cleanly when ENABLE_SIMULATOR=false.
const DEFAULT_STATE = Object.freeze({
  failAfterDebit: false,
  delayCredit: false,
  bankOffline: false,
  failReversal: false,
});

const state = { ...DEFAULT_STATE };

export const isSimulatorEnabled = () => process.env.ENABLE_SIMULATOR !== 'false';

export function getSimulatorState() {
  if (!isSimulatorEnabled()) return { enabled: false, ...DEFAULT_STATE };
  return { enabled: true, ...state };
}

export function setSimulatorState(patch = {}) {
  if (!isSimulatorEnabled()) {
    const err = new Error('Failure simulator is disabled');
    err.status = 403;
    throw err;
  }
  for (const key of Object.keys(DEFAULT_STATE)) {
    if (typeof patch[key] === 'boolean') state[key] = patch[key];
  }
  return getSimulatorState();
}

export function resetSimulator() {
  Object.assign(state, DEFAULT_STATE);
  return getSimulatorState();
}

// Consumes one-shot flags so a single simulated glitch doesn't permanently stick the user
export function shouldFailAfterDebit() {
  return isSimulatorEnabled() && state.failAfterDebit;
}

export function shouldDelayCredit() {
  return isSimulatorEnabled() && state.delayCredit;
}

export function isBankOffline() {
  return isSimulatorEnabled() && state.bankOffline;
}

export function shouldFailReversal() {
  return isSimulatorEnabled() && state.failReversal;
}
