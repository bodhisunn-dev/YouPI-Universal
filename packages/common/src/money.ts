/**
 * Financial utilities enforcing integer minor units (cents, euro cents, pence).
 * Floating-point representation is forbidden in financial calculations.
 *
 * Every currency the gateway supports (CAD, USD, EUR, GBP and the European non-euro
 * currencies listed below) uses exactly two decimal places, so 1.00 == 100 minor units.
 */

/**
 * Currencies accepted for checkout sessions, keyed by ISO 4217 code.
 * `symbol` is the display symbol, `locale` the default formatting locale.
 */
export const CURRENCIES = Object.freeze({
  CAD: Object.freeze({ code: 'CAD', symbol: '$', displayPrefix: 'CA$', locale: 'en-CA', decimals: 2, region: 'CA' }),
  USD: Object.freeze({ code: 'USD', symbol: '$', displayPrefix: 'US$', locale: 'en-US', decimals: 2, region: 'US' }),
  EUR: Object.freeze({ code: 'EUR', symbol: '€', displayPrefix: '€', locale: 'en-IE', decimals: 2, region: 'EU' }),
  GBP: Object.freeze({ code: 'GBP', symbol: '£', displayPrefix: '£', locale: 'en-GB', decimals: 2, region: 'UK' }),
  CHF: Object.freeze({ code: 'CHF', symbol: 'CHF', displayPrefix: 'CHF ', locale: 'de-CH', decimals: 2, region: 'EU' }),
  SEK: Object.freeze({ code: 'SEK', symbol: 'kr', displayPrefix: 'SEK ', locale: 'sv-SE', decimals: 2, region: 'EU' }),
  NOK: Object.freeze({ code: 'NOK', symbol: 'kr', displayPrefix: 'NOK ', locale: 'nb-NO', decimals: 2, region: 'EU' }),
  DKK: Object.freeze({ code: 'DKK', symbol: 'kr', displayPrefix: 'DKK ', locale: 'da-DK', decimals: 2, region: 'EU' }),
  PLN: Object.freeze({ code: 'PLN', symbol: 'zł', displayPrefix: 'PLN ', locale: 'pl-PL', decimals: 2, region: 'EU' })
});

export const SUPPORTED_CURRENCIES = Object.freeze(Object.keys(CURRENCIES));

/** Gateway-wide fallback currency when neither the request nor the receiving account sets one. */
export function getDefaultCurrency(): string {
  const fromEnv = String((globalThis as any).process?.env?.DEFAULT_CURRENCY || '').trim().toUpperCase();
  return isSupportedCurrency(fromEnv) ? fromEnv : 'CAD';
}

/**
 * @param {string} code
 * @returns {boolean}
 */
export function isSupportedCurrency(code: unknown): code is string {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(CURRENCIES, code.trim().toUpperCase());
}

/**
 * Normalizes a currency code, falling back to the gateway default.
 * @param {string | null | undefined} code
 * @returns {string}
 */
export function normalizeCurrency(code: string | null | undefined): string {
  const clean = String(code || '').trim().toUpperCase();
  return isSupportedCurrency(clean) ? clean : getDefaultCurrency();
}

/**
 * Converts a decimal major-unit amount ("12.50", 12.5) into integer minor units (bigint).
 * Throws if invalid, negative, zero, or more than 2 decimal places.
 * @param {string | number} major
 * @returns {bigint}
 */
export function toMinor(major: string | number): bigint {
  if (typeof major === 'number') {
    if (!Number.isFinite(major) || Number.isNaN(major)) {
      throw new Error(`Invalid monetary amount: ${major}`);
    }
    major = major.toString();
  }

  const clean = String(major).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) {
    throw new Error(`Invalid amount format: "${major}". Must be non-negative with max 2 decimals.`);
  }

  const parts = clean.split('.');
  const whole = BigInt(parts[0] || '0');
  const fractionStr = parts[1] || '';
  const fraction = BigInt(fractionStr.padEnd(2, '0'));

  const totalMinor = whole * 100n + fraction;
  if (totalMinor <= 0n) {
    throw new Error(`Monetary amount must be strictly greater than 0: ${major}`);
  }

  return totalMinor;
}

/**
 * Formats integer minor units into a plain decimal string ("200.00").
 * @param {bigint | number | string} minor
 * @returns {string}
 */
export function toDecimalString(minor: bigint | number | string): string {
  const p = typeof minor === 'number' ? BigInt(Math.floor(minor)) : BigInt(minor);
  if (p < 0n) {
    throw new Error(`Negative minor-unit value not permitted: ${p}`);
  }

  const whole = p / 100n;
  const fraction = p % 100n;
  return `${whole}.${fraction.toString().padStart(2, '0')}`;
}

/**
 * Formats integer minor units into a display string with an unambiguous currency marker
 * ("CA$200.00", "US$12.00", "€9.99", "£5.00").
 * @param {bigint | number | string} minor
 * @param {string} [currency]
 * @returns {string}
 */
export function formatMoney(minor: bigint | number | string, currency?: string | null): string {
  const code = normalizeCurrency(currency);
  return `${(CURRENCIES as Record<string, { displayPrefix: string }>)[code]!.displayPrefix}${toDecimalString(minor)}`;
}

/**
 * Converts a decimal amount string that may use a European decimal comma ("1.234,56")
 * or thousands separators ("1,234.56") into a canonical "1234.56" string.
 * Returns null when the input is not a recognisable amount.
 * @param {string} raw
 * @returns {string | null}
 */
export function canonicalizeAmountString(raw: string): string | null {
  let s = String(raw || '').trim().replace(/[\s  ']/g, '');
  if (!s || !/^\d[\d.,]*$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) {
    // Comma is the decimal separator only when followed by exactly 1-2 digits.
    const tail = s.slice(lastComma + 1);
    if (/^\d{1,2}$/.test(tail)) {
      s = s.slice(0, lastComma).replace(/[.,]/g, '') + '.' + tail;
    } else {
      s = s.replace(/[.,]/g, '');
    }
  } else if (lastDot > lastComma) {
    const tail = s.slice(lastDot + 1);
    if (/^\d{1,2}$/.test(tail)) {
      s = s.slice(0, lastDot).replace(/[.,]/g, '') + '.' + tail;
    } else {
      s = s.replace(/[.,]/g, '');
    }
  }
  return /^\d+(\.\d{1,2})?$/.test(s) ? s : null;
}
