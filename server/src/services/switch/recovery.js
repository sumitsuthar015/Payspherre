import { PAYMENT_STATES } from '../../utils/paymentStates.js';

export const MAX_CREDIT_ATTEMPTS = 3;
export const MAX_REVERSAL_ATTEMPTS = 3;

// Pure decision function shared by Demo NPCI Switch and reconciler tests (no DB imports)
export function nextRecoveryAction({
  state,
  hasCreditLeg = false,
  hasReversalLeg = false,
  creditAttempts = 0,
  reversalAttempts = 0,
  bankOffline = false,
  failReversal = false,
}) {
  if (state === PAYMENT_STATES.DEBITED || state === PAYMENT_STATES.CREDIT_PENDING) {
    if (hasCreditLeg) return 'COMPLETE_FROM_EXISTING_CREDIT';
    if (bankOffline) {
      return creditAttempts + 1 >= MAX_CREDIT_ATTEMPTS ? 'START_REVERSAL' : 'DEFER_CREDIT';
    }
    return 'RETRY_CREDIT';
  }
  if (state === PAYMENT_STATES.REVERSAL_PENDING) {
    // Safety invariant: never reverse if beneficiary credit already posted
    if (hasCreditLeg) return 'ESCALATE_CREDIT_ALREADY_POSTED';
    if (hasReversalLeg) return 'COMPLETE_FROM_EXISTING_REVERSAL';
    if (failReversal) {
      return reversalAttempts + 1 >= MAX_REVERSAL_ATTEMPTS ? 'ESCALATE_REVERSAL' : 'DEFER_REVERSAL';
    }
    return 'RETRY_REVERSAL';
  }
  return 'NOOP';
}

// Pure cross-check comparing authoritative Switch state against Payment view and Bank journal legs
export function findSwitchLedgerMismatches(switchTxns = [], paymentsByTxnId = new Map(), journalsByTxnId = new Map()) {
  const mismatches = [];
  for (const sw of switchTxns) {
    const payment = paymentsByTxnId.get(sw.txnId);
    const purposes = new Set((journalsByTxnId.get(sw.txnId) || []).map((j) => j.purpose));

    if (!payment) {
      mismatches.push({
        type: 'MISSING_PAYMENT',
        txnId: sw.txnId,
        switchRefId: sw.switchRefId,
        switchState: sw.state,
        detail: 'SwitchTransaction has no matching Payment record',
      });
      continue;
    }

    if (payment.state !== sw.state) {
      mismatches.push({
        type: 'STATE_DRIFT',
        txnId: sw.txnId,
        switchRefId: sw.switchRefId,
        switchState: sw.state,
        paymentState: payment.state,
        detail: `Switch state (${sw.state}) differs from Payment state (${payment.state})`,
      });
    }

    if (sw.state === PAYMENT_STATES.SUCCESS && !purposes.has('PAYMENT_CREDIT')) {
      mismatches.push({
        type: 'SUCCESS_WITHOUT_CREDIT',
        txnId: sw.txnId,
        switchRefId: sw.switchRefId,
        switchState: sw.state,
        detail: 'Switch marked SUCCESS but beneficiary bank has no PAYMENT_CREDIT journal',
      });
    }

    if (sw.state === PAYMENT_STATES.REVERSED && !purposes.has('PAYMENT_REVERSAL')) {
      mismatches.push({
        type: 'REVERSED_WITHOUT_ENTRY',
        txnId: sw.txnId,
        switchRefId: sw.switchRefId,
        switchState: sw.state,
        detail: 'Switch marked REVERSED but remitter bank has no PAYMENT_REVERSAL journal',
      });
    }

    if (sw.state === PAYMENT_STATES.REVERSED && purposes.has('PAYMENT_CREDIT')) {
      mismatches.push({
        type: 'DOUBLE_SETTLEMENT',
        txnId: sw.txnId,
        switchRefId: sw.switchRefId,
        switchState: sw.state,
        detail: 'Transaction is REVERSED even though beneficiary PAYMENT_CREDIT exists',
      });
    }
  }
  return mismatches;
}

// Pure inter-bank bilateral settlement matrix computed strictly from SUCCESS cross-bank Switch transactions
export function computeInterBankSettlementMatrix(switchTxns = [], bankCodes = ['SAHY', 'KONK', 'NILA']) {
  const gross = new Map();
  const netPositions = {};
  for (const code of bankCodes) netPositions[code] = 0;

  let crossBankCount = 0;
  let crossBankVolumePaise = 0;

  for (const sw of switchTxns) {
    if (sw.state !== PAYMENT_STATES.SUCCESS) continue;
    const from = sw.remitterBankCode;
    const to = sw.beneficiaryBankCode;
    if (!from || !to || from === to) continue;
    const amt = sw.amountPaise || 0;
    if (amt <= 0) continue;

    crossBankCount += 1;
    crossBankVolumePaise += amt;
    const key = `${from}->${to}`;
    gross.set(key, (gross.get(key) || 0) + amt);

    // Remitter bank owes settlement funds (-amt); beneficiary bank is owed (+amt)
    netPositions[from] = (netPositions[from] || 0) - amt;
    netPositions[to] = (netPositions[to] || 0) + amt;
  }

  const allBanks = [...new Set([...bankCodes, ...Object.keys(netPositions)])].sort();
  const pairs = [];
  for (let i = 0; i < allBanks.length; i += 1) {
    for (let j = i + 1; j < allBanks.length; j += 1) {
      const bankA = allBanks[i];
      const bankB = allBanks[j];
      const aToB = gross.get(`${bankA}->${bankB}`) || 0;
      const bToA = gross.get(`${bankB}->${bankA}`) || 0;
      const net = aToB - bToA;
      pairs.push({
        bankA,
        bankB,
        aToBPaise: aToB,
        bToAPaise: bToA,
        netPaise: Math.abs(net),
        payerBank: net > 0 ? bankA : net < 0 ? bankB : null,
        receiverBank: net > 0 ? bankB : net < 0 ? bankA : null,
      });
    }
  }

  return {
    bankCodes: allBanks,
    crossBankCount,
    crossBankVolumePaise,
    pairs,
    netPositions,
  };
}
