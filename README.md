<div align="center">

# YOU-PI PG

### A self-hosted, zero-fee bank-transfer payment gateway for Canada, the US, the UK and Europe

**Interac e-Transfer • Zelle • SEPA Instant (EPC QR) • UK Faster Payments • Cash App / Venmo / PayPal.me links**
**E-mail OTP pre-checkout • Bank SMS, push-notification & e-mail alert observers • Statement CSV reconciliation**

[![Node.js](https://img.shields.io/badge/Node.js-v24%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![Fees](https://img.shields.io/badge/Gateway%20fees-0%25-10b981?style=for-the-badge)](#)
[![Rails](https://img.shields.io/badge/Rails-Interac%20%7C%20Zelle%20%7C%20SEPA%20%7C%20FPS-3b82f6?style=for-the-badge)](#payment-rails)
[![SQLite](https://img.shields.io/badge/Database-node%3Asqlite%20WAL-003b57?style=for-the-badge&logo=sqlite&logoColor=white)](#)

</div>

> [!IMPORTANT]
> **Research project — experimental use only.** YOUPI PG is an independent learning and
> research project. It is not a licensed money-services business, payment processor or bank
> integration, and it is not affiliated with Interac, Zelle/Early Warning Services, the
> European Payments Council, Pay.UK, Block, PayPal or any bank.
>
> - It never holds or moves money. Payers send an ordinary bank transfer straight to the
>   merchant's own account; YOUPI only tells the merchant which order a transfer belongs to.
> - Bank-alert parsing can be wrong, delayed, duplicated or spoofed. An alert is **not** proof
>   of settlement. Fulfil only on `RECONCILED` (a matched bank-statement line), and keep a
>   human-reviewed fallback for anything ambiguous.
> - Personal accounts (Interac, Zelle, Cash App, Venmo, PayPal) often forbid or limit business
>   use. Check your bank's and app's terms, transfer limits and local rules (for example
>   FINTRAC in Canada, FinCEN/state MSB rules in the US, PSD2 in the EU, FCA in the UK) before
>   accepting real payments. This is not legal advice.
> - Use test data where you can, never commit alerts, OTPs, tokens or secrets, and keep
>   real-money experiments small and low value.

---

## How it works

```mermaid
flowchart LR
    Buyer[Buyer] -->|1. Checkout| Gateway
    subgraph Gateway[YOUPI gateway]
        Auth[E-mail OTP] --> Queue[Single-slot FIFO queue]
        Queue --> Instr[Rail instructions<br/>payee · amount · code YP7K3M9Q<br/>EPC QR / deep link]
    end
    Instr -->|2. Pays by bank transfer<br/>with the code in the message| Bank[(Merchant bank account)]
    Bank -->|3. SMS / push / e-mail alert| Obs[Observers<br/>Android APK · Gmail · Google Messages]
    Obs -->|4. Signed observation| Verify[6-stage verification<br/>amount · currency · code · sender]
    Verify -->|OBSERVED_SUCCESS| Merchant[Merchant webhook]
    Stmt[Bank statement CSV] -->|5. Import| Recon[Reconciliation] -->|RECONCILED| Merchant
```

1. The buyer signs in with a 6-digit e-mail code and joins a single-slot queue for the
   merchant's receiving account, so only one payment is outstanding per account at a time.
2. The checkout shows rail-specific instructions: who to pay, the exact amount, and a short
   **payment code** (`YP` + 6 characters) to put in the transfer message or reference. SEPA
   shows an EPC "GiroCode" QR that European banking apps scan; Cash App, Venmo and PayPal.me
   get a pre-filled https link.
3. The merchant's bank sends its usual credit alert. The Android observer (SMS + banking-app
   notifications), the Gmail observer or the Google Messages observer forwards it, signed.
4. The alert is parsed (English, French, German, Dutch, Spanish and Italian; `$`, `€`, `£`,
   decimal commas; balances ignored; debits rejected) and checked against the session:
   amount, currency, payment code or bank reference, sender trust and freshness. A match moves
   the order to `OBSERVED_SUCCESS`.
5. Importing the bank's statement CSV turns matched lines into `RECONCILED`, the only state you
   should fulfil on.

## Payment rails

| Rail | Region | Currency | Receiving address | What the payer sees |
| :--- | :--- | :--- | :--- | :--- |
| `INTERAC` | Canada | CAD | E-mail or mobile registered for Interac e-Transfer (autodeposit recommended) | Recipient, amount, code to paste in the message |
| `ZELLE` | United States | USD | E-mail or US mobile enrolled in Zelle | Recipient, amount, code for the memo |
| `SEPA` | EU / EEA (SEPA Instant where supported) | EUR | IBAN (+ optional BIC) | IBAN, BIC, amount, remittance reference, **EPC QR** |
| `FASTER_PAYMENTS` | United Kingdom | GBP | 8-digit account number + sort code | Sort code, account, amount, reference |
| `CASHAPP` | United States | USD | `$cashtag` | Deep link `cash.app/$tag/amount` |
| `VENMO` | United States | USD | `@username` | Deep link with amount and note |
| `PAYPAL_ME` | US / CA / EU / UK | Any supported currency | paypal.me username | Deep link `paypal.me/user/amount` |

Each merchant can keep several receiving accounts, one active per currency (for example Interac
for CAD orders and Zelle for USD orders); the order's currency picks the account. `DEFAULT_RAIL` and `DEFAULT_CURRENCY` set the seeded account; see
[`docs/PAYMENT_RAILS.md`](docs/PAYMENT_RAILS.md) for per-rail setup and bank-alert tips.

Supported currencies: CAD, USD, EUR, GBP, CHF, SEK, NOK, DKK, PLN. Amounts are stored as
64-bit integer minor units (cents), never floats.

## Features

- **No gateway fee.** Money goes payer → merchant bank directly over existing consumer rails.
- **E-mail one-time codes** at checkout (SMTP via nodemailer; logged-only in development).
  Phone numbers are optional and normalized to E.164.
- **Single-slot FIFO queue** per receiving account, with live queue position, so equal-amount
  payments cannot be confused.
- **Payment codes** matched in alerts and statements, plus amount/currency checks.
  Alerts without any reference are rejected unless `ALLOW_ALERTS_WITHOUT_REFERENCE=true`.
- **Observers**: native Android APK (SMS + `NotificationListenerService` for 40 Canadian, US,
  UK and EU banking apps), Gmail API / Gmail web, and Google Messages for Web.
- **Statement reconciliation** from CA/US/UK/EU CSV layouts (`,` or `;`, signed or split
  debit/credit columns, DMY/MDY dates).
- **Selling modes**: online checkout with Cash on Delivery, or in-store counter mode with cash
  and card-at-terminal options.
- **Printable payment stands** (table tent, counter stand, desk badge) with the rail's details
  and, for SEPA, the EPC QR.
- **White-label** checkout: name, colours, logo, footer, per-merchant overrides.
- **Signed webhooks** with retries and delivery IDs; MCP server for local debugging tools.

## Quickstart

Requires **Node.js 24+** (uses the built-in `node:sqlite`). No external database is needed.

```bash
npm install
cp .env.example .env      # set DEFAULT_RAIL, DEFAULT_CURRENCY, DEFAULT_PAYEE_ADDRESS
npm run dev               # or: npm start
```

On first start the gateway creates `data/youpi_pg.sqlite`, runs migrations and seeds a demo
merchant. A database from the old UPI build is upgraded in place.

| Service | URL |
| :--- | :--- |
| Control Center | http://localhost:8090 |
| Merchant Admin | http://localhost:6001 |
| Demo store | http://localhost:5000 |
| Payment API | http://localhost:6100 |
| Checkout portal | http://localhost:7000 |

Run the test suites with `npm test`. For a guided first payment (no phone or e-mail server
needed) and the steps to go live, see **[SETUP.md](SETUP.md)**.

For real e-mail codes set `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` and `OTP_EMAIL_FROM`; without
them the gateway logs codes instead of sending them in development, and sends nothing in
production. Merchant Admin → **Gmail & E-mail Codes** has a connection check and a test-message button.

## Merchant integration

### 1. Add the script

```html
<script
  src="https://pay.yourdomain.com/youpi.js"
  data-youpi-key="YOUR_MERCHANT_PUBLIC_KEY"
  data-currency="CAD"
></script>
```

### 2. Declarative button

```html
<button data-youpi-pay data-order-id="ORDER-1001" data-amount="49.99" data-currency="CAD">
  Pay by bank transfer
</button>
```

### 3. Programmatic API

```javascript
window.Youpi.pay({
  order_id: "ORDER-1001",
  amount: 49.99,
  currency: "CAD",
  name: "Acme Store",
  description: "Pro subscription",
  handler(response) {
    // Browser callbacks update the UI only; they do not prove the money arrived.
    console.log(`Checkout status: ${response.status}; reference: ${response.reference}`);
  },
  onClose() { console.log("Customer closed the payment modal"); },
});
```

Server-side, `POST /api/v1/payments` returns `paymentId`, `checkoutUrl`, `paymentReference` and
`rail`. If `currency` differs from the active receiving account's currency the API returns
`400 CURRENCY_NOT_SUPPORTED_BY_ACCOUNT`. See [`openapi.yaml`](openapi.yaml).

### 4. Verify webhooks

A bank alert produces `OBSERVED_SUCCESS` with `settlementState: "NOT_RECONCILED"`. Only a
matching imported statement line produces `RECONCILED`. `SUCCESS` is used for COD and counter
payments, where it means an order was placed, not that money arrived. For bank transfers,
fulfil on `method: "BANK_TRANSFER"`, `event: "RECONCILED"` and `settlementState: "RECONCILED"`,
then check order, currency, amount and reference against your own records, idempotently.

> Never fulfil from browser events. Verify the HMAC over the **raw** request body before
> parsing JSON.

#### Webhook contract

- `X-Gateway-Signature: sha256=<hex>` — `HMAC-SHA256(webhookSecret, rawBody)`
- `X-Gateway-Signature-V2: sha256=<hex>` — `HMAC-SHA256(webhookSecret, "<timestamp>.<rawBody>")`
- `X-Gateway-Event`, `X-Gateway-Delivery-Id` (stable across retries), `X-Gateway-Timestamp`
  (time of first signing)
- Payload: `event`, `settlementState`, `paymentId`, `orderId`, `amount` (`"49.99"`),
  `amountMinor` (`4999`), `currency`, `method`, `txnRef` (the bank's reference, if any),
  `paymentReference` (the `YP…` code), `verificationTag`, `verificationLevel`, `deliveryId`,
  `timestamp`, `metadata`
- Retries back off for up to an hour and resend the same bytes, so deduplicate on `deliveryId`.
- Reusing an `orderId` with a different amount returns `409 ORDER_AMOUNT_MISMATCH`.

#### Verification snippets

#### Polyglot Webhook Verification Snippets:

##### 1. Node.js (Express)

```javascript
import crypto from "node:crypto";

app.post(
  "/api/youpi-webhook",
  express.raw({ type: "application/json" }),
  (req, res) => {
    const signature = req.headers["x-gateway-signature"] || "";
    const secret = process.env.YOUPI_WEBHOOK_SECRET;
    const expected =
      "sha256=" +
      crypto.createHmac("sha256", secret).update(req.body).digest("hex");

    if (
      signature.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return res.status(401).json({ error: "Invalid webhook signature" });
    }

    const payload = JSON.parse(req.body.toString("utf8"));
    if (payload.event === "RECONCILED" && payload.method === "BANK_TRANSFER" && payload.settlementState === "RECONCILED") {
      // Validate order, currency, expected amount and reference; deduplicate before fulfillment.
    }
    res.status(200).json({ received: true });
  },
);
```

##### 2. Python (FastAPI)

```python
import hmac, hashlib, json
from fastapi import FastAPI, Request, HTTPException

app = FastAPI()

@app.post("/api/youpi-webhook")
async def youpi_webhook(request: Request):
    raw_body = await request.body()
    signature = request.headers.get("X-Gateway-Signature", "")
    secret = request.app.state.webhook_secret.encode("utf-8")

    expected = "sha256=" + hmac.new(secret, raw_body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")

    payload = json.loads(raw_body.decode("utf-8"))
    if (payload.get("event") == "RECONCILED" and payload.get("method") == "BANK_TRANSFER"
            and payload.get("settlementState") == "RECONCILED"):
        # Validate order, currency, expected amount and reference; deduplicate before fulfillment.
        pass
    return {"received": True}
```

##### 3. PHP

```php
<?php
$rawPayload = file_get_contents('php://input');
$signature = $_SERVER['HTTP_X_GATEWAY_SIGNATURE'] ?? '';
$secret = getenv('YOUPI_WEBHOOK_SECRET');

$expected = 'sha256=' . hash_hmac('sha256', $rawPayload, $secret);

if (!hash_equals($expected, $signature)) {
    http_response_code(401);
    exit(json_encode(['error' => 'Invalid webhook signature']));
}

$payload = json_decode($rawPayload, true);
if (($payload['event'] ?? '') === 'RECONCILED' && ($payload['method'] ?? '') === 'BANK_TRANSFER'
    && ($payload['settlementState'] ?? '') === 'RECONCILED') {
    // Validate order, currency, expected amount and reference; deduplicate before fulfillment.
}

http_response_code(200);
echo json_encode(['received' => true]);
?>
```

##### 4. Go (`net/http`)

```go
package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
)

func youpiWebhookHandler(w http.ResponseWriter, r *http.Request) {
	rawBody, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "Cannot read body", http.StatusBadRequest)
		return
	}
	defer r.Body.Close()

	signature := r.Header.Get("X-Gateway-Signature")
	secret := []byte(os.Getenv("YOUPI_WEBHOOK_SECRET"))

	mac := hmac.New(sha256.New, secret)
	mac.Write(rawBody)
	expected := "sha256=" + hex.EncodeToString(mac.Sum(nil))

	if !hmac.Equal([]byte(signature), []byte(expected)) {
		http.Error(w, "Invalid webhook signature", http.StatusUnauthorized)
		return
	}

	var payload struct {
		Event       string `json:"event"`
		Method      string `json:"method"`
		SettlementState string `json:"settlementState"`
		OrderId     string `json:"orderId"`
		TxnRef      string `json:"txnRef"`
		Amount      string `json:"amount"`
		AmountMinor int64  `json:"amountMinor"`
	}
	if err := json.Unmarshal(rawBody, &payload); err == nil && payload.Event == "RECONCILED" && payload.Method == "BANK_TRANSFER" && payload.SettlementState == "RECONCILED" {
		// Validate order, currency, expected amount and reference; deduplicate before fulfillment.
	}

	w.WriteHeader(http.StatusOK)
	w.Write([]byte(`{"received":true}`))
}
```


## Observers

| Observer | What it reads | Setup |
| :--- | :--- | :--- |
| Android APK (`apps/android-observer-app`) | Bank SMS (short codes / alphanumeric sender IDs) and push notifications from allow-listed banking apps | Install on a phone that receives the account's alerts, pair by QR in Merchant Admin. Rebuild with `npm run build:android:apk` after changing the allowlist. |
| Gmail (`apps/gmail-observer`, port 6003) | Credit-alert e-mails from trusted bank domains (RBC, TD, Scotiabank, BMO, CIBC, Desjardins, Chase, BofA, Wells Fargo, Monzo, Revolut, Wise, N26, ING, bunq, …) | Google OAuth2 or Gmail web via Chrome CDP. Add domains with `ADDITIONAL_BANK_EMAIL_DOMAINS`. |
| Google Messages (`apps/sms-observer`, port 6002) | Bank SMS mirrored to Messages for Web | Pair in Chrome via CDP. |

Personal phone numbers are never trusted as SMS senders; alerts must come from bank short codes
or alphanumeric sender IDs. See [`docs/OBSERVERS_SETUP.md`](docs/OBSERVERS_SETUP.md).

## Services

| Service | Port | Directory |
| :--- | :---: | :--- |
| Payment API | 6100 | `apps/payment-api` |
| Checkout portal | 7000 | `apps/checkout-portal` |
| Merchant Admin | 6001 | `apps/merchant-admin` |
| Demo store | 5000 | `apps/coin-wallet-store` |
| Control Center | 8090 | `apps/control-center` |
| SMS observer | 6002 | `apps/sms-observer` |
| Gmail observer | 6003 | `apps/gmail-observer` |
| Android observer | — | `apps/android-observer-app` |

Shared code lives in `packages/common` (money, rails, bank-alert parser, banking-app allowlist),
`packages/core` (queue, verification pipeline, attribution, statements, stands),
`packages/db` (SQLite + Postgres schema, migrations, repositories), the merchant and observer
SDKs, and `packages/youpi-mcp`.

## Documentation

| Document | Contents |
| :--- | :--- |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | System design and invariants |
| [`docs/PAYMENT_RAILS.md`](docs/PAYMENT_RAILS.md) | Per-rail setup, payment codes, alert formats |
| [`docs/INSTALLATION.md`](docs/INSTALLATION.md) | Installation |
| [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) | Environment variables |
| [`docs/OBSERVERS_SETUP.md`](docs/OBSERVERS_SETUP.md) | Android, Gmail and Google Messages observers |
| [`docs/ANDROID_MOBILE_APP.md`](docs/ANDROID_MOBILE_APP.md) | Android observer app |
| [`docs/MERCHANT_INTEGRATION.md`](docs/MERCHANT_INTEGRATION.md) | SDK, API and webhooks |
| [`docs/PAYMENT_QR_STAND_GUIDE.md`](docs/PAYMENT_QR_STAND_GUIDE.md) | Printable payment stands |
| [`docs/WHITE_LABEL.md`](docs/WHITE_LABEL.md) | Branding |
| [`docs/OPERATIONS_TROUBLESHOOTING.md`](docs/OPERATIONS_TROUBLESHOOTING.md) | Operations |
| [`openapi.yaml`](openapi.yaml) | REST API specification |

## License

See [`LICENSE`](LICENSE). A licence to use the code is not regulatory approval, bank approval or
a security certification.
