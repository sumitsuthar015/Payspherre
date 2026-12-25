import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Staff, Customer, Account, Ledger, DepositRequest, Payment, AuditLog, UnfreezeRequest, Notification } from '../models/index.js';
import { sign, allow, str, HttpError, invalidateTokenVersion } from '../middleware/auth.js';
import { loginLimit } from '../middleware/rateLimit.js';
import { isValidPaise, parseDob, isAdult } from '../utils/lib.js';
import { invalidateCache } from '../utils/cache.js';
import { invalidateUserContainer } from '../services/containers.js';
import { invalidateVpaCache } from '../services/switch/npciSwitch.js';
import { parsePagination, setPaginationHeaders } from '../utils/pagination.js';
import * as bankService from '../services/bankService.js';

export const admin = Router();

async function audit(actor, action, entityType, entityId, summary, details, session) {
  const row = new AuditLog({ actor, action, entityType, entityId: String(entityId), summary, details });
  if (session) await row.save({ session });
  else await row.save();
}

admin.post('/login', loginLimit, async (req, res) => {
  const s = await Staff.findOne({ username: str(req.body.username, 'username') });
  if (!s || !(await bcrypt.compare(str(req.body.password, 'password'), s.passwordHash)))
    throw new HttpError(401, 'Wrong username or password');
  res.json({ id: s.id, token: sign(s.id, s.role, s.tokenVersion), role: s.role });
});

admin.post('/logout-all', allow('employee', 'manager'), async (req, res) => {
  await Staff.updateOne({ _id: req.user.id }, { $inc: { tokenVersion: 1 } });
  invalidateTokenVersion(req.user.role, req.user.id);
  res.json({ ok: true });
});

async function loadAdminCustomers() {
  const [customers, counts] = await Promise.all([
    Customer.find().select('name mobile email dob createdAt isMerchant merchantCategory merchantDescription').sort({ createdAt: -1 }).limit(500).lean(),
    Account.aggregate([{ $group: { _id: '$customer', count: { $sum: 1 } } }]),
  ]);
  const byId = new Map(counts.map((x) => [String(x._id), x.count]));
  return customers.map((c) => {
    const id = String(c._id);
    return {
      id,
      name: c.name,
      mobile: c.mobile,
      email: c.email || '',
      dob: c.dob ? new Date(c.dob).toISOString().slice(0, 10) : '',
      createdAt: c.createdAt,
      isMerchant: Boolean(c.isMerchant),
      merchantCategory: c.merchantCategory || '',
      merchantDescription: c.merchantDescription || '',
      accountCount: byId.get(id) || 0,
    };
  });
}

// Single round-trip bootstrap for the staff dashboard (1 auth lookup instead of 3)
admin.get('/bootstrap', allow('employee', 'manager'), async (_req, res) => {
  const [accounts, deposits, customers] = await Promise.all([
    Account.find().select('-card').sort({ createdAt: -1 }).limit(500).populate('customer', 'name mobile').lean(),
    DepositRequest.find().sort({ createdAt: -1 }).limit(200).populate('account', 'accountNumber bankCode').lean(),
    loadAdminCustomers(),
  ]);
  res.json({ accounts, deposits, customers });
});

admin.get('/accounts', allow('employee', 'manager'), async (req, res) => {
  res.json(await Account.find().select('-card').sort({ createdAt: -1 }).limit(500).populate('customer', 'name mobile').lean());
});

admin.get('/accounts/:id/statement', allow('employee', 'manager'), async (req, res) => {
  res.json(await Ledger.find({ account: req.params.id }).sort({ createdAt: -1 }).limit(200).lean());
});

admin.get('/customers', allow('employee', 'manager'), async (_req, res) => {
  res.json(await loadAdminCustomers());
});

