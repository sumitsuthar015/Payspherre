import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true });
const opts = { timestamps: true };

// Blocks in-place mutation/deletion on append-only financial collections
function makeAppendOnly(schema, label) {
  const block = function () {
    throw new Error(`${label} is append-only; create a new correcting entry instead`);
  };
  for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
    schema.pre(op, block);
  }
}

const customer = new Schema({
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
  merchantCode: String, // 4-digit MCC (e.g. 5812 restaurants, 5411 grocery)
  merchantVerified: { type: Boolean, default: false },
  referralCode: { type: String, unique: true, sparse: true, uppercase: true, trim: true },
  referredBy: { type: Schema.Types.ObjectId, ref: 'Customer' },
  referralRewardedAt: Date,
}, opts);
customer.index({ referredBy: 1 });
customer.index({ isMerchant: 1, name: 1 });
customer.index({ createdAt: -1 });
export const Customer = model('Customer', customer);

const staff = new Schema({
  username: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['employee', 'manager'], required: true },
  tokenVersion: { type: Number, default: 0 },
}, opts);
staff.index({ createdAt: -1 });
export const Staff = model('Staff', staff);

const auditLog = new Schema({
  actor: ref('Staff'),
  action: { type: String, required: true },
  entityType: { type: String, required: true },
  entityId: { type: String, required: true },
  summary: { type: String, required: true },
  details: Schema.Types.Mixed,
}, opts);
auditLog.index({ createdAt: -1 });
makeAppendOnly(auditLog, 'AuditLog');
export const AuditLog = model('AuditLog', auditLog);

const account = new Schema({
  customer: ref('Customer'),
  bankCode: { type: String, required: true },
  accountNumber: { type: String, required: true, unique: true },
  ifsc: { type: String, required: true },
  // Separate from Customer.isMerchant: a person can hold a CURRENT account too
  accountType: { type: String, enum: ['SAVINGS', 'CURRENT'], default: 'SAVINGS' },
  balancePaise: { type: Number, default: 0, min: 0 },
  status: { type: String, enum: ['active', 'frozen', 'closed'], default: 'active' },
  card: {
    number: { type: String, required: true, unique: true },
    expiry: { type: String, required: true },
    cvvHash: { type: String, required: true },
  },
}, opts);
account.index({ customer: 1, bankCode: 1 }, { unique: true }); // one account per bank
account.index({ createdAt: -1 });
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

// Per-account statement ledger (append-only, kept in sync with JournalEntry inside the same transaction)
const ledger = new Schema({
  account: ref('Account'),
  type: { type: String, enum: ['credit', 'debit'], required: true },
  amountPaise: { type: Number, required: true, min: 1 },
  balanceAfterPaise: { type: Number, required: true, min: 0 },
  note: String,
  txnId: { type: String, index: true },
  journalId: String,
}, opts);
ledger.index({ account: 1, createdAt: -1 });
ledger.index({ createdAt: -1 });
makeAppendOnly(ledger, 'Ledger');
export const Ledger = model('Ledger', ledger);

// Double-entry, append-only accounting journal. Every posting satisfies sum(debits) === sum(credits).
export const SYSTEM_ACCOUNTS = Object.freeze([
  'CLEARING',
  'SWITCH_SETTLEMENT',
  'DEPOSIT_POOL',
  'BILLER_POOL',
  'CASHBACK_POOL',
  'GIFT_CARD_POOL',
  'COMPENSATION_POOL',
  'FD_POOL',
  'ADJUSTMENT_POOL',
]);

export const JOURNAL_PURPOSES = Object.freeze([
  'PAYMENT_DEBIT',
  'PAYMENT_CREDIT',
  'PAYMENT_REVERSAL',
  'SELF_TRANSFER',
  'BANK_TRANSFER',
  'BILL_PAYMENT',
  'DEPOSIT',
  'CASHBACK',
  'GIFT_CARD_BUY',
  'GIFT_CARD_REDEEM',
  'FD_OPEN',
  'FD_CLOSE',
  'REFUND',
  'COMPENSATION',
  'ADJUSTMENT',
]);

