// Payer PSP module: receives requests from the payer app, builds & signs ReqPay for the Demo NPCI Switch,
// verifies RespPay signature, and never touches bank collections, balances, or PIN hashes directly.
import { HttpError } from '../../middleware/auth.js';
import { newTxnId } from '../../utils/paymentStates.js';
import { generateRrn } from '../../utils/bankProtocol.js';
import { createSignedEnvelope, SERVICE_IDS, verifyEnvelope } from '../switch/envelope.js';
import * as npciSwitch from '../switch/npciSwitch.js';

export async function initiatePay({ payerId, accountId, to, amountPaise, note, qrRef, pin, idempotencyKey }) {
  const txnId = newTxnId();
  const rrn = generateRrn();
  const reqEnv = createSignedEnvelope({
    msgType: 'ReqPay',
    source: SERVICE_IDS.PAYER_PSP,
    target: SERVICE_IDS.NPCI_SWITCH,
    txnId,
    rrn,
    idempotencyKey,
    payload: { payerId, accountId, to, amountPaise, note, qrRef, pin },
  });
  const respEnv = await npciSwitch.handleReqPay(reqEnv);
  const sigCheck = verifyEnvelope(respEnv, {
    expectedSource: SERVICE_IDS.NPCI_SWITCH,
    expectedTarget: SERVICE_IDS.PAYER_PSP,
  });
  if (!sigCheck.ok) {
    throw new HttpError(502, 'Switch response signature verification failed');
  }
  return respEnv.payload;
}

// Routes wrong-recipient consent returns and merchant refunds through the Demo NPCI Switch
export async function initiateReturnOrRefund({
  kind = 'REFUND',
  txnId,
  fromCustomerId,
  fromAccountId,
  toAccountId,
  amountPaise,
  pin,
  fromNote,
  toNote,
  idempotencyKey,
}) {
  const rrn = generateRrn();
  const reqEnv = createSignedEnvelope({
    msgType: kind === 'DISPUTE_RETURN' ? 'ReqReturn' : 'ReqRefund',
    source: SERVICE_IDS.PAYER_PSP,
    target: SERVICE_IDS.NPCI_SWITCH,
    txnId,
    rrn,
    idempotencyKey,
    payload: {
      kind,
      fromCustomerId,
      fromAccountId: String(fromAccountId),
      toAccountId: String(toAccountId),
      amountPaise,
      pin,
      fromNote,
      toNote,
    },
  });
  const respEnv = await npciSwitch.handleReqReturn(reqEnv);
  const sigCheck = verifyEnvelope(respEnv, {
    expectedSource: SERVICE_IDS.NPCI_SWITCH,
    expectedTarget: SERVICE_IDS.PAYER_PSP,
  });
  if (!sigCheck.ok) {
    throw new HttpError(502, 'Switch response signature verification failed');
  }
  return respEnv.payload;
}
