import { toMinor, canonicalizeAmountString } from './money.js';
import { extractPaymentReferences } from './rails.js';

/**
 * Shared parsing primitives for incoming-credit alerts from banks and payment apps in
 * Canada, the United States, the United Kingdom and the euro area:
 *
 *   - Interac e-Transfer deposit notices (bank SMS / push / notify@payments.interac.ca)
 *   - Zelle, Cash App, Venmo and PayPal "you received money" alerts
 *   - SEPA / SEPA Instant and UK Faster Payments incoming-transfer notifications
 *
 * Every function here is pure and bounded: inputs are capped and whitespace-collapsed
 * before any regex runs so that a hostile 1 MB "notification" cannot stall the event loop.
 */

export const MAX_ALERT_SCAN_CHARS = 8192;

// ---------------------------------------------------------------------------
// Trusted senders
// ---------------------------------------------------------------------------

/**
 * E-mail domains that send genuine incoming-payment alerts. A sender matches when its
 * domain equals an entry or is a subdomain of one (ealerts.bankofamerica.com matches
 * bankofamerica.com). Add your own bank with ADDITIONAL_BANK_EMAIL_DOMAINS.
 */
export const TRUSTED_ALERT_EMAIL_DOMAINS = Object.freeze({
  CA: Object.freeze([
    'payments.interac.ca', 'interac.ca', 'rbc.com', 'td.com', 'tdcanadatrust.com', 'scotiabank.com',
    'bmo.com', 'cibc.com', 'cibc.ca', 'desjardins.com', 'nbc.ca', 'bnc.ca', 'tangerine.ca',
    'simplii.com', 'eqbank.ca', 'pcfinancial.ca', 'wealthsimple.com', 'koho.ca', 'atb.com',
    'servus.ca', 'meridiancu.ca', 'vancity.com', 'coastcapitalsavings.com', 'laurentianbank.ca'
  ]),
  US: Object.freeze([
    'zellepay.com', 'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'citibank.com',
    'capitalone.com', 'usbank.com', 'pnc.com', 'truist.com', 'ally.com', 'chime.com', 'discover.com',
    'schwab.com', 'navyfederal.org', 'tdbank.com', 'natbank.com', 'bmoharris.com', 'citizensbank.com', 'fifththird.com', 'regions.com',
    'huntington.com', 'key.com', 'keybank.com', 'square.com', 'cash.app', 'venmo.com'
  ]),
  UK: Object.freeze([
    'monzo.com', 'starlingbank.com', 'barclays.co.uk', 'barclays.com', 'hsbc.co.uk', 'lloydsbank.co.uk',
    'lloydsbank.com', 'natwest.com', 'santander.co.uk', 'nationwide.co.uk', 'halifax.co.uk', 'tsb.co.uk',
    'metrobankonline.co.uk', 'firstdirect.com'
  ]),
  EU: Object.freeze([
    'n26.com', 'bunq.com', 'ing.de', 'ing.nl', 'ing.be', 'ing.com', 'abnamro.nl', 'rabobank.nl',
    'deutsche-bank.de', 'db.com', 'commerzbank.de', 'sparkasse.de', 'dkb.de', 'comdirect.de', 'postbank.de',
    'bnpparibas.com', 'societegenerale.fr', 'credit-agricole.fr', 'lcl.fr', 'boursorama.fr',
    'intesasanpaolo.com', 'unicredit.it', 'bbva.es', 'santander.es', 'caixabank.es', 'bancsabadell.com',
    'kbc.be', 'belfius.be', 'qonto.com', 'nordea.com', 'danskebank.com', 'seb.se', 'swedbank.se'
  ]),
  GLOBAL: Object.freeze([
    'paypal.com', 'paypal.ca', 'paypal.co.uk', 'paypal.de', 'paypal.fr', 'paypal.it', 'paypal.es',
    'paypal.nl', 'wise.com', 'transferwise.com', 'revolut.com'
  ])
});

function extraEmailDomainsFromEnv() {
  return String(process.env?.ADDITIONAL_BANK_EMAIL_DOMAINS || '')
    .split(',')
    .map(s => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(s => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s));
}

export function getTrustedAlertEmailDomains() {
  return Array.from(new Set([
    ...Object.values(TRUSTED_ALERT_EMAIL_DOMAINS).flat(),
    ...extraEmailDomainsFromEnv()
  ]));
}

