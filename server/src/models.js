import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true });
const opts = { timestamps: true };

export const Customer = model('Customer', new Schema({
  name: { type: String, required: true },
  mobile: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
}, opts));

export const Staff = model('Staff', new Schema({
  username: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['employee', 'manager'], required: true },
}, opts));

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