const journalLine = new Schema({
  accountKind: { type: String, enum: ['customer', 'system'], required: true },
  accountId: { type: Schema.Types.ObjectId, ref: 'Account' },
  systemCode: { type: String, enum: SYSTEM_ACCOUNTS },
  side: { type: String, enum: ['debit', 'credit'], required: true },
  amountPaise: { type: Number, required: true, min: 1 },
}, { _id: false });

const journalEntry = new Schema({
  journalId: { type: String, required: true, unique: true, immutable: true },
  txnId: { type: String, required: true, immutable: true },
  bankCode: { type: String, immutable: true }, // SAHY | KONK | NILA (scoped per bank ledger)
  purpose: { type: String, enum: JOURNAL_PURPOSES, required: true, immutable: true },
  note: { type: String, maxlength: 200, immutable: true },
  lines: { type: [journalLine], required: true, immutable: true },
}, opts);

journalEntry.pre('validate', function () {
  if (!Array.isArray(this.lines) || this.lines.length < 2) {
    throw new Error('JournalEntry requires at least two lines');
  }
  let debit = 0;
  let credit = 0;
  for (const line of this.lines) {
    if (!Number.isSafeInteger(line.amountPaise) || line.amountPaise <= 0) {
      throw new Error('JournalEntry line amountPaise must be a positive safe integer');
    }
    if (line.accountKind === 'customer' && !line.accountId) {
      throw new Error('Customer journal line requires accountId');
    }
    if (line.accountKind === 'system' && !line.systemCode) {
      throw new Error('System journal line requires systemCode');
    }
    if (line.side === 'debit') debit += line.amountPaise;
    else if (line.side === 'credit') credit += line.amountPaise;
    else throw new Error('Invalid journal line side');
  }
  if (debit !== credit) {
    throw new Error(`Unbalanced journal entry: debits (${debit}) !== credits (${credit})`);
  }
});

// Database-level guarantee: single-shot payment legs can never be posted twice for the same txnId
journalEntry.index(
  { txnId: 1, purpose: 1 },
  {
    unique: true,
    partialFilterExpression: {
      purpose: {
        $in: ['PAYMENT_DEBIT', 'PAYMENT_CREDIT', 'PAYMENT_REVERSAL', 'SELF_TRANSFER', 'BANK_TRANSFER', 'BILL_PAYMENT'],
      },
    },
  },
);
journalEntry.index({ txnId: 1, createdAt: 1 });
journalEntry.index({ bankCode: 1, createdAt: -1 });
journalEntry.index({ 'lines.accountId': 1, createdAt: -1 });
journalEntry.index({ createdAt: -1 });
makeAppendOnly(journalEntry, 'JournalEntry');
export const JournalEntry = model('JournalEntry', journalEntry);

const depositRequest = new Schema({
  account: ref('Account'),
  amountPaise: { type: Number, required: true },
  requestedBy: ref('Staff'),
  decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
}, opts);
depositRequest.index({ status: 1, createdAt: -1 });
depositRequest.index({ createdAt: -1 });
export const DepositRequest = model('DepositRequest', depositRequest);

