import mongoose from 'mongoose';
import { Mandate, ScheduledPayment, UpiProfile, Payment, Notification } from '../models/index.js';
import { HttpError } from '../middleware/auth.js';
import * as bankService from './bankService.js';
import { recordPaymentEvent } from './ledger.js';
import { PAYMENT_STATES, newTxnId } from '../utils/paymentStates.js';
import { assertDailyLimit } from '../routes/pay.js';
import { nextMandateDate, mandatePeriod } from '../utils/schedule.js';

async function runOne(id, now) {
  let failedMandate;
  let failure;
  try {
    await mongoose.connection.transaction(async (session) => {
      const current = await Mandate.findOne({ _id: id, status: 'active', nextRunAt: { $lte: now } }).session(session);
      if (!current) return;
      const dueAt = current.nextRunAt;
      failedMandate = current;
      const reserved = await Mandate.findOneAndUpdate(
        { _id: id, status: 'active', nextRunAt: dueAt },
        { $set: { nextRunAt: nextMandateDate(now, current.dayOfMonth) } },
        { session, returnDocument: 'after' },
      );
      if (!reserved) return;

      const payerProfile = await UpiProfile.findOne({ customer: current.owner }).session(session);
      const payeeProfile = await UpiProfile.findOne({ customer: current.payee }).session(session);
      const payeeAccountId = payeeProfile?.links[0]?.account;
      if (!payerProfile?.links.some((link) => String(link.account) === String(current.account))) throw new HttpError(409, 'The mandate account is no longer linked');
      if (!payeeAccountId) throw new HttpError(409, 'The recipient has no linked account');

      const period = mandatePeriod(dueAt);
      const requestId = `mandate:${current.id}:${period}`;
      await assertDailyLimit(current.owner, current.amountPaise, session);
      const payerName = (await bankService.getCustomer(current.owner))?.name || 'PaySphere user';
      const txnId = newTxnId();
      const { journal } = await bankService.transfer({
        fromId: current.account, toId: payeeAccountId, customerId: current.owner, amountPaise: current.amountPaise,
        fromNote: `AutoPay: ${current.note}`, toNote: `AutoPay from ${payerName}`,
        txnId, journalPurpose: 'BANK_TRANSFER',
      }, session);
      const [payment] = await Payment.create([{
        txnId, idempotencyKey: requestId, payerAccount: current.account, payeeAccount: payeeAccountId,
        payer: current.owner, payee: current.payee, payerName,
        payeeName: current.payeeName, payerUpi: payerProfile.upiId, payeeUpi: current.payeeUpi,
        amountPaise: current.amountPaise, note: `AutoPay: ${current.note}`, state: PAYMENT_STATES.SUCCESS, status: 'success', requestId,
        debitJournalId: journal.journalId, creditJournalId: journal.journalId,
      }], { session, ordered: true });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'reconciler', session });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.SUCCESS, actorType: 'reconciler', reason: 'AutoPay executed', session });
      await Notification.create([{
        user: current.owner, actor: current.owner, type: 'autopay', title: 'AutoPay completed', body: `${current.note} payment sent to ${current.payeeName}`, payment: payment.id,
      }, {
        user: current.payee, actor: current.owner, type: 'payment', title: 'Money received', body: `AutoPay payment received from ${payerName}`, payment: payment.id,
      }], { session, ordered: true });
    });
  } catch (error) {
    if (!error.status || !failedMandate) throw error;
    failure = error;
  }

  if (failure) {
    const dueAt = failedMandate.nextRunAt;
    await mongoose.connection.transaction(async (session) => {
      const reserved = await Mandate.findOneAndUpdate(
        { _id: id, status: 'active', nextRunAt: dueAt },
        { $set: { nextRunAt: nextMandateDate(new Date(), failedMandate.dayOfMonth) } },
        { session, returnDocument: 'after' },
      );
      if (!reserved) return;
      const period = mandatePeriod(dueAt);
      const txnId = newTxnId();
      const requestId = `mandate:${failedMandate.id}:${period}`;
      const [payment] = await Payment.create([{
        txnId, idempotencyKey: requestId, payerAccount: failedMandate.account,
        payer: failedMandate.owner, payee: failedMandate.payee, payerName: (await bankService.getCustomer(failedMandate.owner))?.name,
        payeeName: failedMandate.payeeName, payeeUpi: failedMandate.payeeUpi, amountPaise: failedMandate.amountPaise,
        note: `AutoPay: ${failedMandate.note}`, state: PAYMENT_STATES.FAILED, status: 'failed', reason: failure.message,
        requestId,
      }], { session });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'reconciler', session });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.FAILED, actorType: 'reconciler', reason: failure.message, session });
      await Notification.create([{
        user: failedMandate.owner, actor: failedMandate.owner, type: 'autopay_failed', title: 'AutoPay could not be completed',
        body: `${failedMandate.note}: ${failure.message}`, payment: payment.id,
      }], { session });
    });
  }
}

