# Payment Observers Setup & Configuration Guide

YOUPI PG employs a **Tri-Channel Observation Engine** where all three methods operate simultaneously to capture payment credit alerts across channels without creating duplicate payments.

---

## Method 1: Gmail Payment Observer

### How It Works
1. Merchant connects their Gmail account via standard Google OAuth2.
2. The Gmail Observer polls messages using Gmail API with filter:
   `subject:(credited OR "BANK_TRANSFER" OR "received") is:unread`
3. Extracts amount, bank reference number (bank reference), and sender receiving address.
4. Normalizes and submits to `POST /api/v1/pollers/events`.

### Setup Steps
1. Create a Google Cloud Project in Google Cloud Console.
2. Enable the **Gmail API**.
3. Create OAuth 2.0 Credentials:
   - Application type: Web application
   - Authorized redirect URI: `http://localhost:6003/oauth/callback` (or your domain)
4. Add credentials to `.env`:
   ```env
   GMAIL_CLIENT_ID=your-client-id.apps.googleusercontent.com
   GMAIL_CLIENT_SECRET=your-client-secret
   GMAIL_REDIRECT_URI=http://localhost:6003/oauth/callback
   ```
5. Navigate to `http://localhost:6003/oauth/url` or Merchant Admin to authorize your Gmail account.

<details>
<summary><b>🔍 Trusted bank alert e-mail domains (click to expand)</b></summary>

Alert e-mails are accepted only from these domains and their subdomains (for example
`notify.payments.interac.ca` or `alerts.chase.com`). The list lives in
`packages/common/src/bank-alerts.js`; add your own bank with `ADDITIONAL_BANK_EMAIL_DOMAINS`.

| Region | Domains |
| :--- | :--- |
| Canada | `payments.interac.ca`, `interac.ca`, `rbc.com`, `td.com`, `tdcanadatrust.com`, `scotiabank.com`, `bmo.com`, `cibc.com`, `desjardins.com`, `nbc.ca`, `tangerine.ca`, `simplii.com`, `eqbank.ca`, `wealthsimple.com`, `koho.ca`, `atb.com`, `vancity.com`, … |
| United States | `zellepay.com`, `chase.com`, `bankofamerica.com`, `wellsfargo.com`, `citi.com`, `capitalone.com`, `usbank.com`, `pnc.com`, `truist.com`, `ally.com`, `chime.com`, `navyfederal.org`, `cash.app`, `venmo.com`, … |
| United Kingdom | `monzo.com`, `starlingbank.com`, `barclays.co.uk`, `hsbc.co.uk`, `lloydsbank.co.uk`, `natwest.com`, `santander.co.uk`, `nationwide.co.uk`, `halifax.co.uk`, `firstdirect.com`, … |
| EU | `n26.com`, `bunq.com`, `ing.de`, `ing.nl`, `abnamro.nl`, `rabobank.nl`, `deutsche-bank.de`, `commerzbank.de`, `sparkasse.de`, `bnpparibas.com`, `societegenerale.fr`, `intesasanpaolo.com`, `bbva.es`, `caixabank.es`, `kbc.be`, `qonto.com`, `nordea.com`, … |
| Global | `paypal.com` (and country domains), `wise.com`, `revolut.com` |

Sender domains can be spoofed by a compromised mail path, so the pipeline also requires the
amount, currency and payment code or bank reference to match the session.

> **Security Note:** Unverified personal domains or spoofed external free-mail providers (`@gmail.com`, `@yahoo.com`, `@outlook.com`) are strictly rejected by the verification pipeline (`INVALID_EMAIL_DOMAIN`).

</details>

---

## Method 2: Android Payment Observer

### How It Works
1. An Android phone with your business receiving SIM and banking apps (RBC, TD, Chase, Monzo, N26, …) runs the native Kotlin app `apps/android-observer-app`.
2. The app uses Android's `NotificationListenerService` to capture incoming status bar notifications.
3. Automatically extracts the amount and bank reference.
4. Cryptographically signs the payload with `HMAC-SHA256(signingKey, body + ":" + timestamp)`.
5. Transmits observation to `POST /api/v1/pollers/android/events`.
6. Submits heartbeat to `POST /api/v1/pollers/android/heartbeat` every 60s.

### Pairing Procedure
1. Open Merchant Admin (`http://localhost:6001`).
2. Go to **Observers & Pairing** tab -> Click **+ Pair Android Device**.
3. Open the YOUPI Observer app on your Android device.
4. Enter or scan the Gateway URL and Enrollment Token.
5. Tap **Pair with Merchant Gateway**. The device will receive its permanent `deviceId` and `signingKey` stored in `EncryptedSharedPreferences`.
6. Grant Notification Listener Access in Android System Settings.

### Binary Verification & Checksum
Operators can verify the cryptographic integrity and authenticity of `youpi-sms-gateway.apk` before sideloading onto merchant Android devices:

- **Target Binary**: `apps/android-observer-app/youpi-sms-gateway.apk` (also mirrored at `/youpi-sms-gateway.apk` on Admin and Payment API)
- **SHA-256 Checksum**: `959218223e75da4784744c16afaf7bc121cff377dff04f041875237042f51601`
- **Verification Command**:
  ```bash
  shasum -a 256 apps/android-observer-app/youpi-sms-gateway.apk
  # Or check against the companion checksum file:
  shasum -a 256 -c apps/android-observer-app/youpi-sms-gateway.apk.sha256
  ```

---

## Method 3: Google Messages / SMS Observer

### How It Works
1. Connects to incoming bank SMS credit alerts via Google Messages Web automation session or SMS gateway forwarder.
2. `apps/sms-observer` parses SMS text:
   - Identifies credit alerts from bank short codes (3–6 digits, e.g. `72265`) and alphanumeric sender IDs (e.g. `RBC`, `Monzo`); ordinary phone numbers are ignored.
   - Extracts amount and reference number.
3. Submits normalized canonical observation to `POST /api/v1/pollers/events`.
4. Filters out all debits and unrelated notifications.
