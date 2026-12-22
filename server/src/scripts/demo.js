// Adds made-up customers with accounts and history, so the screens have something to show.
// Running it again skips customers that already exist.
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { Customer, Account, Ledger, UpiProfile, Payment } from '../models/index.js';
import { newCard, newAccountNumber, ifscFor, makeUpiId, isPin } from '../utils/lib.js';

const { DEMO_PASSWORD, DEMO_PIN, MONGO_URI } = process.env;
if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run demo data script in production');
if (!DEMO_PASSWORD || DEMO_PASSWORD.length < 8) throw new Error('Set DEMO_PASSWORD (8+ characters) in .env');
if (!isPin(DEMO_PIN)) throw new Error('Set DEMO_PIN (6 digits) in .env');

const PEOPLE = [
  ['Aarav Mehta', '9000000101', 'SAHY', 25000, 'SAVINGS'],
  ['Priya Sharma', '9000000102', 'KONK', 18500, 'SAVINGS'],
  ['Neha Verma', '9000000103', 'NILA', 32000, 'SAVINGS'],
  // Kabir is a PERSON with a CURRENT account to prove accountType is separate from person/merchant
  ['Kabir Khan', '9000000104', 'SAHY', 12750, 'CURRENT'],
];
const MERCHANTS = [
  ['Chai Point', '9000000201', 'SAHY', 'Cafe', 'Tea, coffee and quick bites', '5812'],
  ['Mitra Grocers', '9000000202', 'KONK', 'Groceries', 'Everyday grocery store', '5411'],
  ['Metro Recharge', '9000000203', 'NILA', 'Travel', 'Demo transit and recharge counter', '4111'],
];
// [from, to, rupees, note, days ago]
const PAYMENTS = [[0, 1, 1450, 'Dinner split', 1], [2, 0, 800, 'Movie tickets', 3], [0, 3, 5000, 'Rent share', 5], [1, 2, 350, 'Cab', 2], [3, 0, 220, 'Snacks', 0]];

await mongoose.connect(MONGO_URI, { dbName: 'paysphere' });
const made = [];
for (const [name, mobile, bankCode, rupees, accountType] of PEOPLE) {
  const existing = await Customer.findOne({ mobile });
  if (existing) {
    if (!existing.email) { existing.email = `demo${mobile}@example.test`; await existing.save(); }
    console.log('Already there:', mobile); continue;
  }
  const card = newCard();
  const email = `demo${mobile}@example.test`;
  const customer = await Customer.create({ name, mobile, email, dob: new Date('1995-06-15T00:00:00Z'), passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10) });
  const account = await Account.create({
    customer: customer.id, bankCode, ifsc: ifscFor(bankCode), accountType, accountNumber: newAccountNumber(), balancePaise: rupees * 100,
    card: { number: card.number, expiry: card.expiry, cvvHash: await bcrypt.hash(card.cvv, 10) },
  });
  const upiId = makeUpiId(name.split(' ')[0], mobile.slice(-4));
  await UpiProfile.create({ customer: customer.id, upiId, links: [{ account: account.id, pinHash: await bcrypt.hash(DEMO_PIN, 10) }] });
  made.push({ customer, account, upiId, balance: rupees * 100 });
  console.log('Created:', name, mobile, upiId);
}

// History is only added when all four are new, so balances always add up
if (made.length === PEOPLE.length) {
  const at = (days) => new Date(Date.now() - days * 86_400_000);
  const entry = (who, type, amountPaise, note, when) => {
    who.balance += type === 'credit' ? amountPaise : -amountPaise;
    return Ledger.create({ account: who.account.id, type, amountPaise, balanceAfterPaise: who.balance, note, createdAt: when });
  };
  for (const who of made) {
    const opening = who.balance;
    who.balance = 0;
    await entry(who, 'credit', opening, 'Opening deposit', at(10));
  }
  for (const [i, [a, b, rupees, note, days]] of [...PAYMENTS].sort((x, y) => y[4] - x[4]).entries()) {
    const from = made[a], to = made[b], amountPaise = rupees * 100, when = at(days);
    await entry(from, 'debit', amountPaise, `UPI to ${to.customer.name}`, when);
    await entry(to, 'credit', amountPaise, `UPI from ${from.customer.name}`, when);
    await Payment.create({
      payer: from.customer.id, payee: to.customer.id, payerName: from.customer.name, payeeName: to.customer.name,
      payerUpi: from.upiId, payeeUpi: to.upiId, amountPaise, note, status: 'success', requestId: `demo-${from.customer.id}-${i}`, createdAt: when,
    });
  }
  for (const who of made) await Account.updateOne({ _id: who.account.id }, { balancePaise: who.balance });
  console.log('Added sample history');
}

for (const [name, mobile, bankCode, category, description, mcc] of MERCHANTS) {
  let customer = await Customer.findOne({ mobile });
  if (!customer) customer = await Customer.create({ name, mobile, email: `demo${mobile}@example.test`, dob: new Date('1995-06-15T00:00:00Z'), passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10) });
  else if (!customer.email) { customer.email = `demo${mobile}@example.test`; await customer.save(); }
  await Customer.updateOne({ _id: customer.id }, { $set: { name, isMerchant: true, merchantCategory: category, merchantDescription: description, merchantCode: mcc, merchantVerified: true } });
  customer.name = name;

  let account = await Account.findOne({ customer: customer.id });
  if (!account) {
    const card = newCard();
    account = await Account.create({
      customer: customer.id, bankCode, ifsc: ifscFor(bankCode), accountType: 'CURRENT', accountNumber: newAccountNumber(), balancePaise: 0,
      card: { number: card.number, expiry: card.expiry, cvvHash: await bcrypt.hash(card.cvv, 10) },
    });
  }
  let profile = await UpiProfile.findOne({ customer: customer.id });
  if (!profile) profile = new UpiProfile({ customer: customer.id, upiId: makeUpiId(name.toLowerCase().replace(/\s+/g, ''), mobile.slice(-4)) });
  if (!profile.links.some((link) => String(link.account) === String(account.id))) {
    profile.links.push({ account: account.id, pinHash: await bcrypt.hash(DEMO_PIN, 10) });
  }
  await profile.save();
  console.log('Ready merchant:', name, profile.upiId);
}
await mongoose.disconnect();