admin.post('/customers/:id/update', allow('manager'), async (req, res) => {
  const name = str(req.body.name, 'name');
  const mobile = str(req.body.mobile, 'mobile');
  if (name.length > 80) throw new HttpError(400, 'Name is too long');
  if (!/^\d{10}$/.test(mobile)) throw new HttpError(400, 'Mobile must be 10 digits');

  const hasEmail = Object.hasOwn(req.body, 'email');
  const rawEmail = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (hasEmail && rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    throw new HttpError(400, 'Enter a valid email address');
  }

  const hasDob = Object.hasOwn(req.body, 'dob');
  const rawDob = typeof req.body.dob === 'string' ? req.body.dob.trim() : '';
  let parsedDob = null;
  if (hasDob && rawDob) {
    parsedDob = parseDob(rawDob);
    if (!parsedDob) throw new HttpError(400, 'Enter a valid date of birth');
    if (!isAdult(parsedDob)) throw new HttpError(403, 'Customer must be aged 18 or older');
  }

  const hasMerchant = Object.hasOwn(req.body, 'isMerchant');
  const nextMerchant = hasMerchant ? Boolean(req.body.isMerchant) : undefined;
  const merchantCategory = typeof req.body.merchantCategory === 'string' ? req.body.merchantCategory.trim().slice(0, 40) : '';
  const merchantDescription = typeof req.body.merchantDescription === 'string' ? req.body.merchantDescription.trim().slice(0, 120) : '';

  const updatedIds = { before: null, after: null };
  await mongoose.connection.transaction(async (session) => {
    const customer = await Customer.findById(req.params.id).session(session);
    if (!customer) throw new HttpError(404, 'Customer not found');
    const before = {
      name: customer.name,
      mobile: customer.mobile,
      email: customer.email || '',
      dob: customer.dob ? customer.dob.toISOString().slice(0, 10) : '',
      isMerchant: Boolean(customer.isMerchant),
      merchantCategory: customer.merchantCategory || '',
      merchantDescription: customer.merchantDescription || '',
    };

    const mobileChanged = before.mobile !== mobile;
    const emailChanged = hasEmail && before.email !== rawEmail;
    customer.name = name;
    customer.mobile = mobile;
    if (hasEmail) customer.email = rawEmail || undefined;
    if (hasDob) customer.dob = parsedDob || undefined;
    if (hasMerchant) {
      customer.isMerchant = nextMerchant;
      customer.merchantCategory = nextMerchant ? merchantCategory : undefined;
      customer.merchantDescription = nextMerchant ? merchantDescription : undefined;
    }
    if (mobileChanged || emailChanged) {
      customer.tokenVersion = (customer.tokenVersion ?? 0) + 1;
      if (emailChanged) customer.appPinVersion = (customer.appPinVersion ?? 0) + 1;
      invalidateTokenVersion('customer', customer.id);
    }
    invalidateVpaCache();
    await customer.save({ session });

    const after = {
      name: customer.name,
      mobile: customer.mobile,
      email: customer.email || '',
      dob: customer.dob ? customer.dob.toISOString().slice(0, 10) : '',
      isMerchant: Boolean(customer.isMerchant),
      merchantCategory: customer.merchantCategory || '',
      merchantDescription: customer.merchantDescription || '',
    };
    updatedIds.before = before;
    updatedIds.after = after;
    await audit(req.user.id, 'customer.update', 'customer', customer.id, `Updated customer ${customer.name}`, { before, after }, session);
  });
  invalidateCache('merchants');
  await Promise.all([
    invalidateUserContainer(req.params.id, { email: updatedIds.before?.email, mobile: updatedIds.before?.mobile }),
    invalidateUserContainer(req.params.id, { email: updatedIds.after?.email, mobile: updatedIds.after?.mobile }),
  ]);
  res.json({ ok: true });
});

admin.get('/audit', allow('manager'), async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
  const [total, rows] = await Promise.all([
    AuditLog.countDocuments(),
    AuditLog.find().sort({ createdAt: -1 }).skip(skip).limit(limit).populate('actor', 'username role').lean(),
  ]);
  setPaginationHeaders(res, { page, limit, total, count: rows.length });
  res.json(rows);
});

admin.get('/staff', allow('manager'), async (_req, res) => {
  res.json(await Staff.find().select('username role createdAt').sort({ createdAt: -1 }).lean());
});

admin.post('/staff', allow('manager'), async (req, res) => {
  const username = str(req.body.username, 'username');
  const password = str(req.body.password, 'password');
  const role = str(req.body.role, 'role');
  if (!/^[a-zA-Z0-9._-]{3,30}$/.test(username)) throw new HttpError(400, 'Username must be 3–30 letters, numbers or . _ -');
  if (password.length < 8) throw new HttpError(400, 'Password needs 8 or more characters');
  if (!['employee', 'manager'].includes(role)) throw new HttpError(400, 'Choose a valid staff role');
  let staff;
  const passwordHash = await bcrypt.hash(password, 10);
  await mongoose.connection.transaction(async (session) => {
    [staff] = await Staff.create([{ username, role, passwordHash }], { session });
    await audit(req.user.id, 'staff.create', 'staff', staff.id, `Created ${role} account ${username}`, { username, role }, session);
  });
  res.status(201).json({ id: staff.id, username, role });
});

admin.get('/reports/daily', allow('employee', 'manager'), async (req, res) => {
  const days = Number(req.query.days || 14);
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new HttpError(400, 'Choose 1 to 31 days');
  const DAY = 86_400_000, IST = 330 * 60_000;
  const today = new Date(Date.now() + IST); today.setUTCHours(0, 0, 0, 0);
  const start = new Date(today.getTime() - (days - 1) * DAY - IST);
  const byDate = (field = 'createdAt') => ({ $dateToString: { format: '%Y-%m-%d', date: `$${field}`, timezone: 'Asia/Kolkata' } });
  const [deposits, transactions] = await Promise.all([
    Ledger.aggregate([
      { $match: { type: 'credit', note: 'Bank deposit', createdAt: { $gte: start } } },
      { $group: { _id: byDate(), count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } },
    ]),
    Payment.aggregate([
      { $match: { createdAt: { $gte: start }, self: { $ne: true } } },
      { $group: { _id: byDate(), total: { $sum: 1 }, successful: { $sum: { $cond: [{ $eq: ['$status', 'success'] }, 1, 0] } }, failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } }, amountPaise: { $sum: { $cond: [{ $eq: ['$status', 'success'] }, '$amountPaise', 0] } } } },
    ]),
  ]);
  const depositsByDay = new Map(deposits.map((x) => [x._id, x]));
  const paymentsByDay = new Map(transactions.map((x) => [x._id, x]));
  const rows = Array.from({ length: days }, (_, i) => {
    const date = new Date(today.getTime() - (days - 1 - i) * DAY).toISOString().slice(0, 10);
    const deposit = depositsByDay.get(date), payment = paymentsByDay.get(date);
    return { date, depositCount: deposit?.count || 0, depositsPaise: deposit?.amountPaise || 0, transactionCount: payment?.total || 0, successfulCount: payment?.successful || 0, failedCount: payment?.failed || 0, transactionPaise: payment?.amountPaise || 0 };
  });
  res.json(rows);
});

