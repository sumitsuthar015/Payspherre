# PaySphere

A demo UPI payment app with its own demo bank, built as a student project.

> **Test only.** All banks, accounts, cards, billers and money are fake. PaySphere is not
> connected to NPCI, any real bank or any real UPI network. Do not enter real personal or bank details.

## Features

**Demo bank** (`/`)
- Customer registration and login
- Open an account in one of three demo banks, with account number, IFSC and debit card
- Balance, statement and demo fixed deposits at 6% simple interest

**Bank staff** (`/admin`)
- Employee requests a deposit; manager approves or rejects it
- Manager can freeze and unfreeze accounts
- View customers; managers can edit customer details and create staff accounts
- Daily deposit and transaction reports, plus a manager-only audit log
- **Containers Lookup** tab — inspect DB-first User containers (by `email` or 10-digit `mobile` number only, with hashed short-TTL Redis snapshot caching) and Bank containers (`SAHY`, `KONK`, `NILA` double-entry balance status, journals, and ledger)

**UPI app** (`/upi`)
- Email OTP sign-in, card verification, UPI ID and 6-digit UPI PIN
- Multiple accounts with a selectable primary account
- Pay by mobile number, UPI ID, QR code or account number + IFSC
- Self transfer, demo bill payments and recharges
- Transaction history, bank statement with full-screen filters, Print/PDF export and CSV download
- **Merchant Sales & Soundbox view** — today's server-confirmed net/gross/refunded sales, live voice alerts (Web Speech API), sales CSV export and one-tap receipt refund access
- **Self-service account unfreeze** — OTP-verified customer unfreeze requests reviewed and approved/rejected by bank managers in Staff Ops
- Scratch card cashback
- Messages between users
- Request money, pay or decline incoming requests, and split bills with friends
- Notifications for incoming payments, requests and messages
- Monthly demo AutoPay mandates that can be paused or cancelled
- Change a UPI PIN with the current PIN or reset it with linked demo card details
- Merchant demo accounts with payable QR codes and optional fixed amounts
- Payment details, reference numbers, downloadable text receipts and category spending bars
- One-time scheduled payments with a demo server scheduler
- Daily sending limit of Rs 1,00,000 (self transfers not counted)
- Live notification and chat refresh using MongoDB change streams
- Dark theme, Hindi labels and an installable PWA shell
- Smooth animations (sliding sheets, staggered lists, success pop, shimmer), turned off automatically for people who prefer reduced motion

## Tech stack

| Part | Used |
|---|---|
| Frontend | React 19, Vite 6 |
| Backend | Node.js 22+, Express 5 |
| Database | MongoDB (Mongoose 9) |
| Rate limits, OTPs & snapshot cache | Redis |
| Email (OTP) | Brevo transactional email API |
| Authentication | JWT, bcrypt |
| QR codes | qrcode, jsQR |
| CI | GitHub Actions (`npm test` on `mongo:8` replica set + client builds) |

UPI sign-in uses a one-time code emailed through Brevo to the address saved on the customer's demo bank profile.

## Project structure

