import crypto from 'node:crypto';
import { toDecimalString, formatMoney, normalizeCurrency, CURRENCIES } from './money.js';

/**
 * Direct-to-bank payment rails supported by the gateway.
 *
 * Every rail settles straight into the merchant's own account with no processor in the
 * middle. The gateway never touches funds: it shows the buyer who to pay, how much, and
 * which reference to quote, then watches the merchant's bank alerts (SMS, push
 * notification, e-mail) for the matching credit.
 */
export const PaymentRail = Object.freeze({
  /** Canada - Interac e-Transfer to an e-mail address or mobile number (CAD). */
  INTERAC: 'INTERAC',
  /** United States - Zelle to an e-mail address or US mobile number (USD). */
  ZELLE: 'ZELLE',
  /** Euro area / SEPA - credit transfer (incl. SEPA Instant) to an IBAN, with an EPC QR code. */
  SEPA: 'SEPA',
  /** United Kingdom - Faster Payments to a sort code + account number (GBP). */
  FASTER_PAYMENTS: 'FASTER_PAYMENTS',
  /** United States - Cash App $cashtag (USD). */
  CASHAPP: 'CASHAPP',
  /** United States - Venmo username (USD). */
  VENMO: 'VENMO',
  /** Canada, US, Europe - PayPal.me link (CAD/USD/EUR/GBP and more). */
  PAYPAL_ME: 'PAYPAL_ME'
});

export const SUPPORTED_RAILS = Object.freeze(Object.values(PaymentRail));

/**
 * Static rail metadata used by the API, the checkout page and the merchant admin.
 * `referenceField` names the box the buyer types the payment reference into.
 */