// Employee asks for a deposit
admin.post('/deposits', allow('employee'), async (req, res) => {
  const { amountPaise } = req.body;
  if (!isValidPaise(amountPaise)) throw new HttpError(400, 'Invalid amount');
  const a = await Account.findOne({ accountNumber: str(req.body.accountNumber, 'accountNumber') });
  if (!a) throw new HttpError(404, 'Account not found');
  let deposit;
  await mongoose.connection.transaction(async (session) => {
    [deposit] = await DepositRequest.create([{ account: a.id, amountPaise, requestedBy: req.user.id }], { session });
    await audit(req.user.id, 'deposit.request', 'deposit', deposit.id, `Requested ${amountPaise} paise deposit`, { account: a.id, amountPaise }, session);
  });
  res.status(201).json(deposit);
});

admin.get('/deposits', allow('employee', 'manager'), async (req, res) => {
  res.json(await DepositRequest.find().sort({ createdAt: -1 }).limit(200).populate('account', 'accountNumber bankCode').lean());
});

// Manager approves: status, balance and ledger change together or not at all
admin.post('/deposits/:id/approve', allow('manager'), async (req, res) => {
  await mongoose.connection.transaction(async (session) => {
    const d = await DepositRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { status: 'approved', decidedBy: req.user.id },
      { session, returnDocument: 'after' });
    if (!d) throw new HttpError(409, 'Request is not pending');
    const { account: a, journal } = await bankService.credit({
      toId: d.account,
      amountPaise: d.amountPaise,
      note: 'Bank deposit',
      txnId: `DEP-${d.id}`,
      journalPurpose: 'DEPOSIT',
      counterSystemCode: 'DEPOSIT_POOL',
    }, session);
    await audit(req.user.id, 'deposit.approve', 'deposit', d.id, `Approved deposit of ${d.amountPaise} paise`, { account: a.id, amountPaise: d.amountPaise, journalId: journal.journalId }, session);
  });
  res.json({ ok: true });
});

admin.post('/deposits/:id/reject', allow('manager'), async (req, res) => {
  let d;
  await mongoose.connection.transaction(async (session) => {
    d = await DepositRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' }, { status: 'rejected', decidedBy: req.user.id }, { session, returnDocument: 'after' });
    if (!d) throw new HttpError(409, 'Request is not pending');
    await audit(req.user.id, 'deposit.reject', 'deposit', d.id, `Rejected deposit of ${d.amountPaise} paise`, { account: d.account, amountPaise: d.amountPaise }, session);
  });
  res.json({ ok: true });
});

admin.post('/accounts/:id/status', allow('manager'), async (req, res) => {
  const status = str(req.body.status, 'status');
  if (!['active', 'frozen'].includes(status)) throw new HttpError(400, 'Invalid status');
  let ownerId = null;
  await mongoose.connection.transaction(async (session) => {
    const a = await Account.findById(req.params.id).session(session);
    if (!a) throw new HttpError(404, 'Account not found');
    const previous = a.status;
    a.status = status;
    ownerId = String(a.customer);
    await a.save({ session });
    await audit(req.user.id, 'account.status', 'account', a.id, `Changed account status to ${status}`, { previous, status }, session);

    // Keep self-service unfreeze queue in sync when a manager reactivates the account directly
    if (status === 'active') {
      const pendingUnfreezes = await UnfreezeRequest.find({ account: a._id, status: 'pending' }).session(session);
      if (pendingUnfreezes.length) {
        const now = new Date();
        await UnfreezeRequest.updateMany(
          { _id: { $in: pendingUnfreezes.map((u) => u._id) }, status: 'pending' },
          { $set: { status: 'approved', decidedBy: req.user.id, decidedAt: now, decisionNote: 'Account unfrozen directly by manager' } },
          { session },
        );
        const last4 = a.accountNumber.slice(-4);
        await Notification.create(
          pendingUnfreezes.map((u) => ({
            user: u.customer,
            actor: u.customer,
            type: 'security',
            title: 'Account unfrozen',
            body: `Your unfreeze request ${u.requestId} for account ending ${last4} was completed.`,
          })),
          { session, ordered: true },
        );
      }
    }
  });
  await invalidateUserContainer(ownerId);
  res.json({ ok: true });
});