/** Extracts the bare address from `Name <addr@x.com>` or `addr@x.com`. */
export function extractEmailAddress(sender) {
  const s = String(sender || '');
  const lt = s.indexOf('<');
  const gt = s.lastIndexOf('>');
  return (lt !== -1 && gt > lt ? s.slice(lt + 1, gt) : s).trim().toLowerCase();
}

/**
 * @param {string} sender e-mail address or `Name <address>`
 * @returns {boolean}
 */
export function isTrustedAlertEmailSender(sender) {
  const email = extractEmailAddress(sender);
  const domain = email.includes('@') ? email.split('@').pop() : email;
  if (!domain) return false;
  return getTrustedAlertEmailDomains().some(d => domain === d || domain.endsWith(`.${d}`));
}

/**
 * Bank SMS sender check. Genuine bank alerts come from alphanumeric sender IDs
 * ("Revolut", "BARCLAYS", "RBC") or short codes (3-6 digits, used across Canada and the
 * US). Full-length phone numbers are personal senders and are not trusted.
 * @param {string} sender
 */
export function isLikelyBankSmsSender(sender) {
  const clean = String(sender || '').trim();
  if (!clean) return false;
  const compact = clean.replace(/[\s+().-]/g, '');
  if (/^\d+$/.test(compact)) {
    return compact.length >= 3 && compact.length <= 6;
  }
  return /[a-zA-Z]/.test(clean) && /^[a-zA-Z0-9 _\-.&]{2,64}$/.test(clean);
}

/** True when the SMS sender is a full-length (personal) phone number. */
export function isPersonalPhoneSender(sender) {
  const compact = String(sender || '').trim().replace(/[\s+().-]/g, '');
  return /^\d{7,}$/.test(compact);
}

// ---------------------------------------------------------------------------
// Text normalization
// ---------------------------------------------------------------------------

