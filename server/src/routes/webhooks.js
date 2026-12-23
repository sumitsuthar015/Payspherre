import { Router } from 'express';
import mongoose from 'mongoose';
import { BankWebhookEvent, Notification, Payment, SwitchTransaction } from '../models/index.js';
import { HttpError, str } from '../middleware/auth.js';
import { PAYMENT_STATES } from '../utils/paymentStates.js';
import { RESPONSE_CODES, verifyBankWebhookSignature } from '../utils/bankProtocol.js';
import { hasJournalLeg, transitionPayment } from '../services/ledger.js';
import * as bankService from '../services/bankService.js';

export const webhooks = Router();

// Signed async callback from an external bank/PSP rail:
//   Headers: X-Webhook-Timestamp (unix seconds), X-Bank-Signature (HMAC-SHA256 hex of `${ts}.${rawBody}`)
//   Body:    { eventId, eventType: 'CREDIT_CONFIRMED'|'CREDIT_FAILED'|'REVERSAL_CONFIRMED', txnId, rrn?, bankRefId?, responseCode?, reason? }
webhooks.post('/bank', async (req, res) => {
  const secret = process.env.BANK_WEBHOOK_SECRET || process.env.SESSION_SECRET;
  const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
  const sigCheck = verifyBankWebhookSignature({
    rawBody,
    timestampHeader: req.get('X-Webhook-Timestamp'),
    signatureHeader: req.get('X-Bank-Signature'),
    secret,
  });
  if (!sigCheck.ok) {
    return res.status(401).json({ error: sigCheck.error });
  }

  const eventId = str(req.body.eventId, 'eventId').slice(0, 120);
  const eventType = str(req.body.eventType, 'eventType').toUpperCase();
  const txnId = str(req.body.txnId, 'txnId').slice(0, 80);
  if (!['CREDIT_CONFIRMED', 'CREDIT_FAILED', 'REVERSAL_CONFIRMED'].includes(eventType)) {
    throw new HttpError(400, 'Unsupported webhook eventType');
  }
  const rrn = typeof req.body.rrn === 'string' ? req.body.rrn.trim().slice(0, 20) : undefined;
  const bankRefId = typeof req.body.bankRefId === 'string' ? req.body.bankRefId.trim().slice(0, 64) : undefined;
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 200) : undefined;

  // Replay protection: already-processed eventId returns 200 idempotently without re-applying state
  const seen = await BankWebhookEvent.findOne({ eventId });
  if (seen) {
    return res.json({ ok: true, duplicate: true, eventId, outcome: seen.outcome });
  }

  const payment = await Payment.findOne({ txnId });
  if (!payment) throw new HttpError(404, 'Transaction not found');
  if (rrn && payment.rrn && payment.rrn !== rrn) {
    throw new HttpError(400, 'RRN does not match transaction');
  }

  let outcome = 'IGNORED';
  let responseCode = payment.responseCode || RESPONSE_CODES.PENDING;

  try {
    await mongoose.connection.transaction(async (session) => {
      const fresh = await Payment.findById(payment._id).session(session);
      if (!fresh) throw new HttpError(404, 'Transaction not found');

      if (eventType === 'CREDIT_CONFIRMED') {
        if ([PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING].includes(fresh.state)) {
          const alreadyCredited = await hasJournalLeg(fresh.txnId, 'PAYMENT_CREDIT', session);
          let creditJournalId = fresh.creditJournalId;
          let utr = fresh.utr;
          if (!alreadyCredited) {
            const credited = await bankService.credit({
              toId: fresh.payeeAccount,
              amountPaise: fresh.amountPaise,
              note: `UPI from ${fresh.payerName}`,
              txnId: fresh.txnId,
              journalPurpose: 'PAYMENT_CREDIT',
              counterSystemCode: 'CLEARING',
            }, session);
            creditJournalId = credited.journal.journalId;
            utr = credited.utr || utr;
          }
          responseCode = RESPONSE_CODES.SUCCESS;
          await transitionPayment({
            paymentId: fresh._id,
            txnId: fresh.txnId,
            fromState: fresh.state,
            toState: PAYMENT_STATES.CREDITED,
            set: {
              ...(creditJournalId && { creditJournalId }),
              ...(bankRefId && { bankRefId }),
              ...(utr && { utr }),
              responseCode,
            },
            actorType: 'system',
            reason: 'Confirmed by signed bank webhook',
            meta: { eventId, bankRefId },
            session,
          });
          await transitionPayment({
            paymentId: fresh._id,
            txnId: fresh.txnId,
            fromState: PAYMENT_STATES.CREDITED,
            toState: PAYMENT_STATES.SUCCESS,
            set: { responseCode },
            actorType: 'system',
            meta: { eventId },
            session,
          });
          await Notification.create([{
            user: fresh.payee,
            actor: fresh.payer,
            type: 'payment',
            title: fresh.isMerchantPayment ? 'Payment confirmed' : 'Money received',
            body: `Server confirmed: Rs ${(fresh.amountPaise / 100).toFixed(2)} received from ${fresh.payerName} (${fresh.txnId}${fresh.rrn ? `, RRN ${fresh.rrn}` : ''})`,
            payment: fresh._id,
          }], { session });
          await SwitchTransaction.updateOne(
            { txnId: fresh.txnId },
            { $set: { state: PAYMENT_STATES.SUCCESS, responseCode, ...(bankRefId && { creditBankRefId: bankRefId }), ...(utr && { creditUtr: utr }) } },
            { session },
          );
          outcome = 'SUCCESS';
        } else {
          outcome = `NOOP_${fresh.state}`;
        }
      } else if (eventType === 'CREDIT_FAILED') {
        if ([PAYMENT_STATES.DEBITED, PAYMENT_STATES.CREDIT_PENDING].includes(fresh.state)) {
          responseCode = req.body.responseCode || RESPONSE_CODES.DEBIT_FAILED;
          await transitionPayment({
            paymentId: fresh._id,
            txnId: fresh.txnId,
            fromState: fresh.state,
            toState: PAYMENT_STATES.REVERSAL_PENDING,
            set: { responseCode, ...(bankRefId && { bankRefId }) },
            actorType: 'system',
            reason: reason || 'Beneficiary credit rejected by bank webhook',
            meta: { eventId, responseCode },
            session,
          });
          await SwitchTransaction.updateOne(
            { txnId: fresh.txnId },
            { $set: { state: PAYMENT_STATES.REVERSAL_PENDING, responseCode, reason: reason || 'Beneficiary credit rejected by bank webhook' } },
            { session },
          );
          outcome = 'REVERSAL_PENDING';
        } else {
          outcome = `NOOP_${fresh.state}`;
        }
      } else if (eventType === 'REVERSAL_CONFIRMED') {
        if (fresh.state === PAYMENT_STATES.REVERSAL_PENDING) {
          if (await hasJournalLeg(fresh.txnId, 'PAYMENT_CREDIT', session)) {
            outcome = 'ESCALATED_CREDIT_EXISTS';
            await Payment.updateOne({ _id: fresh._id }, { $set: { escalated: true } }, { session });
            await SwitchTransaction.updateOne({ txnId: fresh.txnId }, { $set: { escalated: true } }, { session });
          } else {
            const alreadyReversed = await hasJournalLeg(fresh.txnId, 'PAYMENT_REVERSAL', session);
            let reversalJournalId = fresh.reversalJournalId;
            if (!alreadyReversed) {
              const rev = await bankService.credit({
                toId: fresh.payerAccount,
                amountPaise: fresh.amountPaise,
                note: `Reversal: ${fresh.txnId}`,
                txnId: fresh.txnId,
                journalPurpose: 'PAYMENT_REVERSAL',
                counterSystemCode: 'CLEARING',
              }, session);
              reversalJournalId = rev.journal.journalId;
            }
            responseCode = RESPONSE_CODES.REVERSED;
            await transitionPayment({
              paymentId: fresh._id,
              txnId: fresh.txnId,
              fromState: PAYMENT_STATES.REVERSAL_PENDING,
              toState: PAYMENT_STATES.REVERSED,
              set: { ...(reversalJournalId && { reversalJournalId }), responseCode, escalated: false },
              actorType: 'system',
              reason: reason || 'Reversal confirmed by signed bank webhook',
              meta: { eventId },
              session,
            });
            await SwitchTransaction.updateOne(
              { txnId: fresh.txnId },
              { $set: { state: PAYMENT_STATES.REVERSED, responseCode, escalated: false, ...(bankRefId && { reversalBankRefId: bankRefId }) } },
              { session },
            );
            outcome = 'REVERSED';
          }
        } else {
          outcome = `NOOP_${fresh.state}`;
        }
      }

      await BankWebhookEvent.create([{
        eventId,
        eventType,
        txnId: fresh.txnId,
        rrn: fresh.rrn || rrn,
        bankRefId,
        responseCode,
        outcome,
      }], { session });
    });
  } catch (e) {
    if (e.code === 11000) {
      return res.json({ ok: true, duplicate: true, eventId });
    }
    throw e;
  }

  res.json({ ok: true, duplicate: false, eventId, txnId, outcome, responseCode });
});