```text
paysphere/
  .github/workflows/ci.yml        GitHub Actions CI (server tests on mongo:8 replica set + client builds)
  docs/system-design.md           Visual Mermaid architecture diagrams & concept coverage matrix
  render.yaml                     Render Blueprint (API + customer & staff static sites)
  client/                         React 19 + Vite (builds dist-customer & dist-staff)
    .env.example                  Client env template (VITE_API_URL, VITE_APP)
    public/                       Icons, manifest-customer.json, manifest-staff.json, sw.js, offline.html, _headers, _redirects
    src/
      main.jsx                    Entrypoint selecting Bank, Admin, or UPI by route/app
      pages/                      Bank.jsx (/), Admin.jsx (/admin), Upi.jsx (/upi)
      screens/                    UPI screens (Home, Pay, History [lazy], MerchantHub [lazy], Statement, Rewards, Profile, Bills, Scan, MyQr, Money, Chat, ...)
      components/                 Shared UI (PinPad, Sheet, Receipt, TransactionRows, StaffOps, StatementView, FixedDeposits, Icon, Shell)
      lib/                        API, caching (cache.js), PWA (pwa.js), QR, CSV, settings, hooks
      styles/                     style.css (shared + Bank/Staff), upi.css (UPI app)
  server/                         Express 5 API + Modular Demo NPCI Switch
    .env.example                  Grouped API env template (DB, Redis, secrets, switch, rail, simulator, Brevo)
    src/
      index.js                    Connects MongoDB, Redis, pub/sub, realtime, schedulers, HTTP server
      app.js                      Express app (security, compression, hostGate, routes, error handler)
      config/                     redis.js, pubsub.js (optional multi-instance fan-out)
      middleware/                 auth.js, rateLimit.js, security.js
      models/                     Mongoose 9 schemas, append-only guards & compound indexes
      routes/                     bank, admin, adminOps, upi, appLock, pay, qr, safety, rewards, more, realtime, webhooks
      services/
        psp/                      payerPsp.js (signs ReqPay / ReqRefund / ReqReturn envelopes)
        switch/                   npciSwitch.js, envelope.js, recovery.js, circuitBreaker.js
        banks/                    bankNode.js, bankRegistry.js (isolated SAHY / KONK / NILA ledgers)
        providers/                demoBank.js, httpBank.js (pluggable bank rail adapters)
        containers.js             DB-first User & Bank containers, Redis snapshot cache, refund double-log verifier
        ledger.js                 Double-entry journal posting & balance verifier
        reconciler.js             Idempotent pending recovery & daily balance report
        jobQueue.js               Bounded-concurrency async queue with retries & dedup
        autopay.js                AutoPay & scheduled-payment runner
        risk.js, simulator.js, otp.js, email.js, appLock.js, bankService.js
      utils/                      cache.js, bankProtocol.js, clock.js, paymentStates.js, qr.js, schedule.js, lib.js
      scripts/                    seed.js (staff accounts), demo.js (sample customers & merchants), mockBankServer.js (standalone external HTTP bank)
    test/                         Unit & integration tests (node --test)
```

### Demo NPCI Switch architecture
- Every UPI payment, verification/reversal, refund, and wrong-recipient consent return flows **`Payer PSP → Demo NPCI Switch → Remitter / Source Bank → Beneficiary / Target Bank`** over HMAC-SHA256 signed envelopes.
- `npciSwitch` and `payerPsp` never import `Account`, `Ledger`, `JournalEntry`, or `bcrypt`, and never read or mutate balances/PIN hashes.
- Each bank (`SAHY`, `KONK`, `NILA`) keeps its own `bankCode`-scoped double-entry ledger using `SWITCH_SETTLEMENT`, protected by a per-bank circuit breaker (`CLOSED → OPEN → HALF_OPEN`).
- Staff operations include `GET /api/admin/reports/settlement` (per-bank ledger balances, bilateral net settlement matrix, Switch-vs-Bank mismatches, breaker states, async queue stats) and redacted `ServiceMessageLog` hop traces on `GET /api/admin/transactions/:txnId`.

## Setup

**You need:** Node.js 22 or newer, a MongoDB replica set (MongoDB Atlas works) and a Redis server.

### 1. Server

    cd server
    npm install

Copy the example settings file.

    copy .env.example .env        (Windows)
    cp .env.example .env          (macOS / Linux)

