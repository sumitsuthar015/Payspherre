// Independent Demo Bank Node (one isolated instance per bankCode: SAHY, KONK, NILA).
// Owns: PIN verification + lockout, account status/balance checks, bank-scoped double-entry ledger
// using SWITCH_SETTLEMENT inter-bank clearing accounts.
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Account, JournalEntry, Ledger, UpiProfile } from '../../models/index.js';
import { checkSecretAttempt, failSecretAttempt, clearSecretAttempt } from '../../middleware/rateLimit.js';
import { isPin } from '../../utils/lib.js';
import { generateBankRef, generateUtr, RESPONSE_CODES } from '../../utils/bankProtocol.js';
import { hasJournalLeg, postJournal } from '../ledger.js';
import { isBankOffline, shouldDelayCredit, shouldFailAfterDebit, shouldFailReversal } from '../simulator.js';
import { createSignedEnvelope, SERVICE_IDS, verifyEnvelope } from '../switch/envelope.js';

export function createBankNode(bankCode) {
  const code = String(bankCode).toUpperCase();

  function signReply(reqEnv, msgType, payload) {
    return createSignedEnvelope({
      msgType,
      source: code,
      target: SERVICE_IDS.NPCI_SWITCH,
      txnId: reqEnv.txnId,
      rrn: reqEnv.rrn || '',
      idempotencyKey: reqEnv.idempotencyKey || '',
      payload,
    });
  }

  function assertSwitchEnvelope(env) {
    const check = verifyEnvelope(env, {
      expectedSource: SERVICE_IDS.NPCI_SWITCH,
      expectedTarget: code,
    });
    if (!check.ok) {
      const err = new Error(check.error);
      err.status = 401;
      throw err;
    }
  }

  // Remitter bank: verify payer UPI PIN (with lockout) BEFORE starting DB tx, then atomically debit -> SWITCH_SETTLEMENT
  async function handleReqDebit(reqEnv) {
    assertSwitchEnvelope(reqEnv);
    const { txnId, payload } = reqEnv;
    const { customerId, accountId, amountPaise, pin, note } = payload;

    // Idempotency: if this bank already posted PAYMENT_DEBIT for txnId, return success without debiting again
    const existingDebit = await JournalEntry.findOne({ txnId, bankCode: code, purpose: 'PAYMENT_DEBIT' }).lean();
    if (existingDebit) {
      return signReply(reqEnv, 'RespDebit', {
        ok: true,
        duplicate: true,
        bankCode: code,
        journalId: existingDebit.journalId,
        responseCode: RESPONSE_CODES.SUCCESS,
      });
    }

    // Verify account belongs to this bank and is active
    const acctCheck = await Account.findOne({ _id: accountId, customer: customerId, bankCode: code }).select('status bankCode').lean();
    if (!acctCheck) {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Account not found at remitter bank',
      });
    }
    if (acctCheck.status !== 'active') {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Insufficient balance or account unavailable',
      });
    }

    // Verify UPI PIN at the remitter bank (bcrypt outside DB transaction so CPU doesn't hold locks)
    const profile = await UpiProfile.findOne({ customer: customerId }).select('links').lean();
    const link = profile?.links.find((l) => String(l.account) === String(accountId));
    if (!link) {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Account is not linked',
      });
    }
    try {
      await checkSecretAttempt('pin', customerId);
    } catch (lockErr) {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.INVALID_PIN, httpStatus: lockErr.status || 429, reason: lockErr.message,
      });
    }
    if (!isPin(pin) || !(await bcrypt.compare(pin, link.pinHash))) {
      await failSecretAttempt('pin', customerId);
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.INVALID_PIN, httpStatus: 400, reason: 'Wrong UPI PIN',
      });
    }
    await clearSecretAttempt('pin', customerId);

    // Atomic conditional debit inside this bank's own transaction
    try {
      let result;
      await mongoose.connection.transaction(async (session) => {
        const from = await Account.findOneAndUpdate(
          { _id: accountId, customer: customerId, bankCode: code, status: 'active', balancePaise: { $gte: amountPaise } },
          { $inc: { balancePaise: -amountPaise } },
          { session, returnDocument: 'after' },
        );
        if (!from) {
          const err = new Error('Insufficient balance or account unavailable');
          err.responseCode = RESPONSE_CODES.DEBIT_FAILED;
          throw err;
        }
        const journal = await postJournal({
          txnId,
          bankCode: code,
          purpose: 'PAYMENT_DEBIT',
          note,
          lines: [
            { accountKind: 'customer', accountId: from._id, side: 'debit', amountPaise },
            { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'credit', amountPaise },
          ],
          session,
        });
        await Ledger.create([{
          account: from._id,
          type: 'debit',
          amountPaise,
          balanceAfterPaise: from.balancePaise,
          note,
          txnId,
          journalId: journal.journalId,
        }], { session });
        result = {
          ok: true,
          bankCode: code,
          journalId: journal.journalId,
          bankRefId: generateBankRef(`${code}D`),
          utr: generateUtr(code),
          responseCode: RESPONSE_CODES.SUCCESS,
        };
      });
      return signReply(reqEnv, 'RespDebit', result);
    } catch (err) {
      if (err.code === 11000) {
        const existing = await JournalEntry.findOne({ txnId, bankCode: code, purpose: 'PAYMENT_DEBIT' }).lean();
        if (existing) {
          return signReply(reqEnv, 'RespDebit', {
            ok: true, duplicate: true, bankCode: code, journalId: existing.journalId, responseCode: RESPONSE_CODES.SUCCESS,
          });
        }
      }
      return signReply(reqEnv, 'RespDebit', {
        ok: false,
        bankCode: code,
        responseCode: err.responseCode || RESPONSE_CODES.DEBIT_FAILED,
        reason: err.message || 'Debit rejected by remitter bank',
      });
    }
  }

  // Beneficiary bank: SWITCH_SETTLEMENT debit -> credit payee atomically inside this bank's ledger
  async function handleReqCredit(reqEnv) {
    assertSwitchEnvelope(reqEnv);
    const { txnId, payload } = reqEnv;
    const { accountId, amountPaise, note, isRetry = false } = payload;

    // Idempotency check BEFORE simulator/credit so late success never double-credits
    const existingCredit = await JournalEntry.findOne({ txnId, bankCode: code, purpose: 'PAYMENT_CREDIT' }).lean();
    if (existingCredit) {
      return signReply(reqEnv, 'RespCredit', {
        ok: true, duplicate: true, bankCode: code, journalId: existingCredit.journalId, responseCode: RESPONSE_CODES.SUCCESS,
      });
    }

    if (!isRetry && shouldFailAfterDebit()) {
      return signReply(reqEnv, 'RespCredit', {
        ok: false, pending: true, bankCode: code, responseCode: RESPONSE_CODES.PENDING, reason: 'Simulated failure after debit; awaiting verification',
      });
    }
    if ((!isRetry && shouldDelayCredit(code)) || isBankOffline(code)) {
      return signReply(reqEnv, 'RespCredit', {
        ok: false, pending: true, bankCode: code, responseCode: RESPONSE_CODES.PENDING, reason: 'Beneficiary bank timed out; verification pending',
      });
    }

    try {
      let result;
      await mongoose.connection.transaction(async (session) => {
        if (await hasJournalLeg(txnId, 'PAYMENT_CREDIT', session, code)) {
          const prev = await JournalEntry.findOne({ txnId, bankCode: code, purpose: 'PAYMENT_CREDIT' }).session(session).lean();
          result = { ok: true, duplicate: true, bankCode: code, journalId: prev.journalId, responseCode: RESPONSE_CODES.SUCCESS };
          return;
        }
        const to = await Account.findOneAndUpdate(
          { _id: accountId, bankCode: code, status: 'active' },
          { $inc: { balancePaise: amountPaise } },
          { session, returnDocument: 'after' },
        );
        if (!to) {
          const err = new Error('Account is not active');
          err.responseCode = RESPONSE_CODES.ACCOUNT_INACTIVE;
          throw err;
        }
        const journal = await postJournal({
          txnId,
          bankCode: code,
          purpose: 'PAYMENT_CREDIT',
          note,
          lines: [
            { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise },
            { accountKind: 'customer', accountId: to._id, side: 'credit', amountPaise },
          ],
          session,
        });
        await Ledger.create([{
          account: to._id,
          type: 'credit',
          amountPaise,
          balanceAfterPaise: to.balancePaise,
          note,
          txnId,
          journalId: journal.journalId,
        }], { session });
        result = {
          ok: true,
          bankCode: code,
          journalId: journal.journalId,
          bankRefId: generateBankRef(`${code}C`),
          utr: generateUtr(code),
          responseCode: RESPONSE_CODES.SUCCESS,
        };
      });
      return signReply(reqEnv, 'RespCredit', result);
    } catch (err) {
      if (err.code === 11000) {
        const prev = await JournalEntry.findOne({ txnId, bankCode: code, purpose: 'PAYMENT_CREDIT' }).lean();
        if (prev) {
          return signReply(reqEnv, 'RespCredit', {
            ok: true, duplicate: true, bankCode: code, journalId: prev.journalId, responseCode: RESPONSE_CODES.SUCCESS,
          });
        }
      }
      return signReply(reqEnv, 'RespCredit', {
        ok: false,
        pending: err.responseCode !== RESPONSE_CODES.ACCOUNT_INACTIVE,
        bankCode: code,
        responseCode: err.responseCode || RESPONSE_CODES.PENDING,
        reason: err.message || 'Beneficiary bank credit failed',
      });
    }
  }

  // Bank-scoped status check (mirrors NPCI ReqChkTxn)
  async function handleReqChkTxn(reqEnv) {
    assertSwitchEnvelope(reqEnv);
    if (isBankOffline(code)) {
      return signReply(reqEnv, 'RespChkTxn', {
        status: 'UNREACHABLE', bankCode: code, responseCode: RESPONSE_CODES.PENDING, reason: `${code} bank node offline`,
      });
    }
    const { txnId } = reqEnv;
    const entries = await JournalEntry.find({ txnId, bankCode: code }).select('purpose journalId').lean();
    const purposes = new Set(entries.map((e) => e.purpose));
    if (purposes.has('PAYMENT_CREDIT')) {
      const credit = entries.find((e) => e.purpose === 'PAYMENT_CREDIT');
      return signReply(reqEnv, 'RespChkTxn', { status: 'CREDITED', bankCode: code, journalId: credit.journalId, responseCode: RESPONSE_CODES.SUCCESS });
    }
    if (purposes.has('PAYMENT_REVERSAL')) {
      const rev = entries.find((e) => e.purpose === 'PAYMENT_REVERSAL');
      return signReply(reqEnv, 'RespChkTxn', { status: 'REVERSED', bankCode: code, journalId: rev.journalId, responseCode: RESPONSE_CODES.REVERSED });
    }
    if (purposes.has('PAYMENT_DEBIT')) {
      const dbt = entries.find((e) => e.purpose === 'PAYMENT_DEBIT');
      return signReply(reqEnv, 'RespChkTxn', { status: 'DEBITED', bankCode: code, journalId: dbt.journalId, responseCode: RESPONSE_CODES.PENDING });
    }
    return signReply(reqEnv, 'RespChkTxn', { status: 'NOT_FOUND', bankCode: code, responseCode: RESPONSE_CODES.DEBIT_FAILED });
  }

  // Remitter bank reversal: posts a new append-only PAYMENT_REVERSAL entry (never edits old rows)
  async function handleReqReversal(reqEnv) {
    assertSwitchEnvelope(reqEnv);
    const { txnId, payload } = reqEnv;
    const { accountId, amountPaise, note } = payload;

    const existingRev = await JournalEntry.findOne({ txnId, bankCode: code, purpose: 'PAYMENT_REVERSAL' }).lean();
    if (existingRev) {
      return signReply(reqEnv, 'RespReversal', {
        ok: true, duplicate: true, bankCode: code, journalId: existingRev.journalId, responseCode: RESPONSE_CODES.REVERSED,
      });
    }
    if (shouldFailReversal() || isBankOffline(code)) {
      return signReply(reqEnv, 'RespReversal', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.PENDING, reason: isBankOffline(code) ? `${code} bank node offline during reversal` : 'Simulated reversal failure',
      });
    }
    try {
      let result;
      await mongoose.connection.transaction(async (session) => {
        if (await hasJournalLeg(txnId, 'PAYMENT_REVERSAL', session, code)) {
          const prev = await JournalEntry.findOne({ txnId, bankCode: code, purpose: 'PAYMENT_REVERSAL' }).session(session).lean();
          result = { ok: true, duplicate: true, bankCode: code, journalId: prev.journalId, responseCode: RESPONSE_CODES.REVERSED };
          return;
        }
        const to = await Account.findOneAndUpdate(
          { _id: accountId, bankCode: code, status: 'active' },
          { $inc: { balancePaise: amountPaise } },
          { session, returnDocument: 'after' },
        );
        if (!to) throw new Error('Payer account unavailable for reversal');
        const journal = await postJournal({
          txnId,
          bankCode: code,
          purpose: 'PAYMENT_REVERSAL',
          note: note || `Reversal: ${txnId}`,
          lines: [
            { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise },
            { accountKind: 'customer', accountId: to._id, side: 'credit', amountPaise },
          ],
          session,
        });
        await Ledger.create([{
          account: to._id,
          type: 'credit',
          amountPaise,
          balanceAfterPaise: to.balancePaise,
          note: note || `Reversal: ${txnId}`,
          txnId,
          journalId: journal.journalId,
        }], { session });
        result = {
          ok: true,
          bankCode: code,
          journalId: journal.journalId,
          bankRefId: generateBankRef(`${code}R`),
          responseCode: RESPONSE_CODES.REVERSED,
        };
      });
      return signReply(reqEnv, 'RespReversal', result);
    } catch (err) {
      return signReply(reqEnv, 'RespReversal', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.PENDING, reason: err.message || 'Reversal failed',
      });
    }
  }

  // Remitter bank late-compensation credit (T+1 person / T+5 merchant, Rs 100/day, idempotent per compTxnId)
  async function handleReqCompensate(reqEnv) {
    assertSwitchEnvelope(reqEnv);
    const { payload } = reqEnv;
    const { compTxnId, accountId, amountPaise, overdueDays, note } = payload;

    const existing = await JournalEntry.findOne({ txnId: compTxnId, bankCode: code, purpose: 'COMPENSATION' }).lean();
    if (existing) {
      return signReply(reqEnv, 'RespCompensate', {
        ok: true, duplicate: true, bankCode: code, journalId: existing.journalId, responseCode: RESPONSE_CODES.SUCCESS,
      });
    }

    try {
      let result;
      await mongoose.connection.transaction(async (session) => {
        if (await hasJournalLeg(compTxnId, 'COMPENSATION', session, code)) {
          const prev = await JournalEntry.findOne({ txnId: compTxnId, bankCode: code, purpose: 'COMPENSATION' }).session(session).lean();
          result = { ok: true, duplicate: true, bankCode: code, journalId: prev.journalId, responseCode: RESPONSE_CODES.SUCCESS };
          return;
        }
        const to = await Account.findOneAndUpdate(
          { _id: accountId, bankCode: code },
          { $inc: { balancePaise: amountPaise } },
          { session, returnDocument: 'after' },
        );
        if (!to) throw new Error('Payer account unavailable for compensation');
        const journal = await postJournal({
          txnId: compTxnId,
          bankCode: code,
          purpose: 'COMPENSATION',
          note: note || `Late reversal compensation (${overdueDays}d overdue)`,
          lines: [
            { accountKind: 'system', systemCode: 'COMPENSATION_POOL', side: 'debit', amountPaise },
            { accountKind: 'customer', accountId: to._id, side: 'credit', amountPaise },
          ],
          session,
        });
        await Ledger.create([{
          account: to._id,
          type: 'credit',
          amountPaise,
          balanceAfterPaise: to.balancePaise,
          note: note || `Late reversal compensation (${overdueDays}d overdue)`,
          txnId: compTxnId,
          journalId: journal.journalId,
        }], { session });
        result = {
          ok: true,
          duplicate: false,
          bankCode: code,
          journalId: journal.journalId,
          bankRefId: generateBankRef(`${code}M`),
          responseCode: RESPONSE_CODES.SUCCESS,
        };
      });
      return signReply(reqEnv, 'RespCompensate', result);
    } catch (err) {
      return signReply(reqEnv, 'RespCompensate', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.PENDING, reason: err.message || 'Compensation failed',
      });
    }
  }

  // Source bank debit for dispute returns and merchant refunds (idempotent per txnId + customer debit leg)
  async function handleReqReturnDebit(reqEnv) {
    assertSwitchEnvelope(reqEnv);
    const { txnId, payload } = reqEnv;
    const { customerId, accountId, amountPaise, pin, purpose = 'REFUND', note } = payload;

    const existingDebit = await JournalEntry.findOne({
      txnId,
      bankCode: code,
      purpose,
      lines: { $elemMatch: { accountKind: 'customer', side: 'debit' } },
    }).lean();
    if (existingDebit) {
      return signReply(reqEnv, 'RespDebit', {
        ok: true,
        duplicate: true,
        bankCode: code,
        journalId: existingDebit.journalId,
        responseCode: RESPONSE_CODES.SUCCESS,
      });
    }

    const acctCheck = await Account.findOne({ _id: accountId, customer: customerId, bankCode: code }).select('status bankCode').lean();
    if (!acctCheck) {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, httpStatus: 404, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Account not found at source bank',
      });
    }
    if (acctCheck.status !== 'active') {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, httpStatus: 409, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Insufficient balance or account unavailable',
      });
    }

    const profile = await UpiProfile.findOne({ customer: customerId }).select('links').lean();
    const link = profile?.links.find((l) => String(l.account) === String(accountId));
    if (!link) {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, httpStatus: 404, responseCode: RESPONSE_CODES.ACCOUNT_INACTIVE, reason: 'Account is not linked',
      });
    }
    try {
      await checkSecretAttempt('pin', customerId);
    } catch (lockErr) {
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.INVALID_PIN, httpStatus: lockErr.status || 429, reason: lockErr.message,
      });
    }
    if (!isPin(pin) || !(await bcrypt.compare(pin, link.pinHash))) {
      await failSecretAttempt('pin', customerId);
      return signReply(reqEnv, 'RespDebit', {
        ok: false, bankCode: code, responseCode: RESPONSE_CODES.INVALID_PIN, httpStatus: 400, reason: 'Wrong UPI PIN',
      });
    }
    await clearSecretAttempt('pin', customerId);

    try {
      let result;
      await mongoose.connection.transaction(async (session) => {
        const from = await Account.findOneAndUpdate(
          { _id: accountId, customer: customerId, bankCode: code, status: 'active', balancePaise: { $gte: amountPaise } },
          { $inc: { balancePaise: -amountPaise } },
          { session, returnDocument: 'after' },
        );
        if (!from) {
          const err = new Error('Insufficient balance or account unavailable');
          err.httpStatus = 409;
          err.responseCode = RESPONSE_CODES.DEBIT_FAILED;
          throw err;
        }
        const journal = await postJournal({
          txnId,
          bankCode: code,
          purpose,
          note,
          lines: [
            { accountKind: 'customer', accountId: from._id, side: 'debit', amountPaise },
            { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'credit', amountPaise },
          ],
          session,
        });
        await Ledger.create([{
          account: from._id,
          type: 'debit',
          amountPaise,
          balanceAfterPaise: from.balancePaise,
          note,
          txnId,
          journalId: journal.journalId,
        }], { session });
        result = {
          ok: true,
          bankCode: code,
          journalId: journal.journalId,
          bankRefId: generateBankRef(`${code}F`),
          utr: generateUtr(code),
          responseCode: RESPONSE_CODES.SUCCESS,
        };
      });
      return signReply(reqEnv, 'RespDebit', result);
    } catch (err) {
      return signReply(reqEnv, 'RespDebit', {
        ok: false,
        bankCode: code,
        httpStatus: err.httpStatus || 409,
        responseCode: err.responseCode || RESPONSE_CODES.DEBIT_FAILED,
        reason: err.message || 'Debit rejected by source bank',
      });
    }
  }

  // Destination bank credit for dispute returns and merchant refunds (distinguishes credit leg for same-bank safety)
  async function handleReqReturnCredit(reqEnv) {
    assertSwitchEnvelope(reqEnv);
    const { txnId, payload } = reqEnv;
    const { accountId, amountPaise, purpose = 'REFUND', note } = payload;

    const existingCredit = await JournalEntry.findOne({
      txnId,
      bankCode: code,
      purpose,
      lines: { $elemMatch: { accountKind: 'customer', side: 'credit' } },
    }).lean();
    if (existingCredit) {
      return signReply(reqEnv, 'RespCredit', {
        ok: true,
        duplicate: true,
        bankCode: code,
        journalId: existingCredit.journalId,
        responseCode: RESPONSE_CODES.SUCCESS,
      });
    }

    try {
      let result;
      await mongoose.connection.transaction(async (session) => {
        const to = await Account.findOneAndUpdate(
          { _id: accountId, bankCode: code, status: 'active' },
          { $inc: { balancePaise: amountPaise } },
          { session, returnDocument: 'after' },
        );
        if (!to) {
          const err = new Error('Recipient account is not active');
          err.responseCode = RESPONSE_CODES.ACCOUNT_INACTIVE;
          throw err;
        }
        const journal = await postJournal({
          txnId,
          bankCode: code,
          purpose,
          note,
          lines: [
            { accountKind: 'system', systemCode: 'SWITCH_SETTLEMENT', side: 'debit', amountPaise },
            { accountKind: 'customer', accountId: to._id, side: 'credit', amountPaise },
          ],
          session,
        });
        await Ledger.create([{
          account: to._id,
          type: 'credit',
          amountPaise,
          balanceAfterPaise: to.balancePaise,
          note,
          txnId,
          journalId: journal.journalId,
        }], { session });
        result = {
          ok: true,
          bankCode: code,
          journalId: journal.journalId,
          bankRefId: generateBankRef(`${code}G`),
          utr: generateUtr(code),
          responseCode: RESPONSE_CODES.SUCCESS,
        };
      });
      return signReply(reqEnv, 'RespCredit', result);
    } catch (err) {
      return signReply(reqEnv, 'RespCredit', {
        ok: false,
        bankCode: code,
        responseCode: err.responseCode || RESPONSE_CODES.PENDING,
        reason: err.message || 'Return credit failed',
      });
    }
  }

  return {
    bankCode: code,
    handleReqDebit,
    handleReqCredit,
    handleReqChkTxn,
    handleReqReversal,
    handleReqCompensate,
    handleReqReturnDebit,
    handleReqReturnCredit,
  };
}
