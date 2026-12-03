# Payment stands

A payment stand is a printed card or an on-screen page at the till that tells walk-in customers
how to pay the merchant by bank transfer. The checkout portal generates both from the active
receiving account's rail, so the same stand works for Interac e-Transfer, Zelle, SEPA, UK Faster
Payments, Cash App, Venmo and PayPal.me.

## What a stand shows

| Rail | Printed details | QR code |
| :--- | :--- | :--- |
| Interac e-Transfer (CA) | Recipient e-mail or mobile, "send by Interac e-Transfer" | None (Interac has no payment QR standard); the address is printed large |
| Zelle (US) | Recipient e-mail or mobile | None |
| SEPA (EU) | IBAN, BIC, account name | EPC069-12 "GiroCode" QR that European banking apps scan into a pre-filled transfer |
| Faster Payments (UK) | Account name, sort code, account number | None |
| Cash App / Venmo / PayPal.me | `$cashtag`, `@username` or paypal.me name | QR of the https payment link |

A contact phone (`MERCHANT_CONTACT_PHONE`, or `phone=`) can be printed at the bottom.

## Generate a stand

Merchant Admin → **Stand studio** previews and prints stands for the active account. The same
pages can be opened directly on the checkout portal:

| Route | Purpose |
| :--- | :--- |
| `GET /stand` | Live counter screen for a tablet or customer-facing monitor |
| `GET /stand/print` | Printable stand |
| `GET /stand/qr.svg` | The QR on its own (404 for rails without a QR) |

Query parameters (all optional; defaults come from the active account and `.env`):

| Parameter | Meaning |
| :--- | :--- |
| `rail` | `INTERAC`, `ZELLE`, `SEPA`, `FASTER_PAYMENTS`, `CASHAPP`, `VENMO`, `PAYPAL_ME` |
| `address` | Receiving address (`vpa` is still accepted as an alias for old links) |
| `currency` | ISO-4217 code; must be one the rail supports |
| `name` / `payee` | Payee name to print |
| `bic`, `sortCode` | SEPA BIC / UK sort code |
| `phone` | Contact phone, printed in international format |
| `color` | Accent colour (hex) |
| `format` | `table-tent` (default), `counter-stand`, `desk-badge` |
| `theme` | `standard` or `dark` |
| `amount`, `mode=static` | Fixed amount for the counter screen, or an open amount |

Invalid input (an IBAN that fails the mod-97 check, an unsupported currency) returns `400`.

Example, a SEPA table tent:

```
http://localhost:7000/stand/print?rail=SEPA&address=DE89370400440532013000&bic=COBADEFFXXX&name=Caf%C3%A9%20Luna&currency=EUR
```

## Counter screen (`/stand`)

Open `/stand` on a tablet or spare phone at the till.

- **Fixed amount:** the cashier enters the bill total. The screen creates a payment session and
  shows the order code (`YP…`) to put in the transfer's message or reference. For SEPA and the
  deep-link rails the QR carries the amount; for Interac, Zelle and Faster Payments the amount
  is shown in large type next to the recipient details. The screen polls the session and turns
  green when an observer matches the payment.
- **Open amount:** `mode=static` shows the details without an amount or order code. Such
  payments have no code to match on, so they are not auto-confirmed (references are
  fail-closed); reconcile them against the bank statement.
- **Announcements:** a matched payment is announced aloud ("Payment of $35.00 received.") through
  the browser's speech synthesis.

## Printing

| Format | Size | Use |
| :--- | :--- | :--- |
| `table-tent` | A6 / 4×6 in, folded | Café tables, counters |
| `counter-stand` | A5 / 5×7 in in an acrylic holder | Till |
| `desk-badge` | 3.5×2 in | Small counters, card holders |

Print at 100% scale. Laminated or acrylic-covered prints stay scannable; avoid glossy finishes
directly over a QR under strong lights. Test-scan a SEPA QR with two different banking apps before
putting it out.

## Pair the alert phone

Stands only tell customers how to pay. To have payments confirmed automatically, pair a phone
that receives the account's alerts: install the Android observer, allow SMS and notification
access, and scan the pairing QR in Merchant Admin. See
[`OBSERVERS_SETUP.md`](OBSERVERS_SETUP.md).

## Good practice

- Make sure the printed payee name matches the bank account name; UK Confirmation of Payee and
  many EU banks (Verification of Payee) show the payer a warning when it does not.
- Turn on Interac autodeposit so counter payments land without a security question.
- Replace stands when you change receiving accounts; old cards keep sending money to the old
  account.
- Watch for altered or covered-over stands, a common fraud pattern with printed payment details.