const upiProfile = new Schema({
  customer: { ...ref('Customer'), unique: true },
  upiId: { type: String, required: true, unique: true, lowercase: true, trim: true },
  aliases: { type: [String], default: [] },
  phoneMapperEnabled: { type: Boolean, default: true },
  links: [{ account: ref('Account'), pinHash: { type: String, required: true } }],
}, opts);
upiProfile.index({ aliases: 1 }, { unique: true, partialFilterExpression: { aliases: { $type: 'string' } } });
export const UpiProfile = model('UpiProfile', upiProfile);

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
  txnId: { type: String, unique: true, sparse: true },
  switchRefId: String,
  remitterBankCode: String,
  beneficiaryBankCode: String,
  rrn: { type: String, unique: true, sparse: true }, // 12-digit Retrieval Reference Number
  utr: String, // 16-char settlement Unique Transaction Reference
  bankRefId: String,
  responseCode: { type: String, default: '91' }, // '00' OK, '91' PENDING, 'U30' fail, 'RB' reversed
  idempotencyKey: String,
  payer: ref('Customer'),
  payee: { type: Schema.Types.ObjectId, ref: 'Customer' }, // empty for bill payments
  payerAccount: { type: Schema.Types.ObjectId, ref: 'Account' },
  payeeAccount: { type: Schema.Types.ObjectId, ref: 'Account' },
  payerName: String,
  payeeName: String,
  payeeUpi: String,
  payerUpi: String,
  isMerchantPayment: { type: Boolean, default: false },
  mcc: String,
  qrRef: String,
  amountPaise: { type: Number, required: true },
  refundedPaise: { type: Number, default: 0, min: 0 },
  note: String,
  state: {
    type: String,
    enum: ['INITIATED', 'DEBITED', 'CREDITED', 'SUCCESS', 'FAILED', 'CREDIT_PENDING', 'REVERSAL_PENDING', 'REVERSED'],
    default: 'INITIATED',
  },
  // Summary status kept in sync with `state` for existing views & filters
  status: { type: String, enum: ['success', 'failed', 'pending', 'reversed'], required: true },
  reason: String,
  requestId: { type: String, required: true },
  self: Boolean, // transfer between the user's own accounts
  rewardPaise: Number, // set once the scratch card is opened (cash amount, or 0 for gift card reward)
  rewardType: { type: String, enum: ['cash', 'gift_card'] },
  rewardGiftCard: { type: Schema.Types.ObjectId, ref: 'GiftCard' },
  debitJournalId: String,
  creditJournalId: String,
  reversalJournalId: String,
  creditAttempts: { type: Number, default: 0 },
  reversalAttempts: { type: Number, default: 0 },
  reversalDueAt: Date,
  compensationPaidPaise: { type: Number, default: 0, min: 0 },
  escalated: { type: Boolean, default: false },
  riskFlags: { type: [String], default: [] },
  riskScore: { type: Number, default: 0 },
  lockedUntil: Date,
}, opts);
payment.index({ payer: 1, requestId: 1 }, { unique: true }); // a repeated click never pays twice
payment.index({ state: 1, updatedAt: 1 });
payment.index({ state: 1, createdAt: -1 });
payment.index({ escalated: 1, createdAt: -1 });
payment.index({ createdAt: -1 });
payment.index({ payer: 1, state: 1, createdAt: -1 });
payment.index({ payer: 1, createdAt: -1 });
payment.index({ payee: 1, status: 1, createdAt: -1 });
payment.index({ payer: 1, payee: 1, createdAt: -1 });
export const Payment = model('Payment', payment);

// Append-only timeline of every state change for a payment
const paymentEvent = new Schema({
  payment: ref('Payment'),
  txnId: { type: String, required: true, immutable: true },
  fromState: { type: String, default: null, immutable: true },
  toState: { type: String, required: true, immutable: true },
  actorType: { type: String, enum: ['system', 'customer', 'staff', 'reconciler', 'simulator'], default: 'system', immutable: true },
  actorId: { type: String, immutable: true },
  reason: { type: String, maxlength: 200, immutable: true },
  meta: { type: Schema.Types.Mixed, immutable: true },
}, opts);
paymentEvent.index({ txnId: 1, createdAt: 1 });
paymentEvent.index({ payment: 1, createdAt: 1 });
makeAppendOnly(paymentEvent, 'PaymentEvent');
export const PaymentEvent = model('PaymentEvent', paymentEvent);

const giftCard = new Schema({
  code: { type: String, required: true, unique: true, uppercase: true, trim: true },
  brand: { type: String, required: true },
  brandName: { type: String, required: true },
  amountPaise: { type: Number, required: true, min: 10_000, max: 1_000_000 },
  sender: ref('Customer'),
  recipient: { type: Schema.Types.ObjectId, ref: 'Customer' },
  senderAccount: { type: Schema.Types.ObjectId, ref: 'Account' },
  source: { type: String, enum: ['chat', 'reward'], default: 'chat' },
  note: { type: String, maxlength: 80, default: '' },
  status: { type: String, enum: ['active', 'redeemed', 'expired'], default: 'active' },
  message: { type: Schema.Types.ObjectId, ref: 'Message' },
  buyTxnId: { type: String, required: true },
  redeemTxnId: String,
  requestId: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  redeemedAt: Date,
}, opts);
giftCard.index({ sender: 1, requestId: 1 }, { unique: true });
giftCard.index({ sender: 1, recipient: 1, createdAt: -1 });
giftCard.index({ recipient: 1, status: 1, createdAt: -1 });
export const GiftCard = model('GiftCard', giftCard);