| Setting | Meaning |
|---|---|
| `PORT` | API port, default 4000. If changed, update `client/vite.config.js` too |
| `MONGO_URI` | MongoDB connection string |
| `REDIS_URL` | Redis connection string |
| `SESSION_SECRET` | Long random text used to sign logins |
| `ALLOWED_ORIGIN` | Production: your website address, so other sites cannot call the API |
| `TRUST_PROXY` | Set to `1` when nginx sits in front of the API |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` | Brevo email settings for OTP mails (see below) |
| `OTP_DEV_CONSOLE` | Development only: set `true` to print OTPs in the server window while Brevo is not set up |
| `EMPLOYEE_PASSWORD`, `MANAGER_PASSWORD` | Used by the seed script |

Generate a session secret:

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

#### Email OTP with Brevo

1. Create a free account at brevo.com and confirm your email.
2. **Senders, Domains & Dedicated IPs → Senders → Add a sender.** Use an email you own (a Gmail address works) and
   confirm it through the mail Brevo sends. Put it in `BREVO_SENDER_EMAIL`.
3. Click your name (top right) → **SMTP & API → API Keys → Generate a new API key.** Put it in `BREVO_API_KEY`.
4. If Brevo answers 401 and the server log mentions an unrecognised IP address, open **Security → Authorized IPs**
   in Brevo and add the IP of the computer that runs the server (or deactivate blocking while testing).
5. Restart the server. A code is valid for 5 minutes, works once, and each address can ask for one code every 30 seconds
   (5 per hour). Wrong guesses are limited to 5. Only a hashed copy of a code is kept, in Redis.

OTP login fails closed: if Brevo is not set up or fails, nothing is shown in the app. For quick local tests without Brevo,
set `OTP_DEV_CONSOLE=true`; the code then appears in the server window only (never in production).

Create the staff users `employee1` and `manager1`, then start the server:

    npm run seed
    npm run dev

### 2. Client (second terminal)

    cd client
    npm install
    npm run dev

| Page | Address |
|---|---|
| Customer bank | http://localhost:5173 |
| Bank staff | http://localhost:5173/admin |
| UPI app | http://localhost:5173/upi |

### 3. Tests

    cd server
    npm test

The OTP tests use a fake Redis and a fake Brevo, so no email is sent.

The tests cover helper functions (card, account, PIN, bill number, QR and CSV rules).
They also cover API role checks. A payment and database transaction integration test runs when
`TEST_MONGO_URI` points to a disposable MongoDB replica set; it uses and drops the
`paysphere_api_test` database. Set that variable only for a test database.

### Email sign-in, live updates and install

New demo bank profiles collect an email address during registration. Existing customers can sign into the demo
bank and save an email on their account page. UPI OTP codes are emailed to that address through Brevo. Mobile numbers remain available for demo transfers and bill flows.

Live notifications and chat use MongoDB change streams, so MongoDB must run as a replica set (Atlas
does this by default). The client reconnects automatically if the event stream drops.

The client includes a web app manifest and service worker. Serve it from HTTPS or localhost to install
PaySphere from a supported browser. Theme and language preferences are available in the UPI Profile.

## How to try it

1. Register two customers on the bank page, each with a made-up mobile number, and open accounts.
2. Log in as `employee1` and request a deposit.
3. Log in as `manager1` and approve it.
4. Open the UPI app, log in with a customer's email (the OTP arrives by email) and link the account
   using the last 6 digits of the card and its expiry. Do this for both customers.
5. Send money from the funded user to the other one.

## Sample data

Add `DEMO_PASSWORD` (8+ characters) and `DEMO_PIN` (6 digits) to `server/.env`, then run `npm run demo`
in `server`. It creates four made-up customers (mobiles 9000000101 to 9000000104) with money, UPI IDs and history,
plus demo merchants: Chai Point (9000000201), Mitra Grocers (9000000202) and Metro Recharge (9000000203).
Their emails look like `demo9000000101@example.test`, which cannot receive mail. To sign in as them, set
`OTP_DEV_CONSOLE=true` in `server/.env` (and leave the Brevo settings empty) so the code is printed in the server window.

## API

All routes start with `/api`. Protected routes need `Authorization: Bearer <token>`.
Amounts are whole numbers in paise (Rs 1 = 100).

| Area | Routes |
|---|---|
| Bank | `GET /bank/banks`, `POST /bank/register`, `POST /bank/login`, `POST /bank/logout-all`, `GET /bank/me`, `POST /bank/dob`, `POST /bank/email/otp`, `POST /bank/email`, `GET, POST /bank/accounts`, `GET /bank/accounts/:id/statement`, `GET, POST /bank/fds`, `POST /bank/fds/:id/close` |
| Staff | `POST /admin/login`, `POST /admin/logout-all`, `GET /admin/accounts`, `GET /admin/accounts/:id/statement`, `GET, POST /admin/deposits`, `POST /admin/deposits/:id/approve`, `POST /admin/deposits/:id/reject`, `POST /admin/accounts/:id/status`, `GET /admin/customers`, `POST /admin/customers/:id/update`, `GET /admin/reports/daily`, `GET, POST /admin/staff`, `GET /admin/audit` |
| UPI access | `POST /upi/otp`, `POST /upi/verify`, `POST /upi/logout-all`, `GET /upi/me`, `GET /upi/merchants`, `POST /upi/link`, `POST /upi/primary`, `POST /upi/balance`, `POST /upi/statement`, `POST /upi/pin/change`, `POST /upi/pin/reset`, `POST /upi/app-pin/{unlock,set,change,remove}` |
| Payments | `POST /upi/lookup`, `POST /upi/pay`, `POST /upi/bank-lookup`, `POST /upi/bank-pay`, `POST /upi/self`, `GET /upi/billers`, `POST /upi/bill-fetch`, `POST /upi/bill`, `GET /upi/history`, `GET, POST /upi/scheduled-payments`, `POST /upi/scheduled-payments/:id/cancel` |
| Rewards | `GET /upi/rewards`, `POST /upi/rewards/:id/claim` |
| People and chat | `GET /upi/people`, `GET, POST /upi/chat/:upiId` |
| Requests and notifications | `GET, POST /upi/requests`, `POST /upi/requests/split`, `POST /upi/requests/:id/respond`, `GET /upi/notifications`, `POST /upi/notifications/read` |
| AutoPay | `GET, POST /upi/mandates`, `POST /upi/mandates/:id/status` |

## Deploying on an Ubuntu server (firewall and HTTPS)

UFW and HTTPS protect the connection; they are set up on the server, not in the code.
The API also sends security headers (helmet), never lets browsers cache API replies, limits request size
and, when `ALLOWED_ORIGIN` is set, rejects writes that come from other websites.

    sudo apt install ufw nginx -y
    sudo ufw default deny incoming
    sudo ufw default allow outgoing
    sudo ufw allow OpenSSH        # do this before enabling, or you lock yourself out
    sudo ufw allow 'Nginx Full'   # ports 80 and 443
    sudo ufw enable

Keep port 4000 closed: run the API on the server only and let nginx pass `/api` to `http://127.0.0.1:4000`.
Never open MongoDB (27017) or Redis (6379). Use `sudo certbot --nginx` for a free HTTPS certificate, then set
`NODE_ENV=production`, `ALLOWED_ORIGIN=https://your-domain` and `TRUST_PROXY=1`.
Build the client with `npm run build` and serve `client/dist` from nginx.
On Windows, use `netsh advfirewall` rules instead of UFW.