export const RAIL_DEFINITIONS = Object.freeze({
  [PaymentRail.INTERAC]: Object.freeze({
    id: PaymentRail.INTERAC,
    name: 'Interac e-Transfer',
    shortName: 'Interac',
    region: 'CA',
    currencies: Object.freeze(['CAD']),
    addressLabel: 'Interac e-Transfer e-mail or mobile number',
    addressPlaceholder: 'payments@yourstore.ca',
    referenceField: 'Message',
    referenceSupported: true,
    supportsQr: false,
    supportsDeepLink: false,
    brandColor: '#fdb913',
    detailFields: Object.freeze([])
  }),
  [PaymentRail.ZELLE]: Object.freeze({
    id: PaymentRail.ZELLE,
    name: 'Zelle',
    shortName: 'Zelle',
    region: 'US',
    currencies: Object.freeze(['USD']),
    addressLabel: 'Zelle e-mail or US mobile number',
    addressPlaceholder: 'payments@yourstore.com',
    referenceField: 'Memo',
    referenceSupported: true,
    supportsQr: false,
    supportsDeepLink: false,
    brandColor: '#6d1ed4',
    detailFields: Object.freeze([])
  }),
  [PaymentRail.SEPA]: Object.freeze({
    id: PaymentRail.SEPA,
    name: 'SEPA bank transfer',
    shortName: 'SEPA',
    region: 'EU',
    currencies: Object.freeze(['EUR']),
    addressLabel: 'IBAN',
    addressPlaceholder: 'DE89 3704 0044 0532 0130 00',
    referenceField: 'Payment reference',
    referenceSupported: true,
    supportsQr: true,
    supportsDeepLink: false,
    brandColor: '#0e3a8a',
    detailFields: Object.freeze([
      Object.freeze({ key: 'bic', label: 'BIC / SWIFT (optional)', required: false })
    ])
  }),
  [PaymentRail.FASTER_PAYMENTS]: Object.freeze({
    id: PaymentRail.FASTER_PAYMENTS,
    name: 'UK bank transfer (Faster Payments)',
    shortName: 'Bank transfer',
    region: 'UK',
    currencies: Object.freeze(['GBP']),
    addressLabel: 'Account number (8 digits)',
    addressPlaceholder: '12345678',
    referenceField: 'Reference',
    referenceSupported: true,
    supportsQr: false,
    supportsDeepLink: false,
    brandColor: '#1d4ed8',
    detailFields: Object.freeze([
      Object.freeze({ key: 'sortCode', label: 'Sort code (6 digits)', required: true })
    ])
  }),
  [PaymentRail.CASHAPP]: Object.freeze({
    id: PaymentRail.CASHAPP,
    name: 'Cash App',
    shortName: 'Cash App',
    region: 'US',
    currencies: Object.freeze(['USD']),
    addressLabel: '$Cashtag',
    addressPlaceholder: '$yourstore',
    referenceField: 'For',
    referenceSupported: true,
    supportsQr: true,
    supportsDeepLink: true,
    brandColor: '#00d632',
    detailFields: Object.freeze([])
  }),
  [PaymentRail.VENMO]: Object.freeze({
    id: PaymentRail.VENMO,
    name: 'Venmo',
    shortName: 'Venmo',
    region: 'US',
    currencies: Object.freeze(['USD']),
    addressLabel: 'Venmo username',
    addressPlaceholder: '@yourstore',
    referenceField: 'Note',
    referenceSupported: true,
    supportsQr: true,
    supportsDeepLink: true,
    brandColor: '#008cff',
    detailFields: Object.freeze([])
  }),
  [PaymentRail.PAYPAL_ME]: Object.freeze({
    id: PaymentRail.PAYPAL_ME,
    name: 'PayPal',
    shortName: 'PayPal',
    region: 'GLOBAL',
    currencies: Object.freeze(['CAD', 'USD', 'EUR', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN']),
    addressLabel: 'PayPal.me username',
    addressPlaceholder: 'yourstore',
    referenceField: 'Note',
    referenceSupported: true,
    supportsQr: true,
    supportsDeepLink: true,
    brandColor: '#003087',
    detailFields: Object.freeze([])
  })
});

/**
 * @param {string} rail
 * @returns {boolean}
 */
export function isSupportedRail(rail) {
  return typeof rail === 'string' && SUPPORTED_RAILS.includes(rail.trim().toUpperCase());
}

/**
 * @param {string} rail
 */
export function getRailDefinition(rail) {
  const key = String(rail || '').trim().toUpperCase();
  return RAIL_DEFINITIONS[key] || null;
}

/** Default rail for a currency when a merchant has not chosen one. */
export function defaultRailForCurrency(currency) {
  switch (normalizeCurrency(currency)) {
    case 'USD': return PaymentRail.ZELLE;
    case 'EUR': return PaymentRail.SEPA;
    case 'GBP': return PaymentRail.FASTER_PAYMENTS;
    case 'CAD': return PaymentRail.INTERAC;
    default: return PaymentRail.PAYPAL_ME;
  }
}

/** Gateway-wide default rail (env DEFAULT_RAIL), falling back to the default currency's rail. */
export function getDefaultRail() {
  const fromEnv = String(process.env?.DEFAULT_RAIL || '').trim().toUpperCase();
  if (isSupportedRail(fromEnv)) return fromEnv;
  return defaultRailForCurrency(process.env?.DEFAULT_CURRENCY);
}

/** Whether a rail can settle in the given currency. */
export function railSupportsCurrency(rail, currency) {
  const def = getRailDefinition(rail);
  return Boolean(def && def.currencies.includes(String(currency || '').trim().toUpperCase()));
}

// ---------------------------------------------------------------------------
// Address validation
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[a-zA-Z]{2,}$/;

/** Normalizes a phone number to E.164 (+15551234567). Ten-digit numbers are treated as NANP. */
export function normalizePhoneE164(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (!digits) return '';
  if (s.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (s.startsWith('00')) return `+${digits.slice(2)}`;
  return `+${digits}`;
}

/** A NANP (Canada / US) number: +1, area code and exchange starting 2-9. */
export function isNanpPhone(raw) {
  return /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(normalizePhoneE164(raw));
}

/**
 * Validates an IBAN with the ISO 13616 mod-97 checksum.
 * @param {string} raw
 */
export function isValidIban(raw) {
  const iban = String(raw || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of code) {
      remainder = (remainder * 10 + Number(d)) % 97;
    }
  }
  return remainder === 1;
}

/** Formats an IBAN in groups of four for display. */
export function formatIban(raw) {
  return String(raw || '').replace(/\s+/g, '').toUpperCase().replace(/(.{4})/g, '$1 ').trim();
}

export function isValidBic(raw) {
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(String(raw || '').replace(/\s+/g, '').toUpperCase());
}

export function normalizeSortCode(raw) {
  return String(raw || '').replace(/\D/g, '');
}

export function formatSortCode(raw) {
  const d = normalizeSortCode(raw);
  return d.length === 6 ? `${d.slice(0, 2)}-${d.slice(2, 4)}-${d.slice(4)}` : d;
}

/**
 * Normalizes a payee address for storage, per rail.
 * @param {string} address
 * @param {string} [rail]
 * @returns {string}
 */
export function normalizePayeeAddress(address, rail) {
  const raw = String(address || '').trim();
  switch (String(rail || '').toUpperCase()) {
    case PaymentRail.INTERAC:
    case PaymentRail.ZELLE:
      return EMAIL_RE.test(raw) ? raw.toLowerCase() : normalizePhoneE164(raw);
    case PaymentRail.SEPA:
      return raw.replace(/\s+/g, '').toUpperCase();
    case PaymentRail.FASTER_PAYMENTS:
      return raw.replace(/\D/g, '');
    case PaymentRail.CASHAPP:
      return raw.startsWith('$') ? raw : `$${raw}`;
    case PaymentRail.VENMO:
      return raw.replace(/^@/, '');
    case PaymentRail.PAYPAL_ME:
      return raw.replace(/^(?:https?:\/\/)?(?:www\.)?paypal\.me\//i, '').replace(/\/.*$/, '');
    default:
      return raw;
  }
}

/**
 * Validates the receiving address for a rail. Without a rail, accepts an address that is
 * valid for at least one rail (used by legacy callers that only had an address).
 * @param {string} address
 * @param {string} [rail]
 * @returns {boolean}
 */
export function isValidPayeeAddress(address, rail) {
  if (!address || typeof address !== 'string') return false;
  if (!rail) {
    return SUPPORTED_RAILS.some(r => isValidPayeeAddress(address, r));
  }
  const clean = normalizePayeeAddress(address, rail);
  switch (String(rail).toUpperCase()) {
    case PaymentRail.INTERAC:
      return EMAIL_RE.test(clean) || isNanpPhone(clean);
    case PaymentRail.ZELLE:
      return EMAIL_RE.test(clean) || isNanpPhone(clean);
    case PaymentRail.SEPA:
      return isValidIban(clean);
    case PaymentRail.FASTER_PAYMENTS:
      return /^\d{8}$/.test(clean);
    case PaymentRail.CASHAPP:
      return /^\$(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{1,20}$/.test(clean);
    case PaymentRail.VENMO:
      return /^[A-Za-z0-9_-]{5,30}$/.test(clean);
    case PaymentRail.PAYPAL_ME:
      return /^[A-Za-z0-9]{1,20}$/.test(clean);
    default:
      return false;
  }
}

/**
 * Picks the rail an address most plausibly belongs to. `preferred` wins whenever the
 * address is valid for it (an e-mail is valid for both Interac and Zelle, for example).
 * @param {string} address
 * @param {string} [preferred]
 * @returns {string}
 */
export function inferRailFromAddress(address, preferred) {
  const pref = String(preferred || '').toUpperCase();
  if (isSupportedRail(pref) && isValidPayeeAddress(address, pref)) return pref;
  const raw = String(address || '').trim();
  if (isValidIban(raw)) return PaymentRail.SEPA;
  if (/^\$/.test(raw) && isValidPayeeAddress(raw, PaymentRail.CASHAPP)) return PaymentRail.CASHAPP;
  if (/paypal\.me\//i.test(raw)) return PaymentRail.PAYPAL_ME;
  if (/^@/.test(raw) && isValidPayeeAddress(raw, PaymentRail.VENMO)) return PaymentRail.VENMO;
  if (/^\d{8}$/.test(raw.replace(/\D/g, '')) && /^[\d\s-]+$/.test(raw)) return PaymentRail.FASTER_PAYMENTS;
  return isSupportedRail(pref) ? pref : getDefaultRail();
}

/**
 * Validates and normalizes the extra fields a rail needs (BIC, sort code).
 * @param {string} rail
 * @param {Record<string, any>} [details]
 * @returns {{ ok: boolean, errors: string[], details: Record<string, string> }}
 */
export function validateRailDetails(rail, details = {}) {
  const errors = [];
  const out = {};
  const src = details && typeof details === 'object' ? details : {};
  switch (String(rail || '').toUpperCase()) {
    case PaymentRail.SEPA: {
      const bic = String(src.bic || '').replace(/\s+/g, '').toUpperCase();
      if (bic) {
        if (!isValidBic(bic)) errors.push(`Invalid BIC "${src.bic}". Expected 8 or 11 characters, e.g. COBADEFFXXX.`);
        else out.bic = bic;
      }
      break;
    }
    case PaymentRail.FASTER_PAYMENTS: {
      const sortCode = normalizeSortCode(src.sortCode);
      if (!/^\d{6}$/.test(sortCode)) errors.push('A 6-digit UK sort code is required for Faster Payments.');
      else out.sortCode = sortCode;
      break;
    }
    default:
      break;
  }
  return { ok: errors.length === 0, errors, details: out };
}

/**
 * Validates a complete receiving-account configuration.
 * @param {{ rail: string, currency?: string, payeeAddress: string, payeeName?: string, railDetails?: Record<string, any> }} input
 * @returns {{ ok: boolean, errors: string[], value?: { rail: string, currency: string, payeeAddress: string, railDetails: Record<string,string> } }}
 */
export function validateReceivingAccountConfig(input) {
  const errors = [];
  const rail = String(input?.rail || '').trim().toUpperCase();
  if (!isSupportedRail(rail)) {
    return { ok: false, errors: [`Unsupported payment rail "${input?.rail}". Supported: ${SUPPORTED_RAILS.join(', ')}.`] };
  }
  const def = RAIL_DEFINITIONS[rail];
  const currency = String(input?.currency || def.currencies[0]).trim().toUpperCase();
  if (!def.currencies.includes(currency)) {
    errors.push(`${def.name} does not settle in ${currency}. Supported: ${def.currencies.join(', ')}.`);
  }
  if (!isValidPayeeAddress(input?.payeeAddress, rail)) {
    errors.push(`Invalid ${def.addressLabel}: "${input?.payeeAddress || ''}".`);
  }
  const det = validateRailDetails(rail, input?.railDetails);
  errors.push(...det.errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors,
    value: {
      rail,
      currency,
      payeeAddress: normalizePayeeAddress(input.payeeAddress, rail),
      railDetails: det.details
    }
  };
}

// ---------------------------------------------------------------------------
// Payment reference codes
// ---------------------------------------------------------------------------

/** Crockford-style alphabet without 0/O/1/I/L so codes survive being typed by hand. */
const REF_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function getPaymentReferencePrefix() {
  const raw = String(process.env?.PAYMENT_REFERENCE_PREFIX || 'YP').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (raw || 'YP').slice(0, 4);
}

/**
 * Generates a short, human-typeable payment reference (e.g. "YP7K3Q9M") that the buyer
 * quotes in the Interac message, Zelle memo, SEPA remittance or UK reference field.
 * @param {string} [prefix]
 */
export function generatePaymentReference(prefix = getPaymentReferencePrefix()) {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (const b of bytes) code += REF_ALPHABET[b % REF_ALPHABET.length];
  return `${prefix}${code}`;
}

/**
 * Finds gateway payment-reference codes inside free text (bank alerts often echo the
 * sender's message / memo / remittance line).
 * @param {string} text
 * @param {string} [prefix]
 * @returns {string[]}
 */
export function extractPaymentReferences(text, prefix = getPaymentReferencePrefix()) {
  if (!text) return [];
  const re = new RegExp(`\\b${prefix}[${REF_ALPHABET}]{6}\\b`, 'gi');
  const found = String(text).slice(0, 8192).match(re) || [];
  return Array.from(new Set(found.map(s => s.toUpperCase())));
}

// ---------------------------------------------------------------------------
// QR codes and deep links
// ---------------------------------------------------------------------------

/**
 * Builds an EPC069-12 ("GiroCode" / SEPA credit transfer) QR payload.
 * Scannable by most euro-area banking apps; pre-fills IBAN, name, amount and reference.
 * @param {{ iban: string, name: string, amountMinor?: bigint | number | null, remittance?: string, bic?: string }} options
 * @returns {string}
 */
export function buildEpcQrPayload(options) {
  const iban = String(options.iban || '').replace(/\s+/g, '').toUpperCase();
  if (!isValidIban(iban)) throw new Error(`Invalid IBAN for EPC QR: ${options.iban}`);
  const name = String(options.name || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 70);
  if (!name) throw new Error('Beneficiary name is required for EPC QR');
  const bic = options.bic && isValidBic(options.bic) ? String(options.bic).replace(/\s+/g, '').toUpperCase() : '';
  let amount = '';
  if (options.amountMinor !== undefined && options.amountMinor !== null) {
    const minor = BigInt(options.amountMinor);
    if (minor < 1n || minor > 99999999999n) throw new Error('EPC QR amount must be between 0.01 and 999999999.99 EUR');
    amount = `EUR${toDecimalString(minor)}`;
  }
  const remittance = String(options.remittance || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
  return ['BCD', '002', '1', 'SCT', bic, name, iban, amount, '', '', remittance].join('\n');
}

/**
 * Builds the hosted deep link for link-based rails (Cash App, Venmo, PayPal.me).
 * @returns {string | null}
 */
export function buildRailDeepLink({ rail, payeeAddress, amountMinor, currency, reference }) {
  const amount = amountMinor !== undefined && amountMinor !== null ? toDecimalString(amountMinor) : null;
  switch (String(rail || '').toUpperCase()) {
    case PaymentRail.CASHAPP: {
      const tag = normalizePayeeAddress(payeeAddress, PaymentRail.CASHAPP);
      return `https://cash.app/${encodeURIComponent(tag)}${amount ? `/${amount}` : ''}`;
    }
    case PaymentRail.VENMO: {
      const user = normalizePayeeAddress(payeeAddress, PaymentRail.VENMO);
      const params = new URLSearchParams({ txn: 'pay' });
      if (amount) params.set('amount', amount);
      if (reference) params.set('note', reference);
      return `https://venmo.com/${encodeURIComponent(user)}?${params.toString()}`;
    }
    case PaymentRail.PAYPAL_ME: {
      const user = normalizePayeeAddress(payeeAddress, PaymentRail.PAYPAL_ME);
      const cur = normalizeCurrency(currency);
      return `https://paypal.me/${encodeURIComponent(user)}${amount ? `/${amount}${cur}` : ''}`;
    }
    default:
      return null;
  }
}

/**
 * Builds everything the checkout page needs to show a buyer how to pay.
 * The amount comes exclusively from server-side integer minor units.
 *
 * @param {{
 *   rail: string,
 *   payeeAddress: string,
 *   payeeName: string,
 *   amountMinor: bigint | number | string,
 *   currency?: string,
 *   reference?: string | null,
 *   railDetails?: Record<string, any>
 * }} options
 */
export function buildPaymentInstructions(options) {
  const rail = String(options.rail || '').trim().toUpperCase();
  const def = getRailDefinition(rail);
  if (!def) throw new Error(`Unsupported payment rail: ${options.rail}`);
  if (!isValidPayeeAddress(options.payeeAddress, rail)) {
    throw new Error(`Invalid ${def.addressLabel}: ${options.payeeAddress}`);
  }
  const currency = normalizeCurrency(options.currency || def.currencies[0]);
  const amountMinor = BigInt(options.amountMinor);
  const amount = toDecimalString(amountMinor);
  const payeeAddress = normalizePayeeAddress(options.payeeAddress, rail);
  const payeeName = String(options.payeeName || '').trim();
  const reference = options.reference ? String(options.reference).trim() : null;
  const details = options.railDetails && typeof options.railDetails === 'object' ? options.railDetails : {};

  /** @type {{label: string, value: string, copy: boolean}[]} */
  const fields = [];
  /** @type {string[]} */
  const steps = [];
  let qrPayload = null;
  let qrKind = null;
  const deepLink = def.supportsDeepLink
    ? buildRailDeepLink({ rail, payeeAddress, amountMinor, currency, reference })
    : null;

  switch (rail) {
    case PaymentRail.INTERAC:
      fields.push({ label: 'Send to', value: payeeAddress, copy: true });
      fields.push({ label: 'Recipient name', value: payeeName, copy: false });
      steps.push('Open your bank app and choose Interac e-Transfer.');
      steps.push(`Send exactly ${formatMoney(amountMinor, currency)} to ${payeeAddress}.`);
      if (reference) steps.push(`Put ${reference} in the Message field.`);
      steps.push('Come back here and tap “I have paid”.');
      break;
    case PaymentRail.ZELLE:
      fields.push({ label: 'Send to', value: payeeAddress, copy: true });
      fields.push({ label: 'Recipient name', value: payeeName, copy: false });
      steps.push('Open your bank app (or the Zelle app) and choose Send with Zelle.');
      steps.push(`Send exactly ${formatMoney(amountMinor, currency)} to ${payeeAddress}.`);
      if (reference) steps.push(`Put ${reference} in the Memo.`);
      steps.push('Come back here and tap “I have paid”.');
      break;
    case PaymentRail.SEPA:
      fields.push({ label: 'Beneficiary', value: payeeName, copy: true });
      fields.push({ label: 'IBAN', value: formatIban(payeeAddress), copy: true });
      if (details.bic) fields.push({ label: 'BIC', value: String(details.bic), copy: true });
      qrPayload = buildEpcQrPayload({ iban: payeeAddress, name: payeeName || 'Merchant', amountMinor, remittance: reference || '', bic: details.bic });
      qrKind = 'EPC';
      steps.push('Scan the QR code with your banking app, or enter the details below.');
      steps.push(`Transfer exactly ${formatMoney(amountMinor, currency)}. Choose Instant transfer if your bank offers it.`);
      if (reference) steps.push(`Use ${reference} as the payment reference.`);
      steps.push('Come back here and tap “I have paid”.');
      break;
    case PaymentRail.FASTER_PAYMENTS:
      fields.push({ label: 'Name', value: payeeName, copy: true });
      fields.push({ label: 'Sort code', value: formatSortCode(details.sortCode), copy: true });
      fields.push({ label: 'Account number', value: payeeAddress, copy: true });
      steps.push('Open your banking app and make a new payment to these details.');
      steps.push(`Send exactly ${formatMoney(amountMinor, currency)}.`);
      if (reference) steps.push(`Use ${reference} as the payment reference.`);
      steps.push('Come back here and tap “I have paid”.');
      break;
    case PaymentRail.CASHAPP:
    case PaymentRail.VENMO:
    case PaymentRail.PAYPAL_ME:
      fields.push({ label: def.shortName, value: rail === PaymentRail.VENMO ? `@${payeeAddress}` : payeeAddress, copy: true });
      qrPayload = deepLink;
      qrKind = 'URL';
      steps.push(`Tap “Open ${def.shortName}” or scan the QR code with your phone camera.`);
      steps.push(`Pay exactly ${formatMoney(amountMinor, currency)} to ${payeeName || payeeAddress}.`);
      if (reference) steps.push(`Put ${reference} in the ${def.referenceField} field.`);
      steps.push('Come back here and tap “I have paid”.');
      break;
    default:
      break;
  }

  fields.push({ label: 'Amount', value: `${amount} ${currency}`, copy: true });
  if (reference) fields.push({ label: def.referenceField, value: reference, copy: true });

  return {
    rail,
    railName: def.name,
    railShortName: def.shortName,
    brandColor: def.brandColor,
    currency,
    currencySymbol: CURRENCIES[currency].symbol,
    amount,
    displayAmount: formatMoney(amountMinor, currency),
    payeeAddress,
    payeeName,
    reference,
    referenceField: def.referenceField,
    fields,
    steps,
    qrPayload,
    qrKind,
    deepLink
  };
}

/**
 * Builds the payload printed on a static counter stand / table tent for a rail.
 * Rails without a scannable standard return a null qrPayload and the stand shows the
 * payee address in large type instead.
 */
export function buildStandPayload({ rail, payeeAddress, payeeName, amountMinor = null, currency, railDetails = {} }) {
  const key = String(rail || '').toUpperCase();
  const hasAmount = amountMinor !== undefined && amountMinor !== null;
  switch (key) {
    case PaymentRail.SEPA:
      return { qrPayload: buildEpcQrPayload({ iban: payeeAddress, name: payeeName, amountMinor: hasAmount ? amountMinor : null, bic: railDetails.bic }), qrKind: 'EPC' };
    case PaymentRail.CASHAPP:
    case PaymentRail.VENMO:
    case PaymentRail.PAYPAL_ME:
      return { qrPayload: buildRailDeepLink({ rail: key, payeeAddress, amountMinor: hasAmount ? amountMinor : null, currency }), qrKind: 'URL' };
    default:
      return { qrPayload: null, qrKind: null };
  }
}