const message = new Schema({
  from: ref('Customer'),
  to: ref('Customer'),
  type: { type: String, enum: ['text', 'gift_card'], default: 'text' },
  text: { type: String, maxlength: 300, default: '' },
  giftCard: { type: Schema.Types.ObjectId, ref: 'GiftCard' },
}, opts);
message.index({ from: 1, to: 1, createdAt: -1 });
message.index({ to: 1, createdAt: -1 });
export const Message = model('Message', message);

const moneyRequest = new Schema({
  from: ref('Customer'),
  to: ref('Customer'),
  amountPaise: { type: Number, required: true },
  note: { type: String, maxlength: 80, default: '' },
  splitGroup: String,
  status: { type: String, enum: ['pending', 'accepted', 'declined', 'cancelled'], default: 'pending' },
}, opts);
moneyRequest.index({ to: 1, status: 1, createdAt: -1 });
moneyRequest.index({ from: 1, status: 1, createdAt: -1 });
export const MoneyRequest = model('MoneyRequest', moneyRequest);

const notification = new Schema({
  user: ref('Customer'),
  actor: ref('Customer'),
  type: { type: String, enum: ['payment', 'request', 'request_update', 'message', 'gift_card', 'gift_card_redeemed', 'autopay', 'autopay_failed', 'scheduled', 'scheduled_failed', 'reward', 'dispute', 'refund', 'security'], required: true },
  title: { type: String, required: true },
  body: { type: String, required: true },
  request: { type: Schema.Types.ObjectId, ref: 'MoneyRequest' },
  payment: { type: Schema.Types.ObjectId, ref: 'Payment' },
  message: { type: Schema.Types.ObjectId, ref: 'Message' },
  readAt: Date,
}, opts);
notification.index({ user: 1, createdAt: -1 });
export const Notification = model('Notification', notification);

// Summary record of every scheduled or manual reconciliation run
const reconciliationRun = new Schema({
  runId: { type: String, required: true, unique: true },
  runAt: { type: Date, required: true },
  checkedCount: { type: Number, default: 0 },
  creditedCount: { type: Number, default: 0 },
  pendingCount: { type: Number, default: 0 },
  reversedCount: { type: Number, default: 0 },
  escalatedCount: { type: Number, default: 0 },
  compensationCount: { type: Number, default: 0 },
  compensationPaise: { type: Number, default: 0 },
  ledgerBalanced: { type: Boolean, default: true },
  totalDebitPaise: { type: Number, default: 0 },
  totalCreditPaise: { type: Number, default: 0 },
  mismatchCount: { type: Number, default: 0 },
  switchMismatchCount: { type: Number, default: 0 },
  mismatches: { type: [Schema.Types.Mixed], default: [] },
  perBank: { type: Schema.Types.Mixed },
  durationMs: { type: Number, default: 0 },
}, opts);
reconciliationRun.index({ createdAt: -1 });
export const ReconciliationRun = model('ReconciliationRun', reconciliationRun);

// Server-issued STATIC and DYNAMIC UPI QR codes (signed via HMAC-SHA256)
const qrCode = new Schema({
  tr: { type: String, required: true, unique: true },
  payee: ref('Customer'),
  upiId: { type: String, required: true },
  account: ref('Account'),
  mode: { type: String, enum: ['STATIC', 'DYNAMIC'], required: true },
  amountPaise: { type: Number, min: 100 }, // optional; locked when present
  expiresAt: Date, // null/undefined for STATIC; required for DYNAMIC
  usedAt: Date,
  usedByTxnId: String,
  status: { type: String, enum: ['ACTIVE', 'USED', 'EXPIRED', 'REVOKED'], default: 'ACTIVE' },
  signature: { type: String, required: true },
}, opts);
qrCode.index({ payee: 1, createdAt: -1 });
qrCode.index({ status: 1, expiresAt: 1 });
export const QrCode = model('QrCode', qrCode);