## Security notes

Included: security headers, no-store caching of API replies, hashed passwords, PINs and CVVs; limits on login, OTP, card and PIN attempts;
database transactions for money movement; protection against paying twice on a repeated click.

Not suitable for real users:
- Demo card numbers are stored as plain text.
- Fixed deposits, rates and interest are examples only; no real bank product is offered.
- The setup above runs development servers, not a production deployment.

Never commit `.env` files. If a secret is ever shared, replace it.

## App lock PIN (4 digits) and what is hashed

- After the email OTP login the app offers "Set app PIN" (or "Set it later"). It can also be set, changed, removed or used with "Lock app now" from Profile → App lock PIN.
- With a PIN on, the phone keeps only a *lock token* that can do nothing except `POST /api/upi/app-pin/unlock`. The real session token lives in memory, so reload / new visit / 3 min idle / 30 s in background asks for the PIN.
- The server checks the PIN (bcrypt over an HMAC with `APP_PIN_PEPPER`, falls back to `SESSION_SECRET`), max 5 wrong tries per 15 minutes. Changing or removing the PIN invalidates old lock tokens.
- "Forgot PIN" = log in with email OTP again; the old PIN is removed.
- Routes: `/api/upi/app-pin/{unlock,set,change,remove}`; `/api/upi/verify` may return `lockToken`; `/api/upi/me` returns `appPinSet`.
- Stored as hashes: staff/customer passwords, UPI PIN, CVV, OTP, app PIN. Card number, account number, email, mobile and balances are NOT hashed because the app must show them back (Atlas encrypts disk at rest).

