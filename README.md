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
- Email OTP sign-in, card verification, UPI ID and 6-digit UPI PIN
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
- Smooth animations (sliding sheets, staggered lists, success pop, shimmer), turned off automatically for people who prefer reduced motion

## Tech stack

| Part | Used |
|---|---|
| Frontend | React, Vite |
| Backend | Node.js, Express |
| Database | MongoDB (Mongoose) |
| Rate limits and OTP codes | Redis |
| Email (OTP) | Brevo transactional email API |
| Authentication | JWT, bcrypt |
| QR codes | qrcode, jsQR |

UPI sign-in uses a one-time code emailed through Brevo to the address saved on the customer's demo bank profile.

## Project structure

    paysphere/
      client/                     React app (Vite)
        public/                   icons, web app manifest, service worker
        src/
          main.jsx                starts the app and picks the page from the address
          pages/                  Bank.jsx (customer), Admin.jsx (staff), Upi.jsx (UPI app shell)
          screens/                UPI app screens: Home, Pay, History, Rewards, Profile, Bills, Scan ...
          components/             shared pieces: Icon, Sheet, Receipt, StatementView, FixedDeposits
          lib/                    helpers: ui.jsx (api calls, formatting), qr.js, csv.js, settings.jsx
          styles/                 style.css (bank and staff), upi.css (UPI app)
      server/                     Express API
        src/
          index.js                connects MongoDB and Redis, starts the server
          app.js                  builds the Express app and the error handler
          config/                 Redis connection
          middleware/             auth (JWT, roles, validation), rateLimit, security headers
          models/                 Mongoose models
          routes/                 bank, admin, upi, pay, rewards, more, realtime
          services/               bankService, autopay scheduler, otp, email (Brevo)
          utils/                  card, account and bill helpers, date helpers
          scripts/                seed.js (staff users), demo.js (sample data)
        test/                     automated tests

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
| Bank | `GET /bank/banks`, `POST /bank/register`, `POST /bank/login`, `GET /bank/me`, `POST /bank/email`, `GET, POST /bank/accounts`, `GET /bank/accounts/:id/statement`, `GET, POST /bank/fds`, `POST /bank/fds/:id/close` |
| Staff | `POST /admin/login`, `GET /admin/accounts`, `GET /admin/accounts/:id/statement`, `GET, POST /admin/deposits`, `POST /admin/deposits/:id/approve`, `POST /admin/deposits/:id/reject`, `POST /admin/accounts/:id/status`, `GET /admin/customers`, `POST /admin/customers/:id/update`, `GET /admin/reports/daily`, `GET, POST /admin/staff`, `GET /admin/audit` |
| UPI access | `POST /upi/otp`, `POST /upi/verify`, `GET /upi/me`, `GET /upi/merchants`, `POST /upi/link`, `POST /upi/primary`, `POST /upi/balance`, `POST /upi/statement`, `POST /upi/pin/change`, `POST /upi/pin/reset` |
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

## Aurora look, scan dock and PaySphere Helper

- `client/src/styles/aurora.css` is the whole look: cream, mint green and black (palette from the chosen design) with animations and button ripples. Light is the default; Dark and System are in Profile → App settings.
- The bottom dock has the glowing **Scan** button in the middle (opens the QR scanner).
- **Ask AI** button (bottom right) opens the helper chat. It is a built-in, keyword-based helper in `client/src/lib/assistant.js` (free, offline, nothing is sent anywhere). It explains payments/safety, summarises spending and recent transactions from the user's own history, and can open screens (scanner, bills, profile…). To teach it more answers, add rules in that file.

## Figma design (current UI)
The `/upi` app uses the Figma Make design: sage canvas, pine and mint colours, Manrope + DM Sans fonts, orbit hero card. On desktop (≥1024px) there is a left sidebar (Overview, Send Money, Bills & Recharges, Activity, Rewards, Bank Accounts, Settings, Help & Support); on phones the bottom dock with the centre Scan button is used. All screens still use the real API. Styles: `client/src/styles/aurora.css` (bottom section), layout: `client/src/components/Shell.jsx`.

## Animations and mascots
- `components/Mascots.jsx`: animated SVG cat, dog, house and car (+ confetti) used on Home ("Home & car" scene, tap the house/car for bills), lock screen, helper chat and result screens.
- `components/Result.jsx`: payment/bill/transfer result with drawn tick, rings, confetti, count-up amount and a cheering dog (cat on failure).
- Rewards: tapping a scratch card plays a scratch + peel + count-up reveal (`Reveal` in `screens/Rewards.jsx`).

## Two apps: customers and bank staff
One `client` folder builds two separate installable apps (PWA):
- **Customer app** (`npm run build:customer` → `client/dist-customer`): bank page and `/upi`. It does not contain any staff screen.
- **Staff app** (`npm run build:staff` → `client/dist-staff`): back office for employees and managers only, own name/icon ("PaySphere Bank Staff").
- Local: `npm run dev` (customer, port 5173) and `npm run dev:staff` (staff, port 5174) in `client`.
- On the server, `STAFF_HOST` / `CUSTOMER_HOST` make `/api/admin` answer only to the staff address and `/api/upi`, `/api/bank` only to the customer address. Staff routes also need a staff login (roles employee/manager).

## Free deploy (Render + Netlify)
1. **API on Render** (render.com → New → Web Service → your GitHub repo). Root directory `server`, build `npm install`, start `npm run start:prod`, add env `NODE_VERSION=22` and everything from `server/.env.example` (MONGO_URI, REDIS_URL, SESSION_SECRET, BREVO_*, TRUST_PROXY=1, OTP_DEV_CONSOLE=false). Health check path `/api/health`.
2. MongoDB Atlas → Network Access → allow `0.0.0.0/0` (Render has no fixed IP). Brevo → Security → deactivate "Authorized IPs".
3. **Build the two sites** on your PC: in `client` create `.env.production` with `VITE_API_URL=https://YOUR-API.onrender.com`, then `npm install` and `npm run build`.
4. **Upload** `dist-customer` and `dist-staff` to Netlify (drag and drop at app.netlify.com/drop) or Cloudflare Pages. You get two addresses.
5. Back in Render set `ALLOWED_ORIGIN=https://customer-site,https://staff-site`, `CUSTOMER_HOST=customer-site-without-https`, `STAFF_HOST=staff-site-without-https`, then redeploy.
6. Open each address on a phone and choose "Add to Home screen" / "Install".
