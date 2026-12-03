# Payment rails

YOUPI never moves money. Each checkout tells the payer how to send an ordinary bank transfer to
the merchant's own account, and the observers match the bank's credit alert back to the order.
This page covers how each rail is configured and what the gateway expects to see in the alerts.

## Concepts

**Receiving account.** A merchant keeps one or more receiving accounts. One can be active **per
currency**, and each has a `rail`, a `currency`, a `payee_address` and optional `rail_details`
(BIC, sort code). The order's currency picks the account: a CAD order goes to the active CAD
account (say Interac), a USD order to the active USD account (say Zelle). An order in a currency
with no active account is refused with `CURRENCY_NOT_SUPPORTED_BY_ACCOUNT` and the list of
accepted currencies. Manage them in Merchant Admin → Receiving accounts, or with
`/api/v1/admin/receiving-accounts`. `GET /api/v1/admin/rails` lists the rails and the fields each
one needs.

**Single-slot queue.** Only one payment can be outstanding per receiving account. Other buyers
wait in a FIFO queue. This, together with the payment code, keeps two payments of the same
amount from being confused.

**Payment code.** Every session gets a code such as `YP7K3M9Q` (`PAYMENT_REFERENCE_PREFIX` plus
six Crockford base-32 characters, which avoids look-alike letters). The checkout asks the payer
to put it in the transfer's message, memo or reference field. When an alert or statement line
quotes a code, it must be the code of the session it is matched to; a different code is rejected
as `PAYMENT_REFERENCE_MISMATCH`.

**Fail-closed references.** An alert must carry a bank reference or a payment code. Alerts with
neither are rejected (`MISSING_REFERENCE`) unless `ALLOW_ALERTS_WITHOUT_REFERENCE=true`. Turn that
on only for a bank whose alerts never include one, and rely on statement reconciliation instead.

**Currency.** Payments default to the active account's currency. Creating a payment in another
currency returns `400 CURRENCY_NOT_SUPPORTED_BY_ACCOUNT`. An alert in a different currency from
the session is rejected as `CURRENCY_MISMATCH`. A bare `$` matches both CAD and USD; banks that
write `CAD`, `USD`, `CA$` or `US$` are checked strictly.

**One observer, several accounts.** A single Gmail inbox or phone can watch for both Interac and
Zelle alerts. Each alert is checked against the right account automatically: first by the order
code it quotes, then by the rail it names ("Zelle", "Interac e-Transfer"), then by an explicit
currency (USD, CAD). Alerts are only ever moved between active accounts of the same merchant.

## Rails

### Interac e-Transfer (Canada, CAD)

- **Address:** the e-mail address or mobile number registered for Interac e-Transfer.
- **Turn on autodeposit** for that address. Without it, each transfer waits for a manual
  security-question deposit and the alert arrives late or not at all.
- **Payer steps:** send exactly the amount to the address and paste the code in *Message*.
- **Alerts:** most Canadian banks send an e-mail and/or push notification such as
  "JOHN DOE sent you $49.99 (CAD) and the money has been automatically deposited", often with a
  reference like `C1AbCdEfGhIj`. French-language alerts ("Vous avez reçu 49,99 $") are supported.
- Interac sets per-transfer and daily limits that vary by bank.

### Zelle (United States, USD)

- **Address:** the e-mail or US mobile number enrolled in Zelle.
- **Payer steps:** send exactly the amount and put the code in the memo.
- **Alerts:** "JOHN DOE sent you $49.99 with Zelle", usually with a confirmation number. Not
  every bank includes the memo in its alert; if yours does not, matching relies on the
  confirmation number and statement import.
- Zelle is intended for people you know. Business use generally requires a Zelle-enabled
  business account.

### SEPA / SEPA Instant (EU and EEA, EUR)

- **Address:** the IBAN (validated with the ISO 13616 mod-97 check). Add the BIC in
  `rail_details.bic` if you want it shown and encoded.
- **QR code:** the checkout shows an EPC069-12 "GiroCode" QR (service tag `BCD`, version 002,
  UTF-8, `SCT`) carrying the IBAN, BIC, name, amount and the code as unstructured remittance.
  Most European banking apps scan it into a pre-filled transfer.
- **Payer steps:** scan or type the details, choose *Instant* if offered, use the code as the
  payment reference.
- **Alerts:** German, Dutch, French, Spanish and Italian credit wording is recognised
  ("Gutschrift", "bijgeschreven", "virement entrant", "abono", "accredito"), as are decimal commas
  (`49,99 €`). Debit wording is checked first, so "Lastschrift" or "afgeschreven" never counts as
  a payment.

### UK Faster Payments (GBP)

- **Address:** the 8-digit account number, with the sort code in `rail_details.sortCode`.
- **Payer steps:** pay by sort code and account number, using the code as the reference.
  Confirmation of Payee will show the payer the account name, so the payee name on the receiving
  account should match the bank's records.
- **Alerts:** app notifications like "You received £49.99 from JOHN DOE. Reference: YP7K3M9Q"
  (Monzo, Starling, Revolut and others).

### Cash App, Venmo, PayPal.me (deep links)

- **Address:** `$cashtag`, `@username` or the paypal.me username.
- The checkout shows an https link pre-filled with the amount (and the note, where the service
  supports it), plus a QR of that link for desktop buyers.
- These are peer-to-peer services with their own terms on business use and seller fees. Payment
  codes in the note are only matched if the app's notification or e-mail includes the note.

## Alert parsing rules

- Amount: the number next to "received / credited / sent you / deposited / Gutschrift / …" wins.
  Balances ("Avl bal", "available balance", "Kontostand") are stripped first. Negative amounts
  (`-50.00`, `$-50.00`, `(50.00)`) are rejected.
- Sender trust: e-mail alerts must come from a trusted bank domain (built-in Canadian, US, UK and
  EU list plus `ADDITIONAL_BANK_EMAIL_DOMAINS`). SMS must come from a 3–6 digit short code or an
  alphanumeric sender ID; ordinary 7+ digit phone numbers are rejected.
- Notifications: only packages in the banking-app allowlist (`packages/common/src/banking-apps.js`
  plus `ADDITIONAL_NOTIFICATION_PACKAGES`) are accepted. After changing it run
  `npm run sync:android-allowlist` and rebuild the APK.

## Statement reconciliation

Import the bank's CSV in Merchant Admin. The parser accepts comma or semicolon separators,
quoted fields, a signed amount column or separate debit/credit columns, and common header names
in English, French and German. Dates such as `03/04/2026` are read as MDY or DMY from the rest of
the file, or forced with `STATEMENT_DATE_ORDER`. `STATEMENT_TIMEZONE` sets the calendar day used
for matching. A credit line reconciles a session when the amount, the account currency and either
the payment code or the bank reference match.