## Slate & Cobalt design (current UI)
PaySphere uses a unified **Slate & Cobalt** design across Customer Bank (`/`), Bank Staff (`/admin`), and UPI (`/upi`):
- Typography: `Plus Jakarta Sans` (display), `Inter` (UI/body), `JetBrains Mono` (account numbers & UPI IDs), loaded in `client/index.html`.
- Tokens: `client/src/styles/style.css` defines shared light and dark mode variables, cards, buttons, forms, tables, and badges.
- Responsive UPI layout: `client/src/styles/upi.css` renders a full sidebar dashboard on desktop (≥1024px) and a 5-slot bottom dock with a centered **Scan** button on phones.
- Modals: `client/src/components/Sheet.jsx` and the reward reveal in `client/src/screens/Rewards.jsx` use native `<dialog>` elements with Escape dismissal, focus handling, and scroll containment.
- Clean feedback: `components/Result.jsx` uses a minimal animated status mark and count-up amount without mascots or confetti.

## Two apps: customers and bank staff
One `client` folder builds two separate installable apps (PWA):
- **Customer app** (`npm run build:customer` → `client/dist-customer`): bank page and `/upi`. It does not contain any staff screen.
- **Staff app** (`npm run build:staff` → `client/dist-staff`): back office for employees and managers only, own name/icon ("PaySphere Bank Staff").
- Local: `npm run dev` (customer, port 5173) and `npm run dev:staff` (staff, port 5174) in `client`.
- On the server, `STAFF_HOST` / `CUSTOMER_HOST` make `/api/admin` answer only to the staff address and `/api/upi`, `/api/bank` only to the customer address. Staff routes also need a staff login (roles employee/manager).

## Payment Verification System (Phases 1–5)

PaySphere implements a server-authoritative demo Payment Verification System using integer paise, append-only double-entry accounting, unique `txnId` + `Idempotency-Key`, and conditional MongoDB transactions:

