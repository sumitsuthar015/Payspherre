import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true });
const opts = { timestamps: true };

export const Customer = model('Customer', new Schema({
  name: { type: String, required: true },
  mobile: { type: String, required: true, unique: true },
  email: { type: String, lowercase: true, trim: true, unique: true, sparse: true },
  passwordHash: { type: String, required: true },
  dob: Date, // date of birth: UPI is only for 18 and older
  // 4-digit app lock PIN: only a keyed hash is stored, and it is left out of normal queries
  appPinHash: { type: String, select: false },
  appPinVersion: { type: Number, default: 0 },
  tokenVersion: { type: Number, default: 0 },
  isMerchant: { type: Boolean, default: false },
  merchantCategory: String,
  merchantDescription: String,
}, opts));

export const Staff = model('Staff', new Schema({
  username: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['employee', 'manager'], required: true },
  tokenVersion: { type: Number, default: 0 },
}, opts));

const auditLog = new Schema({
  actor: ref('Staff'),
  action: { type: String, required: true },
  entityType: { type: String, required: true },
  entityId: { type: String, required: true },
  summary: { type: String, required: true },
  details: Schema.Types.Mixed,
}, opts);
auditLog.index({ createdAt: -1 });
export const AuditLog = model('AuditLog', auditLog);

const account = new Schema({
  customer: ref('Customer'),
  bankCode: { type: String, required: true },
  accountNumber: { type: String, required: true, unique: true },
  ifsc: { type: String, required: true },
  balancePaise: { type: Number, default: 0, min: 0 },
  status: { type: String, enum: ['active', 'frozen'], default: 'active' },
  card: {
    number: { type: String, required: true, unique: true },
    expiry: { type: String, required: true },
    cvvHash: { type: String, required: true },
  },
}, opts);
account.index({ customer: 1, bankCode: 1 }, { unique: true }); // one account per bank
export const Account = model('Account', account);

const fixedDeposit = new Schema({
  customer: ref('Customer'),
  account: ref('Account'),
  principalPaise: { type: Number, required: true, min: 100 },
  tenureMonths: { type: Number, required: true, enum: [3, 6, 12] },
  interestRateBps: { type: Number, required: true, default: 600 },
  maturityAt: { type: Date, required: true },
  interestPaise: { type: Number, default: 0 },
  status: { type: String, enum: ['active', 'closed'], default: 'active' },
  closedAt: Date,
}, opts);
fixedDeposit.index({ customer: 1, createdAt: -1 });
export const FixedDeposit = model('FixedDeposit', fixedDeposit);

export const Ledger = model('Ledger', new Schema({
  account: ref('Account'),
  type: { type: String, enum: ['credit', 'debit'], required: true },
  amountPaise: { type: Number, required: true },
  balanceAfterPaise: { type: Number, required: true },
  note: String,
}, opts));

export const DepositRequest = model('DepositRequest', new Schema({
  account: ref('Account'),
  amountPaise: { type: Number, required: true },
  requestedBy: ref('Staff'),
  decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
}, opts));

export const UpiProfile = model('UpiProfile', new Schema({
  customer: { ...ref('Customer'), unique: true },
  upiId: { type: String, required: true, unique: true },
  links: [{ account: ref('Account'), pinHash: { type: String, required: true } }],
}, opts));

const mandate = new Schema({
  owner: ref('Customer'),
  account: ref('Account'),
  payee: ref('Customer'),
  payeeName: { type: String, required: true },
  payeeUpi: { type: String, required: true },
  amountPaise: { type: Number, required: true },
  note: { type: String, maxlength: 80, default: 'Monthly payment' },
  dayOfMonth: { type: Number, required: true, min: 1, max: 28 },
  nextRunAt: { type: Date, required: true },
  status: { type: String, enum: ['active', 'paused', 'cancelled'], default: 'active' },
}, opts);
mandate.index({ status: 1, nextRunAt: 1 });
mandate.index({ owner: 1, createdAt: -1 });
export const Mandate = model('Mandate', mandate);

const scheduledPayment = new Schema({
  payer: ref('Customer'),
  account: ref('Account'),
  payee: ref('Customer'),
  payeeName: { type: String, required: true },
  payeeUpi: String,
  amountPaise: { type: Number, required: true },
  note: { type: String, maxlength: 80, default: '' },
  runAt: { type: Date, required: true },
  status: { type: String, enum: ['pending', 'completed', 'failed', 'cancelled'], default: 'pending' },
  reason: String,
}, opts);
scheduledPayment.index({ status: 1, runAt: 1 });
scheduledPayment.index({ payer: 1, createdAt: -1 });
export const ScheduledPayment = model('ScheduledPayment', scheduledPayment);

const payment = new Schema({
  payer: ref('Customer'),
  payee: { type: Schema.Types.ObjectId, ref: 'Customer' }, // empty for bill payments
  payerName: String,
  payeeName: String,
  payeeUpi: String,
  payerUpi: String,
  amountPaise: { type: Number, required: true },
  note: String,
  status: { type: String, enum: ['success', 'failed'], required: true },
  reason: String,
  requestId: { type: String, required: true },
  self: Boolean, // transfer between the user's own accounts
  rewardPaise: Number, // set once the scratch card is opened
}, opts);
payment.index({ payer: 1, requestId: 1 }, { unique: true }); // a repeated click never pays twice
export const Payment = model('Payment', payment);

const message = new Schema({
  from: ref('Customer'),
  to: ref('Customer'),
  text: { type: String, required: true, maxlength: 300 },
}, opts);
message.index({ from: 1, to: 1, createdAt: -1 });
export const Message = model('Message', message);

const moneyRequest = new Schema({
  from: ref('Customer'),
  to: ref('Customer'),
  amountPaise: { type: Number, required: true },
  note: { type: String, maxlength: 80, default: '' },
  splitGroup: String,
  status: { type: String, enum: ['pending', 'accepted', 'declined'], default: 'pending' },
}, opts);
moneyRequest.index({ to: 1, status: 1, createdAt: -1 });
moneyRequest.index({ from: 1, status: 1, createdAt: -1 });
export const MoneyRequest = model('MoneyRequest', moneyRequest);

const notification = new Schema({
  user: ref('Customer'),
  actor: ref('Customer'),
  type: { type: String, enum: ['payment', 'request', 'request_update', 'message', 'autopay', 'autopay_failed', 'scheduled', 'scheduled_failed', 'reward'], required: true },
  title: { type: String, required: true },
  body: { type: String, required: true },
  request: { type: Schema.Types.ObjectId, ref: 'MoneyRequest' },
  payment: { type: Schema.Types.ObjectId, ref: 'Payment' },
  message: { type: Schema.Types.ObjectId, ref: 'Message' },
  readAt: Date,
}, opts);
notification.index({ user: 1, createdAt: -1 });
export const Notification = model('Notification', notification);
