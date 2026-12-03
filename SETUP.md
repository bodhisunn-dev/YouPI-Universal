# Setup guide

This guide takes you from a fresh clone to a working checkout in about ten minutes, then
explains what to change before taking real payments.

- [1. Try it locally (no phone, no e-mail server)](#1-try-it-locally)
- [2. Point it at your own account](#2-point-it-at-your-own-account)
- [3. Turn on real e-mail codes](#3-turn-on-real-e-mail-codes)
- [4. Connect an alert source](#4-connect-an-alert-source)
- [5. Connect your store](#5-connect-your-store)
- [6. Run it for real](#6-run-it-for-real)
- [7. Troubleshooting](#7-troubleshooting)

> YOUPI PG is a research project. It never holds money: payers send ordinary bank transfers
> to your own account and YOUPI matches the bank's alert to the order. Read the warning at the
> top of the [README](README.md) before using it with real customers.

---

## 1. Try it locally

**You need:** Node.js 24 or newer (`node -v`) and Git. Nothing else: the database is a local
SQLite file created on first start.

```bash
git clone https://github.com/<you>/<repo>.git youpi-pg
cd youpi-pg
npm install
cp .env.example .env
npm run dev
```

When the console shows the Control Center, these are running:

| Open | What it is |
| :--- | :--- |
| http://localhost:5000 | Demo store (play the buyer) |
| http://localhost:6001 | Merchant Admin (play the merchant) |
| http://localhost:8090 | Control Center (start/stop services, logs) |
| http://localhost:7000 | Checkout portal |
| http://localhost:6100/health | Payment API |

`npm run dev` adds three conveniences for local trials only. They are never active with
`npm start` or `NODE_ENV=production`:

- the local store, checkout and admin are allowed to call the API from your browser;
- payments are accepted before an alert phone is paired;
- with no e-mail server configured, the sign-in code is shown on the checkout screen.

### Walk through a payment

1. **Buyer:** open the demo store, click **Buy Now with YOUPI PG**, enter any e-mail address and
   a name. The six-digit code appears in a yellow box (development mode). Enter it.
2. You now see the **Interac e-Transfer instructions**: who to pay, the exact amount, and an
   order code such as `YPJDPQGH` to put in the transfer message. Leave this tab open.
3. **Merchant:** open Merchant Admin. It asks for the admin token; paste the contents of
   `data/.secrets/admin_api_token` (created on first start).
4. Go to **Developer & Infrastructure Hub → Payment Simulator**, click **Enable Test Mode**,
   pick the buyer in the customer list, then click **Push SMS**. The message is pre-filled with
   a realistic RBC alert carrying the order code.
5. The buyer's checkout turns to paid, and the order shows as observed in the admin.

Try changing the order code or the amount in the simulated alert before pushing it: the alert
is rejected, which is the point.

---

## 2. Point it at your own account

Edit `.env`:

```bash
DEFAULT_RAIL=INTERAC                   # INTERAC | ZELLE | SEPA | FASTER_PAYMENTS | CASHAPP | VENMO | PAYPAL_ME
DEFAULT_CURRENCY=CAD                   # must be one the rail supports
DEFAULT_PAYEE_ADDRESS=payments@yourstore.example
# SEPA:  DEFAULT_PAYEE_ADDRESS=<IBAN>  and DEFAULT_PAYEE_BIC=<BIC>
# UK:    DEFAULT_PAYEE_ADDRESS=<8-digit account> and DEFAULT_PAYEE_SORT_CODE=04-00-04
```

These seed the account on the **first** start. After that, manage receiving accounts in
Merchant Admin → **Store Settings → Receiving Accounts** (rail, currency, address, BIC or sort
code; one active per currency). To reseed from `.env`, stop the app and delete
`data/youpi_pg.sqlite`.

### Canadian and US buyers (CAD via Interac, USD via Zelle)

Interac only works between Canadian accounts and Zelle only between US ones, so to serve both you
need a US bank account enrolled in Zelle (several Canadian banks have US arms that open accounts
for Canadians). Then:

1. Merchant Admin → **Store Settings → Receiving Accounts → Add a Receiving Account**: rail
   **Zelle**, currency **USD**, the e-mail enrolled in Zelle. Activate it; your CAD Interac account
   stays active.
2. Your store sends `currency: "USD"` for US buyers and `"CAD"` for Canadians (with the script tag,
   set `data-currency`). The gateway picks the matching account.
3. For the demo store, set `STORE_CURRENCIES=CAD,USD` in `.env`; a **Pay in** picker appears next to
   Buy Now.

If the Zelle e-mail is the Gmail you connected, the one Gmail observer handles both. Zelle alerts
from US banks don't always include the memo, so test with a small amount first.

Per-rail notes (Interac autodeposit, Zelle business accounts, SEPA QR, Faster Payments
Confirmation of Payee) are in [`docs/PAYMENT_RAILS.md`](docs/PAYMENT_RAILS.md).

---

## 3. Turn on real e-mail codes

Any SMTP provider works (Postmark, SendGrid, Mailgun, Amazon SES, Gmail with an app password):

```bash
SMTP_HOST=smtp.postmarkapp.com
SMTP_PORT=587
SMTP_SECURE=false          # true for port 465
SMTP_USER=...
SMTP_PASS=...
OTP_EMAIL_FROM="Your Store <no-reply@yourstore.example>"
OTP_EMAIL_BRAND="Your Store"
```

Restart, then in Merchant Admin open **Developer & Infrastructure Hub → Gmail & E-mail Codes**
and use **Verify SMTP** and **Send Test E-mail**. Once `SMTP_HOST` is set, the code is no longer
shown on screen. In production without SMTP, codes are never sent (or logged), so nobody can
sign in at checkout.

---

## 4. Connect an alert source

Payments are confirmed from your bank's own credit alerts. Use at least one:

| Source | Best for | How |
| :--- | :--- | :--- |
| **Android phone** (recommended) | SMS alerts and banking-app notifications | Build the app (below), install it on a phone that receives your bank's alerts, grant SMS and notification access, then scan the pairing QR in Merchant Admin → **Developer & Infrastructure Hub → Android SMS Hub** |
| **Gmail** | E-mail alerts (Interac deposit notices, Zelle, Monzo, …) | Follow [`docs/google_cloud_console_setup_guide.md`](docs/google_cloud_console_setup_guide.md), set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REDIRECT_URI`, then authorize at http://localhost:6003/oauth/url |
| **Google Messages for Web** | SMS mirrored from your phone | Pair in Chrome via the SMS observer (port 6002) |

Outside `npm run dev`, new bank-transfer payments are refused until an allowed observer is
online. That stops buyers paying while nothing is watching for the money. By default only a
phone or Google Messages counts; to use **Gmail alone**, set
`YOUPI_PAYMENT_CONFIRMATION_CHANNELS=gmail` (or `any` for either). Gmail only counts while it is
successfully polling your inbox.

### Gmail without a phone (Canada, Interac)

Interac e-mails a deposit notice from `notify@payments.interac.ca` to the address the money was
sent to. If that address is the Gmail you connect, Gmail alone can confirm payments.

1. **Bank side.** Register this Gmail for Interac e-Transfer **autodeposit** in your bank app.
   Use the same address as `DEFAULT_PAYEE_ADDRESS` / the receiving account.
2. **Google Cloud** (about 10 minutes, at https://console.cloud.google.com):
   - Create a project, then **APIs & Services → Library → Gmail API → Enable**.
   - **OAuth consent screen:** External, app name of your choice, add your Gmail under
     **Test users**.
   - **Credentials → Create credentials → OAuth client ID → Web application**, with authorized
     redirect URI exactly `http://localhost:6003/oauth/callback`. Copy the client ID and secret.
3. **`.env`:**
   ```bash
   RECEIVING_ACCOUNT_ID=00000000-0000-0000-0000-000000000002   # the seeded account
   YOUPI_PAYMENT_CONFIRMATION_CHANNELS=gmail
   ```
   Restart.
4. **Merchant Admin → Developer & Infrastructure Hub → Gmail & E-mail Codes →
   Advanced OAuth Credentials:** paste the client ID and secret, **Save**, then
   **Authorize OAuth**, sign in with the Gmail and allow read-only access.
5. Check http://localhost:6003/health: `lifecycleState` should be `ACTIVE` and
   `lastSuccessfulPollAt` should update every few seconds. If it stays `null`, `lastPollError`
   says why; the usual cause is the Gmail API not being enabled in the Google Cloud project
   (sign-in still succeeds without it).

The Gmail observer only reads mail (`gmail.readonly`) and only accepts alerts from the trusted
bank domain list. While your Google project is in **Testing** mode, Google expires the sign-in
after about 7 days; click **Authorize OAuth** again when the observer shows
`TOKEN_REFRESH_FAILED`.

**Building the Android app.** The APK files in the repo are out of date. Install Android Studio
(or the command-line SDK), set `ANDROID_HOME`, then:

```bash
npm run sync:android-allowlist   # copies the banking-app list into the app
npm run build:android:apk
```

Make sure your bank sends credit alerts by SMS, push or e-mail, and turn on Interac autodeposit
if you are in Canada.

---

## 5. Connect your store

```html
<script src="https://pay.yourstore.example/youpi.js"
        data-youpi-key="YOUR_MERCHANT_PUBLIC_KEY" data-currency="CAD"></script>
<button data-youpi-pay data-order-id="ORDER-1001" data-amount="49.99">Pay by bank transfer</button>
```

- Set `YOUPI_ALLOWED_ORIGINS` and `YOUPI_ALLOWED_RETURN_ORIGINS` to your store's exact
  `https://` origin(s).
- Set your webhook URL in Merchant Admin and verify the HMAC signature on every delivery
  (examples for Node, Python, PHP and Go are in the [README](README.md#4-verify-webhooks)).
- Fulfil orders only on `RECONCILED` (a matched bank statement line). `OBSERVED_SUCCESS` means an
  alert was seen, not that money settled. Import statement CSVs in Merchant Admin.

---

## 6. Run it for real

```bash
npm start            # production mode: strict origins, observer gate, no dev codes
```

### With Docker

Install Docker Desktop, then from the project folder:

```bash
cp .env.example .env        # if you haven't already
```

Production mode is strict, so add these to `.env` for a local Docker run:

```bash
YOUPI_ALLOWED_ORIGINS=http://localhost:5000,http://localhost:7000,http://localhost:6001
YOUPI_ALLOWED_RETURN_ORIGINS=http://localhost:5000,http://localhost:7000,http://localhost:6001
YOUPI_PAYMENT_CONFIRMATION_CHANNELS=gmail      # or sms / any
RECEIVING_ACCOUNT_ID=00000000-0000-0000-0000-000000000002
# Sign-in codes must really be e-mailed in production. Gmail SMTP with an app password works:
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=you@gmail.com
SMTP_PASS=<16-character app password>      # Google Account → Security → App passwords
OTP_EMAIL_FROM="Your Store <you@gmail.com>"
```

```bash
docker compose up -d --build
docker compose logs -f          # Ctrl-C to stop following
docker compose exec gateway cat /app/data/.secrets/admin_api_token   # admin sign-in token
```

The same localhost URLs work. Data lives in the `youpi-data` volume, so the database, secrets
and Gmail sign-in survive restarts (`docker compose down -v` deletes them). A database created by
`npm run dev` is not shared with Docker, so set up the receiving account and Gmail again there.
To read sign-in codes without real e-mail, you can run [Mailpit](https://mailpit.axllent.org)
and point `SMTP_HOST` at it.

Checklist:

- [ ] HTTPS in front of the services (Caddy, nginx, or a Cloudflare Tunnel via
      `CLOUDFLARE_TUNNEL_COMMAND`), with `BASE_*_URL` set to the public addresses.
- [ ] `ADMIN_API_TOKEN`, `OBSERVER_API_TOKEN` and webhook secrets set to long random values,
      or keep the generated ones in `data/.secrets/` private.
- [ ] Back up the `data/` folder (database and secrets). It is the only state.
- [ ] SMTP configured and tested; an alert phone paired and online.
- [ ] Small real test payments, including a wrong amount and a missing order code, to see them
      rejected.
- [ ] Your bank's and payment app's terms allow this use, and you have checked local rules (see
      the README warning).
- [ ] [`DEPLOYMENT_CHECKLIST.md`](DEPLOYMENT_CHECKLIST.md) reviewed.

The app stores data in SQLite only. `packages/db/src/schema.sql` is a reference schema and does
not load into PostgreSQL as-is.

---

## 7. Troubleshooting

| Symptom | Cause and fix |
| :--- | :--- |
| Buy button says "Unable to create payment" | Run with `npm run dev` for local trials. In production: no observer heartbeat (pair the phone), or the store origin is missing from `YOUPI_ALLOWED_RETURN_ORIGINS`. |
| API answers `503 OBSERVERS_UNHEALTHY` | No allowed observer is online. Check `acceptingChannels` in the response: for `gmail`, open http://localhost:6003/health and re-authorize if it isn't `ACTIVE`; for `sms`, check the phone app. |
| Gmail observer stuck in `STANDBY` | `MISSING_RECEIVING_ACCOUNT`: set `RECEIVING_ACCOUNT_ID`. `MISSING_OAUTH_CREDENTIALS`: save the client ID/secret and click Authorize OAuth. |
| "Invalid or expired OAuth state" after Google sign-in | Start the connection from the Merchant Admin button again; the link is single-use. |
| Google says `redirect_uri_mismatch` | The redirect URI in Google Cloud must be exactly `http://localhost:6003/oauth/callback`. |
| API answers `403 Origin is not allowed` | Add the page's origin to `YOUPI_ALLOWED_ORIGINS`. |
| `400 CURRENCY_NOT_SUPPORTED_BY_ACCOUNT` | The order's currency differs from the active receiving account's. |
| No sign-in e-mail arrives | Check Merchant Admin → Gmail & E-mail Codes (Check Status), and the payment-api log in the Control Center. |
| Alert rejected `MISSING_REFERENCE` | The alert has neither a bank reference nor the order code. Ask payers to include the code; see `ALLOW_ALERTS_WITHOUT_REFERENCE` in `.env.example`. |
| Alert rejected `PAYMENT_REFERENCE_MISMATCH` | The alert quotes a different or mistyped order code. Confirm it manually or by statement import. |
| Alert rejected `INVALID_EMAIL_DOMAIN` / sender errors | Your bank's alert domain or SMS sender isn't on the list. Add it with `ADDITIONAL_BANK_EMAIL_DOMAINS` or `ADDITIONAL_NOTIFICATION_PACKAGES`. |
| Admin keeps asking for a token | Paste `data/.secrets/admin_api_token` (or your `ADMIN_API_TOKEN`). |

Run the test suite any time with `npm test`.