// Customer-maintained blocklist to prevent accidental repeat payments or collect requests
const blockedPayee = new Schema({
  owner: ref('Customer'),
  blockedCustomer: ref('Customer'),
  upiId: { type: String, required: true },
  reason: { type: String, maxlength: 160, default: '' },
}, opts);
blockedPayee.index({ owner: 1, blockedCustomer: 1 }, { unique: true });
blockedPayee.index({ owner: 1, createdAt: -1 });
blockedPayee.index({ owner: 1, upiId: 1 });
export const BlockedPayee = model('BlockedPayee', blockedPayee);

// Disputes, wrong-recipient return requests, fraud reports, and complaint tickets
const dispute = new Schema({
  ticketId: { type: String, required: true, unique: true },
  payment: ref('Payment'),
  txnId: { type: String, required: true },
  raisedBy: ref('Customer'),
  counterparty: { type: Schema.Types.ObjectId, ref: 'Customer' },
  type: { type: String, enum: ['WRONG_RECIPIENT', 'FRAUD', 'COMPLAINT'], required: true },
  reason: { type: String, required: true, maxlength: 400 },
  amountPaise: { type: Number, required: true, min: 1 },
  status: {
    type: String,
    enum: ['OPEN', 'AWAITING_CONSENT', 'UNDER_REVIEW', 'RETURNED', 'REJECTED', 'RESOLVED'],
    default: 'OPEN',
  },
  recipientConsent: { type: String, enum: ['PENDING', 'APPROVED', 'DECLINED'], default: 'PENDING' },
  returnTxnId: String,
  resolutionNote: { type: String, maxlength: 300 },
  resolvedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
  resolvedAt: Date,
}, opts);
dispute.index({ raisedBy: 1, createdAt: -1 });
dispute.index({ counterparty: 1, status: 1, createdAt: -1 });
dispute.index({ status: 1, createdAt: -1 });
dispute.index({ createdAt: -1 });
dispute.index({ txnId: 1 });
export const Dispute = model('Dispute', dispute);

// Idempotent full or partial merchant refunds (capped strictly by original payment amountPaise)
const refund = new Schema({
  refundId: { type: String, required: true, unique: true },
  payment: ref('Payment'),
  txnId: { type: String, required: true },
  merchant: ref('Customer'),
  customer: ref('Customer'),
  amountPaise: { type: Number, required: true, min: 1 },
  reason: { type: String, maxlength: 200, default: 'Merchant refund' },
  idempotencyKey: { type: String, required: true },
  journalId: { type: String, required: true },
  status: { type: String, enum: ['SUCCESS'], default: 'SUCCESS' },
}, opts);
refund.index({ merchant: 1, idempotencyKey: 1 }, { unique: true });
refund.index({ merchant: 1, createdAt: -1 });
refund.index({ customer: 1, createdAt: -1 });
refund.index({ txnId: 1, createdAt: -1 });
export const Refund = model('Refund', refund);

// Maker-checker manual ledger adjustments (reason + second manager approver required)
const adjustmentRequest = new Schema({
  adjustmentId: { type: String, required: true, unique: true },
  account: ref('Account'),
  direction: { type: String, enum: ['credit', 'debit'], required: true },
  amountPaise: { type: Number, required: true, min: 1 },
  reason: { type: String, required: true, minlength: 5, maxlength: 300 },
  requestedBy: ref('Staff'),
  decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
  decisionNote: { type: String, maxlength: 300 },
  journalId: String,
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  decidedAt: Date,
}, opts);
adjustmentRequest.index({ status: 1, createdAt: -1 });
adjustmentRequest.index({ createdAt: -1 });
export const AdjustmentRequest = model('AdjustmentRequest', adjustmentRequest);

