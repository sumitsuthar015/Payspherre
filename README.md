# PaySphere

A demo UPI payment app with its own demo bank, built as a student project.

> **Demo only.** All banks, accounts, cards, billers and money are fake. PaySphere is not
> connected to NPCI, any real bank or any real UPI network. Do not enter real personal or bank details.

## Features

**Demo bank** (`/`)
- Customer registration and login
- Open an account in one of three demo banks, with account number, IFSC and debit card
- Balance and statement

**Bank staff** (`/admin`)
- Employee requests a deposit; manager approves or rejects it
- Manager can freeze and unfreeze accounts

**UPI app** (`/upi`)
- Demo OTP, card verification, UPI ID and 6-digit UPI PIN
- Multiple accounts with a selectable primary account
- Pay by mobile number, UPI ID, QR code or account number + IFSC
- Self transfer, demo bill payments and recharges
- Transaction history, bank statement with CSV download
- Scratch card cashback
- Messages between users
- Daily sending limit of Rs 1,00,000 (self transfers not counted)

## Tech stack

| Part | Used |
|---|---|
| Frontend | React, Vite |
| Backend | Node.js, Express |
| Database | MongoDB (Mongoose) |
| Rate limits and OTP | Redis |
| Authentication | JWT, bcrypt |
| QR codes | qrcode, jsQR |

Firebase Admin is set up in `server/src/firebase.js` but not used yet.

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
| `FIREBASE_PROJECT_ID` | Optional for now |
| `GOOGLE_APPLICATION_CREDENTIALS` | Optional for now |
| `EMPLOYEE_PASSWORD`, `MANAGER_PASSWORD` | Used by the seed script |

Generate a session secret:

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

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
They do not cover the API or the database.

## How to try it

1. Register two customers on the bank page, each with a made-up mobile number, and open accounts.
2. Log in as `employee1` and request a deposit.
3. Log in as `manager1` and approve it.
4. Open the UPI app, log in with a customer's mobile number and link the account
   using the last 6 digits of the card and its expiry. Do this for both customers.
5. Send money from the funded user to the other one.

## Sample data

Add `DEMO_PASSWORD` (8+ characters) and `DEMO_PIN` (6 digits) to `server/.env`, then run `npm run demo`
in `server`. It creates four made-up customers (mobiles 9000000101 to 9000000104) with money, UPI IDs and history.

## API

All routes start with `/api`. Protected routes need `Authorization: Bearer <token>`.
Amounts are whole numbers in paise (Rs 1 = 100).

| Area | Routes |
|---|---|
| Bank | `GET /bank/banks`, `POST /bank/register`, `POST /bank/login`, `GET /bank/me`, `GET, POST /bank/accounts`, `GET /bank/accounts/:id/statement` |
| Staff | `POST /admin/login`, `GET /admin/accounts`, `GET /admin/accounts/:id/statement`, `GET, POST /admin/deposits`, `POST /admin/deposits/:id/approve`, `POST /admin/deposits/:id/reject`, `POST /admin/accounts/:id/status` |
| UPI access | `POST /upi/otp`, `POST /upi/verify`, `GET /upi/me`, `POST /upi/link`, `POST /upi/primary`, `POST /upi/balance`, `POST /upi/statement` |
| Payments | `POST /upi/lookup`, `POST /upi/pay`, `POST /upi/bank-lookup`, `POST /upi/bank-pay`, `POST /upi/self`, `GET /upi/billers`, `POST /upi/bill-fetch`, `POST /upi/bill`, `GET /upi/history` |
| Rewards | `GET /upi/rewards`, `POST /upi/rewards/:id/claim` |
| People and chat | `GET /upi/people`, `GET, POST /upi/chat/:upiId` |

## Security notes

Included: hashed passwords, PINs and CVVs; limits on login, OTP, card and PIN attempts;
database transactions for money movement; protection against paying twice on a repeated click.

Not suitable for real users:
- The OTP is shown on screen, so anyone who knows a registered number can pass that step.
- Demo card numbers are stored as plain text.
- The setup above runs development servers, not a production deployment.

Never commit `.env` or anything in `server/secrets/`. If a secret is ever shared, replace it.
"# Payspherre" 