- **Phase 1 — Ledger, states, idempotency**: `JournalEntry` (balanced debits/credits with partial unique index preventing duplicate single-shot payment legs), `PaymentEvent` timeline, `INITIATED -> DEBITED -> CREDITED -> SUCCESS` / `FAILED` / `CREDIT_PENDING` / `REVERSAL_PENDING` / `REVERSED`, and `Idempotency-Key` replay protection.
- **Phase 2 — Failure handling & reconciliation**: Two-phase P2P settlement (`CLEARING` pool), background idempotent reconciler (`reconciler.js`) checking beneficiary credit before retry/reversal, T+1 (person) / T+5 (merchant) reversal deadlines with idempotent ₹100/day late compensation, `POST /api/upi/payments/:txnId/verify`, and automatic pending-status check on app reopen.
- **Phase 3 — QR & payee verification**: Server-signed `STATIC` and one-time expiring `DYNAMIC` `upi://pay` QR codes (`QR_SIGNING_SECRET` HMAC-SHA256). `POST /api/upi/qr/verify` never trusts `pn` or `mc` from the QR, displays verified name, `PERSON`/`MERCHANT`, `MCC`, and separate `SAVINGS`/`CURRENT` bank account type, and rejects unreadable, tampered, expired, reused, or revoked QRs.
- **Phase 4 — Fraud, disputes, refunds**: First-time payee warning, risk flags (`UNUSUALLY_LARGE`, `RAPID_REPEAT`, `FIRST_TIME_HIGH_VALUE`), blocked payees, emergency self-freeze, verified-merchant-only collect requests clearly marked `"You will PAY"`, server-confirmed merchant notifications, wrong-recipient consent return (`POST /api/upi/disputes/:ticketId/consent`), and idempotent capped merchant refunds (`POST /api/upi/payments/:txnId/refund`).
- **Phase 5 — Staff ops, simulator, reports**: Staff Portal tabs for **Transactions** (timeline & double-entry journal inspector), **Disputes & flags**, **Adjustments** (maker-checker requiring reason + second manager approver), and **Reconcile & Sim** (today + all-time balance report, failure simulator toggles, duplicate-request replay check, and test clock). Set `ENABLE_SIMULATOR=false` in production to disable simulator and test clock endpoints.

### Additional API routes

| Area | Routes |
|---|---|
| Verification & QR | `GET /upi/payments/:txnId`, `POST /upi/payments/:txnId/verify`, `POST /upi/qr`, `POST /upi/qr/merchant`, `POST /upi/qr/verify`, `GET /upi/qr/mine`, `POST /upi/qr/:tr/revoke` |
| Safety, Disputes & Refunds | `GET /upi/blocked`, `POST /upi/block`, `DELETE /upi/block/:upiId`, `POST /upi/accounts/:accountId/freeze`, `GET /upi/unfreeze-requests`, `POST /upi/accounts/:accountId/unfreeze/otp`, `POST /upi/accounts/:accountId/unfreeze-request`, `GET, POST /upi/disputes`, `POST /upi/disputes/:ticketId/consent`, `GET /upi/refunds`, `POST /upi/payments/:txnId/refund` |
| Staff Ops | `GET /admin/transactions`, `GET /admin/transactions/:txnId`, `GET /admin/disputes`, `POST /admin/disputes/:ticketId/resolve`, `GET /admin/unfreeze-requests`, `POST /admin/unfreeze-requests/:id/{approve,reject}`, `GET, POST /admin/adjustments`, `POST /admin/adjustments/:id/{approve,reject}`, `GET /admin/reports/reconciliation`, `GET /admin/reports/settlement`, `POST /admin/reconcile/run`, `GET /admin/containers/user`, `GET /admin/containers/bank/:bankCode`, `GET, POST /admin/simulator`, `POST /admin/simulator/duplicate`, `POST /admin/clock` |

### On-screen UPI & App PIN Keypad

All 6-digit UPI PIN and 4-digit App Lock PIN screens share the custom NPCI-style `PinPad` component (`client/src/components/PinPad.jsx`) with a bottom-docked separated keypad on full pages, compact divider layout inside modal sheets, and full physical keyboard support on desktop.

## Free deploy (Render)
1. **API on Render** (render.com → New → Web Service → your GitHub repo). Root directory `server`, build `npm install`, start `npm run start:prod`, add env `NODE_VERSION=22` and everything from `server/.env.example` (MONGO_URI, REDIS_URL, SESSION_SECRET, BREVO_*, TRUST_PROXY=1, OTP_DEV_CONSOLE=false). Health check path `/api/health`.
2. MongoDB Atlas → Network Access → allow `0.0.0.0/0` (Render has no fixed IP). Brevo → Security → deactivate "Authorized IPs".
3. **Build the two sites** on your PC: in `client` create `.env.production` with `VITE_API_URL=https://YOUR-API.onrender.com`, then `npm install` and `npm run build`.
4. Open each address on a phone and choose "Add to Home screen" / "Install".