// Replay-protection log for signed async bank/PSP webhooks
const bankWebhookEvent = new Schema({
  eventId: { type: String, required: true, unique: true },
  eventType: { type: String, enum: ['CREDIT_CONFIRMED', 'CREDIT_FAILED', 'REVERSAL_CONFIRMED'], required: true },
  txnId: { type: String, required: true },
  rrn: String,
  bankRefId: String,
  responseCode: String,
  outcome: { type: String, required: true },
}, opts);
bankWebhookEvent.index({ txnId: 1, createdAt: -1 });
export const BankWebhookEvent = model('BankWebhookEvent', bankWebhookEvent);

// Authoritative Demo NPCI Switch transaction tracker (never holds or edits bank balances)
const switchTransaction = new Schema({
  switchRefId: { type: String, required: true, unique: true },
  txnId: { type: String, required: true, unique: true },
  rrn: { type: String, required: true },
  idempotencyKey: { type: String, required: true },
  payerId: ref('Customer'),
  payeeId: { type: Schema.Types.ObjectId, ref: 'Customer' },
  payerUpi: String,
  payeeUpi: String,
  remitterBankCode: { type: String, required: true },
  beneficiaryBankCode: { type: String, required: true },
  amountPaise: { type: Number, required: true, min: 1 },
  isMerchantPayment: { type: Boolean, default: false },
  state: {
    type: String,
    enum: ['INITIATED', 'DEBITED', 'CREDITED', 'SUCCESS', 'FAILED', 'CREDIT_PENDING', 'REVERSAL_PENDING', 'REVERSED'],
    default: 'INITIATED',
  },
  responseCode: { type: String, default: '91' },
  reason: String,
  debitBankRefId: String,
  creditBankRefId: String,
  reversalBankRefId: String,
  debitUtr: String,
  creditUtr: String,
  creditAttempts: { type: Number, default: 0 },
  reversalAttempts: { type: Number, default: 0 },
  reversalDueAt: Date,
  compensationPaidPaise: { type: Number, default: 0, min: 0 },
  escalated: { type: Boolean, default: false },
  lockedUntil: Date,
}, opts);
switchTransaction.index({ payerId: 1, idempotencyKey: 1 }, { unique: true });
switchTransaction.index({ state: 1, updatedAt: 1 });
switchTransaction.index({ createdAt: -1 });
switchTransaction.index({ remitterBankCode: 1, beneficiaryBankCode: 1, state: 1 });
export const SwitchTransaction = model('SwitchTransaction', switchTransaction);

// Append-only hop-by-hop signed service message log (PSP <-> Switch <-> Banks); PINs are never stored
const serviceMessageLog = new Schema({
  msgId: { type: String, required: true, unique: true, immutable: true },
  msgType: { type: String, required: true, immutable: true },
  source: { type: String, required: true, immutable: true },
  target: { type: String, required: true, immutable: true },
  txnId: { type: String, required: true, immutable: true },
  rrn: { type: String, immutable: true },
  responseCode: { type: String, immutable: true },
  status: { type: String, immutable: true },
  verified: { type: Boolean, default: true, immutable: true },
  latencyMs: { type: Number, default: 0, immutable: true },
  summary: { type: String, maxlength: 240, immutable: true },
  meta: { type: Schema.Types.Mixed, immutable: true },
}, opts);
serviceMessageLog.index({ txnId: 1, createdAt: 1 });
makeAppendOnly(serviceMessageLog, 'ServiceMessageLog');
export const ServiceMessageLog = model('ServiceMessageLog', serviceMessageLog);

// Self-service account unfreeze requests (OTP-verified by customer, approved/rejected by bank manager)
const unfreezeRequest = new Schema({
  requestId: { type: String, required: true, unique: true },
  customer: ref('Customer'),
  account: ref('Account'),
  reason: { type: String, required: true, minlength: 5, maxlength: 300 },
  otpVerifiedAt: { type: Date, required: true },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
  decisionNote: { type: String, maxlength: 300 },
  decidedAt: Date,
}, opts);
unfreezeRequest.index({ status: 1, createdAt: -1 });
unfreezeRequest.index({ customer: 1, createdAt: -1 });
unfreezeRequest.index({ account: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
export const UnfreezeRequest = model('UnfreezeRequest', unfreezeRequest);