async function runScheduledOne(id, now) {
  let failedPayment;
  let failure;
  try {
    await mongoose.connection.transaction(async (session) => {
      const current = await ScheduledPayment.findOne({ _id: id, status: 'pending', runAt: { $lte: now } }).session(session);
      if (!current) return;
      failedPayment = current;
      const reserved = await ScheduledPayment.findOneAndUpdate(
        { _id: id, status: 'pending', runAt: current.runAt }, { $set: { status: 'completed' } }, { session, returnDocument: 'after' },
      );
      if (!reserved) return;
      const payerProfile = await UpiProfile.findOne({ customer: current.payer }).session(session);
      const payeeProfile = await UpiProfile.findOne({ customer: current.payee }).session(session);
      if (!payerProfile?.links.some((link) => String(link.account) === String(current.account))) throw new HttpError(409, 'The scheduled payment account is no longer linked');
      if (!payeeProfile?.links[0]?.account) throw new HttpError(409, 'The recipient has no linked account');

      await assertDailyLimit(current.payer, current.amountPaise, session);

      const payerName = (await bankService.getCustomer(current.payer))?.name || 'PaySphere user';
      const txnId = newTxnId();
      const requestId = `scheduled:${current.id}`;
      const { journal } = await bankService.transfer({
        fromId: current.account, toId: payeeProfile.links[0].account, customerId: current.payer, amountPaise: current.amountPaise,
        fromNote: `Scheduled payment to ${current.payeeName}`, toNote: `Scheduled payment from ${payerName}`,
        txnId, journalPurpose: 'BANK_TRANSFER',
      }, session);
      const [payment] = await Payment.create([{
        txnId, idempotencyKey: requestId, payerAccount: current.account, payeeAccount: payeeProfile.links[0].account,
        payer: current.payer, payee: current.payee, payerName, payeeName: current.payeeName,
        payerUpi: payerProfile.upiId, payeeUpi: current.payeeUpi, amountPaise: current.amountPaise,
        note: current.note, state: PAYMENT_STATES.SUCCESS, status: 'success', requestId,
        debitJournalId: journal.journalId, creditJournalId: journal.journalId,
      }], { session });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'reconciler', session });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.SUCCESS, actorType: 'reconciler', reason: 'Scheduled payment executed', session });
      await Notification.create([{
        user: current.payer, actor: current.payer, type: 'scheduled', title: 'Scheduled payment sent', body: `Payment sent to ${current.payeeName}`, payment: payment.id,
      }, {
        user: current.payee, actor: current.payer, type: 'payment', title: 'Money received', body: `Scheduled payment received from ${payerName}`, payment: payment.id,
      }], { session, ordered: true });
    });
  } catch (error) {
    if (!error.status || !failedPayment) throw error;
    failure = error;
  }

  if (failure) {
    await mongoose.connection.transaction(async (session) => {
      const updated = await ScheduledPayment.findOneAndUpdate(
        { _id: id, payer: failedPayment.payer, status: 'pending', runAt: failedPayment.runAt },
        { $set: { status: 'failed', reason: failure.message } }, { session, returnDocument: 'after' },
      );
      if (!updated) return;
      const payer = await bankService.getCustomer(failedPayment.payer);
      const txnId = newTxnId();
      const requestId = `scheduled:${failedPayment.id}`;
      const [payment] = await Payment.create([{
        txnId, idempotencyKey: requestId, payerAccount: failedPayment.account,
        payer: failedPayment.payer, payee: failedPayment.payee, payerName: payer?.name, payeeName: failedPayment.payeeName,
        payeeUpi: failedPayment.payeeUpi, amountPaise: failedPayment.amountPaise, note: failedPayment.note,
        state: PAYMENT_STATES.FAILED, status: 'failed', reason: failure.message, requestId,
      }], { session });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: null, toState: PAYMENT_STATES.INITIATED, actorType: 'reconciler', session });
      await recordPaymentEvent({ payment: payment._id, txnId, fromState: PAYMENT_STATES.INITIATED, toState: PAYMENT_STATES.FAILED, actorType: 'reconciler', reason: failure.message, session });
      await Notification.create([{
        user: failedPayment.payer, actor: failedPayment.payer, type: 'scheduled_failed', title: 'Scheduled payment failed',
        body: `${failedPayment.payeeName}: ${failure.message}`, payment: payment.id,
      }], { session });
    });
  }
}

export async function runDueMandates() {
  const now = new Date();
  const due = await Mandate.find({ status: 'active', nextRunAt: { $lte: now } }).sort({ nextRunAt: 1 }).select('_id').limit(100);
  for (const item of due) {
    try { await runOne(item.id, now); }
    catch (error) { console.error(`Mandate ${item.id} failed:`, error.message); }
  }
  const scheduled = await ScheduledPayment.find({ status: 'pending', runAt: { $lte: now } }).sort({ runAt: 1 }).select('_id').limit(100);
  for (const item of scheduled) {
    try { await runScheduledOne(item.id, now); }
    catch (error) { console.error(`Scheduled payment ${item.id} failed:`, error.message); }
  }
}