export function prepareAlertText(text) {
  return String(text || '').slice(0, MAX_ALERT_SCAN_CHARS).replace(/[\s  ]+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Credit / debit detection
// ---------------------------------------------------------------------------

const CREDIT_RE = new RegExp([
  // English
  'credited', 'received', 'deposited', 'deposit of', 'money in', 'incoming (?:payment|transfer)',
  'sent you', 'paid you', "you(?:'ve| have)? got money", 'has been (?:automatically )?deposited',
  'auto-?deposit(?:ed)?', 'payment received', 'transfer received', 'added to your (?:account|balance|wallet)',
  // French (Quebec / France / Belgium)
  'reçu', 'recu', 'vous a envoyé', 'a été déposé', 'déposé', 'crédité', 'virement entrant',
  // German
  'gutschrift', 'gutgeschrieben', 'eingegangen', 'zahlungseingang', 'erhalten',
  // Dutch
  'ontvangen', 'bijgeschreven',
  // Spanish / Italian
  'recibido', 'recibiste', 'abono', 'ingreso recibido', 'accredito', 'accreditato', 'ricevuto'
].map(s => `\\b${s}`).join('|'), 'i');

const DEBIT_RE = new RegExp([
  'debited', 'withdrawn', 'withdrawal', 'deducted', 'spent', 'purchase', 'you sent', 'you have sent',
  "you've sent", 'you paid', 'payment sent', 'transfer sent', 'card transaction', 'direct debit',
  'débité', 'retrait', 'prélèvement', 'vous avez envoyé', 'abgebucht', 'lastschrift', 'belastet',
  'afgeschreven', 'cargo', 'addebito'
].map(s => `\\b${s}`).join('|'), 'i');

/**
 * True when the alert reports money arriving. A debit phrase that appears before the
 * first credit phrase means the alert is about money leaving ("You sent $20 ... deposited
 * to Jane"), so it is refused; a debit mentioned after the credit ("$500 received. $1 fee
 * debited") does not cancel the credit.
 * @param {string} text
 */
export function isIncomingCreditAlert(text) {
  const t = prepareAlertText(text);
  const creditIdx = t.search(CREDIT_RE);
  if (creditIdx === -1) return false;
  const debitIdx = t.search(DEBIT_RE);
  return debitIdx === -1 || creditIdx < debitIdx;
}

export function hasCreditIndicator(text) {
  return CREDIT_RE.test(prepareAlertText(text));
}

// ---------------------------------------------------------------------------
// Amount + currency extraction
// ---------------------------------------------------------------------------

// Currency tokens, longest first so "CA$" wins over "$".
const CUR = String.raw`(?:CA\$|C\$|CAD\$|US\$|USD|CAD|EUR|GBP|CHF|SEK|NOK|DKK|PLN|zł|\$|€|£)`;
// Amount: grouped thousands (1,234 / 1.234 / 1 234) or plain digits, optional 1-2 decimals.
const NUM = String.raw`((?:\d{1,3}(?:[,.' ]\d{3})+|\d{1,12})(?:[.,]\d{1,2})?)(?![\d])`;

const BALANCE_RE = new RegExp(
  String.raw`\b(?:(?:avail(?:able)?|avl|ledger|current|new|total|account|acct|closing|remaining)\s)?(?:bal(?:ance)?|solde|kontostand|saldo|guthaben)\b[^\d$€£]{0,20}` +
  String.raw`(?:${CUR}\s?)?(?:\d{1,3}(?:[,.' ]\d{3})+|\d{1,12})(?:[.,]\d{1,2})?(?:\s?${CUR})?`,
  'gi'
);
const LIMIT_RE = new RegExp(
  String.raw`\b(?:credit\s)?limit\b[^\d$€£]{0,20}(?:${CUR}\s?)?(?:\d{1,3}(?:[,.' ]\d{3})+|\d{1,12})(?:[.,]\d{1,2})?`,
  'gi'
);

const CREDIT_PROXIMITY = String.raw`(?:credited(?: with| by| for)?|received|deposited|deposit of|sent you|paid you|money in|incoming(?: payment| transfer)?(?: of)?|gutschrift(?: über| von)?|eingegangen|erhalten|reçu|recu|crédité de|virement de|ontvangen|recibido|ricevuto|accredito di)`;

const PROXIMITY_RE = new RegExp(`${CREDIT_PROXIMITY}\\s?:?\\s?(${CUR})?\\s?${NUM}\\s?\\(?(${CUR})?\\)?`, 'i');
const PREFIX_RE = new RegExp(`(${CUR})\\s?${NUM}\\s?\\(?(${CUR})?\\)?`, 'i');
const SUFFIX_RE = new RegExp(`(?:^|[^\\w.,])${NUM}\\s?(${CUR})`, 'i');
const STANDALONE_RE = /\b(\d{1,6}[.,]\d{2})(?!\d)/;

/**
 * Maps a currency token found next to an amount to an ISO code. A bare "$" is returned
 * as "$" because it is ambiguous between CAD and USD.
 * @param {string | undefined} token
 * @returns {string | null}
 */
export function currencyFromToken(token) {
  if (!token) return null;
  const t = token.trim().toUpperCase();
  if (t === 'CA$' || t === 'C$' || t === 'CAD$' || t === 'CAD') return 'CAD';
  if (t === 'US$' || t === 'USD') return 'USD';
  if (t === '€' || t === 'EUR') return 'EUR';
  if (t === '£' || t === 'GBP') return 'GBP';
  if (t === 'ZŁ' || t === 'PLN') return 'PLN';
  if (['CHF', 'SEK', 'NOK', 'DKK'].includes(t)) return t;
  if (t === '$') return '$';
  return null;
}

function pickCurrency(...tokens) {
  let ambiguous = null;
  for (const tok of tokens) {
    const c = currencyFromToken(tok);
    if (c && c !== '$') return c;
    if (c === '$') ambiguous = '$';
  }
  return ambiguous;
}

/**
 * True when the number at `index` is written as negative ("-50.00", "$-50.00", "-$50",
 * "(50.00)"), which on a bank alert means money leaving the account.
 */
function isNegatedAt(text, index) {
  const before = text.slice(Math.max(0, index - 6), index).replace(/(?:CA|US|C)?\$|€|£|\b(?:CAD|USD|EUR|GBP)\b|\s/gi, '');
  return /[-−(]$/.test(before);
}

function buildAmountResult(rawNum, currency) {
  const canonical = canonicalizeAmountString(rawNum);
  if (!canonical) return null;
  try {
    const amountMinor = toMinor(canonical);
    if (amountMinor > 100000000000n) return null;
    return { amountStr: canonical, amountMinor, currency: currency || null };
  } catch {
    return null;
  }
}

/**
 * Extracts the credited amount and its currency from an alert, ignoring balances and
 * credit limits. Handles "$1,234.56", "1.234,56 €", "€12,50", "CAD 50.00",
 * "$25.00 (CAD)", "£5", "received 20.00".
 *
 * @param {string} text
 * @returns {{ amountStr: string, amountMinor: bigint, currency: string | null } | null}
 *   currency is an ISO code, "$" when only a dollar sign was present, or null.
 */
export function extractAlertAmount(text) {
  if (!text || typeof text !== 'string') return null;
  const t = prepareAlertText(text).replace(BALANCE_RE, ' ').replace(LIMIT_RE, ' ');

  let m = t.match(PROXIMITY_RE);
  if (m) {
    const numPos = (m.index ?? 0) + m[0].indexOf(m[2]);
    if (isNegatedAt(t, numPos)) return null;
    const r = buildAmountResult(m[2], pickCurrency(m[1], m[3]) || detectCurrencyNear(t, m.index ?? 0));
    if (r) return r;
  }
  // Prefix ("$50.00") and suffix ("50,00 $", "12.50 EUR") forms: take whichever amount
  // appears first, so a French "50,00 $ le 2025-01-01" never reads the date as the amount.
  const pm = t.match(PREFIX_RE);
  const sm = t.match(SUFFIX_RE);
  const candidates = [];
  if (pm) candidates.push({ pos: (pm.index ?? 0) + pm[0].indexOf(pm[2]), num: pm[2], cur: pickCurrency(pm[1], pm[3]), order: 0 });
  if (sm) candidates.push({ pos: (sm.index ?? 0) + sm[0].indexOf(sm[1]), num: sm[1], cur: pickCurrency(sm[2]), order: 1 });
  candidates.sort((a, b) => a.pos - b.pos || a.order - b.order);
  for (const c of candidates) {
    if (isNegatedAt(t, c.pos)) return null;
    const r = buildAmountResult(c.num, c.cur);
    if (r) return r;
  }
  m = t.match(STANDALONE_RE);
  if (m) {
    if (isNegatedAt(t, m.index ?? 0)) return null;
    const r = buildAmountResult(m[1], detectCurrency(t));
    if (r) return r;
  }
  return null;
}

function detectCurrencyNear(text, index) {
  return detectCurrency(text.slice(Math.max(0, index - 10), index + 60));
}

/**
 * Detects the currency an alert is denominated in, or "$" when only a dollar sign is
 * present, or null when there is no currency marker at all.
 * @param {string} text
 */
export function detectCurrency(text) {
  const t = prepareAlertText(text);
  const explicit = t.match(/\b(CAD|USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN)\b|CA\$|C\$|US\$|€|£|zł/i);
  if (explicit) return currencyFromToken(explicit[0]);
  if (/\$/.test(t)) return '$';
  return null;
}

/** True when the alert carries any currency marker (symbol or ISO code). */
export function hasCurrencyIndicator(text) {
  return detectCurrency(text) !== null;
}

/**
 * Whether a currency read from an alert is compatible with the session's currency.
 * A bare "$" matches CAD and USD sessions; an alert with no marker matches anything
 * (the stage-3 parser separately requires some currency marker to be present).
 * @param {string | null} alertCurrency
 * @param {string} sessionCurrency
 */
export function currencyMatches(alertCurrency, sessionCurrency) {
  const expected = String(sessionCurrency || '').toUpperCase();
  if (!alertCurrency) return true;
  if (alertCurrency === '$') return expected === 'CAD' || expected === 'USD';
  return alertCurrency.toUpperCase() === expected;
}

// ---------------------------------------------------------------------------
// References and sender
// ---------------------------------------------------------------------------

const REFERENCE_RES = [
  /\b(?:reference|ref)\s*(?:number|no\.?|num(?:ber)?|#)\s*[:#=-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{5,34})/i,
  /\bconfirmation\s*(?:number|no\.?|code|#)?\s*[:#=-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{5,34})/i,
  /\b(?:transaction|txn|trans)\s*(?:id|number|no\.?|ref(?:erence)?|#)\s*[:#=-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{5,34})/i,
  /\b(?:end[- ]to[- ]end(?:\s*id)?|e2e\s*id|trace\s*(?:number|no\.?|id))\s*[:#=-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{5,34})/i,
  /\b(?:referenz(?:nummer)?|référence|referencia|riferimento|kenmerk)\s*[:#=-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{5,34})/i,
  /\b(?:reference|ref)\s*[:#=.-]\s*([A-Za-z0-9][A-Za-z0-9_-]{5,34})/i,
  /\b(?:reference|ref)\s+(?=[A-Za-z0-9_-]*\d)([A-Za-z0-9][A-Za-z0-9_-]{5,34})/i
];

/**
 * Extracts the bank- or network-issued reference (Interac reference number, Zelle
 * confirmation, SEPA transaction / end-to-end ID, Faster Payments reference). Gateway
 * payment codes (e.g. YP7K3Q9M) are skipped when another reference is present, because
 * those identify the order, not the bank transaction.
 * @param {string} text
 * @returns {string | null}
 */
export function extractBankReference(text) {
  const t = prepareAlertText(text);
  const gatewayCodes = new Set(extractPaymentReferences(t));
  let fallback = null;
  for (const re of REFERENCE_RES) {
    const global = new RegExp(re.source, 'gi');
    let m;
    while ((m = global.exec(t)) !== null) {
      const candidate = m[1].trim();
      if (!/\d/.test(candidate) && candidate.length < 8) continue; // skip words like "number"
      if (gatewayCodes.has(candidate.toUpperCase())) {
        fallback = fallback || candidate;
        continue;
      }
      return candidate;
    }
  }
  return fallback;
}

const EMAIL_IN_TEXT_RE = /[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,253}\.[a-zA-Z]{2,24}/;

/**
 * Extracts who sent the money: an e-mail / phone handle when present, otherwise the
 * sender's display name ("JOHN DOE sent you $50.00", "from Jane Smith").
 * @param {string} text
 * @returns {string | null}
 */
export function extractSenderHandle(text) {
  const t = prepareAlertText(text);
  const fromEmail = t.match(new RegExp(`\\b(?:from|by|de|von|van)\\s+(?:[^<\\s]+\\s+){0,4}<?(${EMAIL_IN_TEXT_RE.source})`, 'i'));
  if (fromEmail) return fromEmail[1].replace(/[.,;]+$/, '').toLowerCase();
  const sentYou = t.match(/(?:^|[.:!]\s)([A-Z][A-Za-z'-]*(?:\s[A-Z][A-Za-z'-]*){0,3})\s(?:has\s)?(?:sent|paid)\syou\b/);
  if (sentYou) return sentYou[1].trim();
  const fromName = t.match(/\b(?:from|de|von|van)\s([A-Z][A-Za-z'-]+(?:\s[A-Z][A-Za-z'-]+){0,3})/);
  if (fromName) return fromName[1].trim();
  return null;
}

/**
 * Masks personal identifiers (account numbers, IBANs, e-mails, phone numbers, long
 * references) for operational logs.
 * @param {string} str
 */
export function redactSensitiveData(str) {
  if (!str || typeof str !== 'string') return str;
  return str
    .replace(/\b([A-Z]{2}\d{2})[A-Z0-9 ]{8,30}([A-Z0-9]{4})\b/g, '$1 **** $2')
    .replace(/(?:a\/c|account|acct|compte|konto)[\s:#.no]*([xX*]*\d{4}|\d{6,18})/gi, 'Acct ****')
    .replace(/\b([a-zA-Z0-9])[a-zA-Z0-9._%+-]*@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g, '$1***@$2')
    .replace(/(\+?\d{1,3}[\s.-]?)?\(?(\d{3})\)?[\s.-]?\d{3}[\s.-]?(\d{4})\b/g, '***-***-$3')
    .replace(/\b([A-Za-z0-9]{3})[A-Za-z0-9]{6,}([A-Za-z0-9]{3})\b/g, (m, a, b) => (/\d/.test(m) ? `${a}****${b}` : m));
}

// ---------------------------------------------------------------------------
// One-shot parser
// ---------------------------------------------------------------------------

/**
 * Parses a bank / payment-app alert into a canonical credit observation, or returns null
 * when the text is not an incoming credit with a readable amount.
 *
 * @param {string} text
 * @param {{ timestamp?: Date | string | number }} [options]
 * @returns {{
 *   amountMinor: bigint,
 *   amount: string,
 *   currency: string | null,
 *   bankReferenceNumber?: string,
 *   paymentReferences: string[],
 *   senderHandle?: string,
 *   observedAt: Date
 * } | null}
 */
export function parseBankAlert(text, options = {}) {
  const t = prepareAlertText(text);
  if (!t || !isIncomingCreditAlert(t)) return null;
  const amount = extractAlertAmount(t);
  if (!amount) return null;
  let observedAt = new Date();
  if (options.timestamp !== undefined && options.timestamp !== null) {
    const d = new Date(options.timestamp);
    if (!Number.isNaN(d.getTime())) observedAt = d;
  }
  const bankRef = extractBankReference(t);
  const sender = extractSenderHandle(t);
  return {
    amountMinor: amount.amountMinor,
    amount: amount.amountStr,
    currency: amount.currency || detectCurrency(t),
    bankReferenceNumber: bankRef || undefined,
    paymentReferences: extractPaymentReferences(t),
    senderHandle: sender || undefined,
    observedAt
  };
}
