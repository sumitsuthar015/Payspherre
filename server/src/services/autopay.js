import mongoose from 'mongoose';
import { Mandate, ScheduledPayment, UpiProfile, Payment, Notification } from '../models/index.js';
import { HttpError } from '../middleware/auth.js';
import * as bankService from './bankService.js';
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
        { session, new: true },
      );
      if (!reserved) return;

      const payerProfile = await UpiProfile.findOne({ customer: current.owner }).session(session);
      const payeeProfile = await UpiProfile.findOne({ customer: current.payee }).session(session);
      const payeeAccountId = payeeProfile?.links[0]?.account;
      if (!payerProfile?.links.some((link) => String(link.account) === String(current.account))) throw new HttpError(409, 'The mandate account is no longer linked');
      if (!payeeAccountId) throw new HttpError(409, 'The recipient has no linked account');

      const period = mandatePeriod(dueAt);
      const requestId = `mandate:${current.id}:${period}`;
      const IST = 330 * 60_000;
      const midnight = new Date(Math.floor((Date.now() + IST) / 86_400_000) * 86_400_000 - IST);
      const [today] = await Payment.aggregate([
        { $match: { payer: new mongoose.Types.ObjectId(current.owner), status: 'success', self: { $ne: true }, createdAt: { $gte: midnight } } },
        { $group: { _id: null, total: { $sum: '$amountPaise' } } },
      ]).session(session);
      if ((today?.total ?? 0) + current.amountPaise > 10_000_000) throw new HttpError(409, 'Daily limit of Rs 1,00,000 exceeded');

      await bankService.transfer({
        fromId: current.account, toId: payeeAccountId, amountPaise: current.amountPaise,
        fromNote: `AutoPay: ${current.note}`, toNote: `AutoPay from ${current.payeeName}`,
      }, session);
      const [payment] = await Payment.create([{
        payer: current.owner, payee: current.payee, payerName: (await bankService.getCustomer(current.owner))?.name,
        payeeName: current.payeeName, payerUpi: payerProfile.upiId, payeeUpi: current.payeeUpi,
        amountPaise: current.amountPaise, note: `AutoPay: ${current.note}`, status: 'success', requestId,
      }], { session, ordered: true });
      await Notification.create([{
        user: current.owner, actor: current.owner, type: 'autopay', title: 'AutoPay completed', body: `${current.note} payment sent to ${current.payeeName}`, payment: payment.id,
      }, {
        user: current.payee, actor: current.owner, type: 'payment', title: 'Money received', body: `AutoPay payment received from ${(await bankService.getCustomer(current.owner))?.name}`, payment: payment.id,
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
        { session, new: true },
      );
      if (!reserved) return;
      const period = mandatePeriod(dueAt);
      const [payment] = await Payment.create([{
        payer: failedMandate.owner, payee: failedMandate.payee, payerName: (await bankService.getCustomer(failedMandate.owner))?.name,
        payeeName: failedMandate.payeeName, payeeUpi: failedMandate.payeeUpi, amountPaise: failedMandate.amountPaise,
        note: `AutoPay: ${failedMandate.note}`, status: 'failed', reason: failure.message,
        requestId: `mandate:${failedMandate.id}:${period}`,
      }], { session });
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
        { _id: id, status: 'pending', runAt: current.runAt }, { $set: { status: 'completed' } }, { session, new: true },
      );
      if (!reserved) return;
      const payerProfile = await UpiProfile.findOne({ customer: current.payer }).session(session);
      const payeeProfile = await UpiProfile.findOne({ customer: current.payee }).session(session);
      if (!payerProfile?.links.some((link) => String(link.account) === String(current.account))) throw new HttpError(409, 'The scheduled payment account is no longer linked');
      if (!payeeProfile?.links[0]?.account) throw new HttpError(409, 'The recipient has no linked account');

      const IST = 330 * 60_000;
      const midnight = new Date(Math.floor((Date.now() + IST) / 86_400_000) * 86_400_000 - IST);
      const [today] = await Payment.aggregate([
        { $match: { payer: new mongoose.Types.ObjectId(current.payer), status: 'success', self: { $ne: true }, createdAt: { $gte: midnight } } },
        { $group: { _id: null, total: { $sum: '$amountPaise' } } },
      ]).session(session);
      if ((today?.total ?? 0) + current.amountPaise > 10_000_000) throw new HttpError(409, 'Daily limit of Rs 1,00,000 exceeded');

      const payer = await bankService.getCustomer(current.payer);
      await bankService.transfer({
        fromId: current.account, toId: payeeProfile.links[0].account, amountPaise: current.amountPaise,
        fromNote: `Scheduled payment to ${current.payeeName}`, toNote: `Scheduled payment from ${payer.name}`,
      }, session);
      const [payment] = await Payment.create([{
        payer: current.payer, payee: current.payee, payerName: payer.name, payeeName: current.payeeName,
        payerUpi: payerProfile.upiId, payeeUpi: current.payeeUpi, amountPaise: current.amountPaise,
        note: current.note, status: 'success', requestId: `scheduled:${current.id}`,
      }], { session });
      await Notification.create([{
        user: current.payer, actor: current.payer, type: 'scheduled', title: 'Scheduled payment sent', body: `Payment sent to ${current.payeeName}`, payment: payment.id,
      }, {
        user: current.payee, actor: current.payer, type: 'payment', title: 'Money received', body: `Scheduled payment received from ${payer.name}`, payment: payment.id,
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
        { $set: { status: 'failed', reason: failure.message } }, { session, new: true },
      );
      if (!updated) return;
      const payer = await bankService.getCustomer(failedPayment.payer);
      const [payment] = await Payment.create([{
        payer: failedPayment.payer, payee: failedPayment.payee, payerName: payer?.name, payeeName: failedPayment.payeeName,
        payeeUpi: failedPayment.payeeUpi, amountPaise: failedPayment.amountPaise, note: failedPayment.note,
        status: 'failed', reason: failure.message, requestId: `scheduled:${failedPayment.id}`,
      }], { session });
      await Notification.create([{
        user: failedPayment.payer, actor: failedPayment.payer, type: 'scheduled_failed', title: 'Scheduled payment failed',
        body: `${failedPayment.payeeName}: ${failure.message}`, payment: payment.id,
      }], { session });
    });
  }
}

export async function runDueMandates() {
  const now = new Date();
  const due = await Mandate.find({ status: 'active', nextRunAt: { $lte: now } }).select('_id').limit(100);
  for (const item of due) await runOne(item.id, now);
  const scheduled = await ScheduledPayment.find({ status: 'pending', runAt: { $lte: now } }).select('_id').limit(100);
  for (const item of scheduled) await runScheduledOne(item.id, now);
}
