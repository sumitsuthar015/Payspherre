// PaySphere helper: answers common questions and can open screens for the user.
// It runs inside the app with simple keyword rules (no outside AI service, no cost, no data leaves the phone).
import { rupees } from './ui.jsx';

const has = (text, words) => words.some((w) => text.includes(w));
const sentRows = (history) => history.filter((r) => r.sent && !r.self && r.status !== 'failed');
const thisMonth = (row) => { const d = new Date(row.at); const n = new Date(); return d.getMonth() === n.getMonth() && d.getFullYear() === n.getFullYear(); };

export const SUGGESTIONS = ['How much did I spend?', 'Scan a QR', 'Last transactions', 'Payment failed, what now?', 'Keep my account safe'];

// ctx: { me, history, people, go } where go is a map of screen openers
export function answer(input, ctx) {
  const t = input.toLowerCase().trim();
  const { me, history, people, go } = ctx;
  const first = me?.name?.split(' ')[0] || 'there';
  const act = (label, run) => ({ label, run });

  if (!t) return { text: 'Type a question or tap one of the suggestions.' };

  // "Pay Rahul" – find a saved person by name
  const payMatch = /\b(pay|send|bhej|transfer)\b/.test(t) ? people.find((p) => t.includes(p.name.split(' ')[0].toLowerCase())) : null;
  if (payMatch) return { text: `Sure. I can open the payment screen for ${payMatch.name}.`, actions: [act(`Pay ${payMatch.name.split(' ')[0]}`, () => go.pay(payMatch.upiId)), act('Message instead', () => go.person(payMatch))] };

  if (has(t, ['hello', 'hi', 'hey', 'namaste', 'hii']) && t.length < 14) return { text: `Hi ${first}! I am your PaySphere helper. I can explain how things work, summarise your spending and open screens for you.`, actions: [act('Scan a QR', go.scan), act('Send money', go.send)] };
  if (has(t, ['thank', 'shukriya', 'thanks'])) return { text: 'You are welcome! Ask me anything else any time.' };

  if (has(t, ['scan', 'qr'])) return { text: 'Tap the glowing scan button in the middle of the bottom bar, or use the button below. You can also upload a QR picture from the scanner.', actions: [act('Open scanner', go.scan), act('Show my QR', go.myQr)] };
  if (has(t, ['balance', 'kitne paise', 'bacha'])) return { text: 'Your balance is protected by your UPI PIN. Open the balance check and enter the PIN.', actions: [act('Check balance', go.balance)] };

  if (has(t, ['spend', 'spent', 'kharch', 'expense', 'kharcha'])) {
    const rows = sentRows(history).filter(thisMonth);
    if (rows.length === 0) return { text: 'You have not sent any money this month yet.', actions: [act('Send money', go.send)] };
    const total = rows.reduce((s, r) => s + r.amountPaise, 0);
    const byName = {};
    rows.forEach((r) => { byName[r.name] = (byName[r.name] || 0) + r.amountPaise; });
    const [top, topAmount] = Object.entries(byName).sort((a, b) => b[1] - a[1])[0];
    return { text: `This month you sent ${rupees(total)} in ${rows.length} payment${rows.length > 1 ? 's' : ''}. Most went to ${top} (${rupees(topAmount)}).`, actions: [act('Open history', go.history)] };
  }
  if (has(t, ['received', 'mila', 'income', 'got money'])) {
    const rows = history.filter((r) => !r.sent && r.status !== 'failed' && thisMonth(r));
    const total = rows.reduce((s, r) => s + r.amountPaise, 0);
    return { text: rows.length ? `This month you received ${rupees(total)} in ${rows.length} payment${rows.length > 1 ? 's' : ''}.` : 'No money received this month yet.', actions: [act('Request money', () => go.money('request'))] };
  }
  if (has(t, ['last', 'recent', 'history', 'transaction', 'statement'])) {
    const rows = history.slice(0, 3);
    if (!rows.length) return { text: 'There are no transactions yet. Make your first payment!', actions: [act('Send money', go.send)] };
    const lines = rows.map((r) => `${r.sent ? '−' : '+'}${rupees(r.amountPaise)} ${r.sent ? 'to' : 'from'} ${r.name}${r.status === 'failed' ? ' (failed)' : ''}`);
    return { text: `Your latest activity:\n${lines.join('\n')}`, actions: [act('See all', go.history), act('Statement', go.profile)] };
  }

  if (has(t, ['fail', 'stuck', 'deducted', 'kat gaye', 'refund', 'pending'])) return { text: 'If a payment fails, in PaySphere the money is not taken from your account. Open History, tap the payment and read the receipt for the reason (wrong PIN, low balance, limit). Then try again.', actions: [act('Open history', go.history)] };
  if (has(t, ['forgot', 'reset', 'bhool']) && has(t, ['pin'])) return { text: has(t, ['app']) ? 'Forgot your app PIN? On the lock screen tap “Forgot PIN?” and log in with an email code. For your 6-digit UPI PIN go to Profile → Manage UPI PIN.' : 'You can change or reset your 6-digit UPI PIN in Profile → Manage UPI PIN.', actions: [act('Open profile', go.profile)] };
  if (has(t, ['pin', 'lock', 'password', 'secure', 'safe', 'security', 'fraud', 'scam', 'cheat', 'hack'])) return { text: 'Keep it safe:\n• Never share your UPI PIN or email code with anyone, even “bank staff”.\n• Entering a PIN is only needed to PAY, never to receive money.\n• Turn on the 4-digit app lock so nobody can open the app.\n• Log out on shared devices.', actions: [act('Set app lock PIN', go.profile)] };
  if (has(t, ['limit'])) return { text: 'You can send up to ₹1,00,000 per day, including bill payments.' };
  if (has(t, ['bill', 'recharge', 'electric', 'fastag', 'broadband', 'bijli'])) return { text: 'You can pay mobile, electricity, FASTag and broadband bills from Home → Bills & recharges.', actions: [act('Open bills', go.bills)] };
  if (has(t, ['request', 'split'])) return { text: 'Use Money tools on Home: ask a friend to pay you, or split a bill between several people.', actions: [act('Request money', () => go.money('request')), act('Split a bill', () => go.money('split'))] };
  if (has(t, ['autopay', 'mandate', 'schedule', 'subscription'])) return { text: 'AutoPay and scheduled payments live in Profile → UPI & security.', actions: [act('Open profile', go.profile)] };
  if (has(t, ['bank', 'ifsc', 'account number'])) return { text: 'To send to a bank account use “To bank” on Home. You will need the account number and IFSC.', actions: [act('To bank', () => go.transfer('bank')), act('To self', () => go.transfer('self'))] };
  if (has(t, ['send', 'pay', 'transfer', 'bhej'])) return { text: 'You can pay by scanning a QR, by mobile number, by UPI ID or to a bank account.', actions: [act('Send money', go.send), act('Scan a QR', go.scan)] };
  if (has(t, ['dark', 'theme', 'light', 'language', 'hindi', 'setting'])) return { text: 'Theme, language and animations are in Profile → App settings.', actions: [act('Open profile', go.profile)] };
  if (has(t, ['reward', 'scratch', 'cashback', 'offer'])) return { text: 'Scratch cards and offers are in the Rewards tab.', actions: [act('Open rewards', go.rewards)] };
  if (has(t, ['logout', 'log out', 'sign out'])) return { text: 'You can log out from Profile → Help & support.', actions: [act('Open profile', go.profile)] };
  if (has(t, ['who are you', 'what can you', 'help', 'madad'])) return { text: 'I can: explain payments and security, summarise your spending, show recent transactions, and open screens like scanner, bills or profile. Try “How much did I spend?”.' };

  return { text: 'I did not understand that yet. I can help with payments, scanning, bills, spending, safety and settings. Try one of these:', actions: [act('Scan a QR', go.scan), act('Last transactions', go.history), act('Keep my account safe', () => {})].slice(0, 2) };
}
