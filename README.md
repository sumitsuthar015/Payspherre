# PaySphere

A demo UPI payment app with its own demo bank, built as a student project.

> **Demo only.** All banks, accounts, cards, billers and money are fake. PaySphere is not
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

**UPI app** (`/upi`)
- Demo OTP, card verification, UPI ID and 6-digit UPI PIN
- Multiple accounts with a selectable primary account
- Pay by mobile number, UPI ID, QR code or account number + IFSC
- Self transfer, demo bill payments and recharges
- Transaction history, bank statement with CSV download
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

## Tech stack

| Part | Used |
|---|---|
| Frontend | React, Vite |
| Backend | Node.js, Express |
| Database | MongoDB (Mongoose) |
| Rate limits and OTP | Redis |
| Authentication | JWT, bcrypt |
| QR codes | qrcode, jsQR |

Firebase Phone Auth verifies UPI sign-ins when configured; local demo OTP is development-only.

## Project structure

    paysphere/
      client/          React app (bank, staff and UPI screens)
        src/
      server/          Express API
        src/
        test/
        secrets/       Firebase key goes here (ignored by Git)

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
| `FIREBASE_PROJECT_ID` | Firebase project used to verify Phone Auth ID tokens |
| `GOOGLE_APPLICATION_CREDENTIALS` | Path to Firebase Admin service account JSON |
| `ALLOW_DEMO_OTP` | Local development only; visible OTP fallback. Ignored in production |
| `EMPLOYEE_PASSWORD`, `MANAGER_PASSWORD` | Used by the seed script |

Generate a session secret:

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

For real SMS sign-in, create a Firebase web app, enable Phone Authentication, authorize the client domain,
and copy its web config into `client/.env` using `client/.env.example`. Configure the server's Firebase Admin
credentials with `FIREBASE_PROJECT_ID` and `GOOGLE_APPLICATION_CREDENTIALS`. The demo OTP fallback is only
for local development; it is disabled when `NODE_ENV=production`.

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

The tests cover helper functions (card, account, PIN, bill number, QR and CSV rules).
They also cover API role checks. A payment and database transaction integration test runs when
`TEST_MONGO_URI` points to a disposable MongoDB replica set; it uses and drops the
`paysphere_api_test` database. Set that variable only for a test database.

### Phone sign-in, live updates and install

For SMS sign-in, create a Firebase web app, enable Phone Authentication, authorize the client domain,
and copy its web config into `client/.env` using `client/.env.example`. Configure the server's Firebase
Admin credentials with `FIREBASE_PROJECT_ID` and `GOOGLE_APPLICATION_CREDENTIALS`. Without that client
config, OTP login is available only in Vite development when `VITE_ALLOW_DEMO_OTP=true`; it is never
returned by the production API.

Live notifications and chat use MongoDB change streams, so MongoDB must run as a replica set (Atlas
does this by default). The client reconnects automatically if the event stream drops.

The client includes a web app manifest and service worker. Serve it from HTTPS or localhost to install
PaySphere from a supported browser. Theme and language preferences are available in the UPI Profile.

## How to try it

1. Register two customers on the bank page, each with a made-up mobile number, and open accounts.
2. Log in as `employee1` and request a deposit.
3. Log in as `manager1` and approve it.
4. Open the UPI app, log in with a customer's mobile number and link the account
   using the last 6 digits of the card and its expiry. Do this for both customers.
5. Send money from the funded user to the other one.

## Sample data

Add `DEMO_PASSWORD` (8+ characters) and `DEMO_PIN` (6 digits) to `server/.env`, then run `npm run demo`
in `server`. It creates four made-up customers (mobiles 9000000101 to 9000000104) with money, UPI IDs and history,
plus demo merchants: Chai Point (9000000201), Mitra Grocers (9000000202) and Metro Recharge (9000000203).

## API

All routes start with `/api`. Protected routes need `Authorization: Bearer <token>`.
Amounts are whole numbers in paise (Rs 1 = 100).

| Area | Routes |
|---|---|
| Bank | `GET /bank/banks`, `POST /bank/register`, `POST /bank/login`, `GET /bank/me`, `GET, POST /bank/accounts`, `GET /bank/accounts/:id/statement`, `GET, POST /bank/fds`, `POST /bank/fds/:id/close` |
| Staff | `POST /admin/login`, `GET /admin/accounts`, `GET /admin/accounts/:id/statement`, `GET, POST /admin/deposits`, `POST /admin/deposits/:id/approve`, `POST /admin/deposits/:id/reject`, `POST /admin/accounts/:id/status`, `GET /admin/customers`, `POST /admin/customers/:id/update`, `GET /admin/reports/daily`, `GET, POST /admin/staff`, `GET /admin/audit` |
| UPI access | `POST /upi/otp`, `POST /upi/verify`, `GET /upi/me`, `GET /upi/merchants`, `POST /upi/link`, `POST /upi/primary`, `POST /upi/balance`, `POST /upi/statement`, `POST /upi/pin/change`, `POST /upi/pin/reset` |
| Payments | `POST /upi/lookup`, `POST /upi/pay`, `POST /upi/bank-lookup`, `POST /upi/bank-pay`, `POST /upi/self`, `GET /upi/billers`, `POST /upi/bill-fetch`, `POST /upi/bill`, `GET /upi/history`, `GET, POST /upi/scheduled-payments`, `POST /upi/scheduled-payments/:id/cancel` |
| Rewards | `GET /upi/rewards`, `POST /upi/rewards/:id/claim` |
| People and chat | `GET /upi/people`, `GET, POST /upi/chat/:upiId` |
| Requests and notifications | `GET, POST /upi/requests`, `POST /upi/requests/split`, `POST /upi/requests/:id/respond`, `GET /upi/notifications`, `POST /upi/notifications/read` |
| AutoPay | `GET, POST /upi/mandates`, `POST /upi/mandates/:id/status` |

## Security notes

Included: hashed passwords, PINs and CVVs; limits on login, OTP, card and PIN attempts;
database transactions for money movement; protection against paying twice on a repeated click.

Not suitable for real users:
- Demo card numbers are stored as plain text.
- Fixed deposits, rates and interest are examples only; no real bank product is offered.
- The setup above runs development servers, not a production deployment.

Never commit `.env` or anything in `server/secrets/`. If a secret is ever shared, replace it.
"# Payspherre" 
