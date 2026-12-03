/**
 * Public and Internal API Contracts, DTO definitions, and Webhook Payloads.
 */

export const DefaultBranding = Object.freeze({
  appName: 'YOUPI PG',
  primaryColor: '#2563eb',
  logoUrl: null
});

/**
 * Normalizes an email address to trimmed lowercase.
 * @param {string} email
 * @returns {string}
 */
export function normalizeEmail(email) {
  if (!email || typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

/**
 * Validates email format with standard requirements.
 * @param {string} email
 * @returns {boolean}
 */
export function isValidEmail(email) {
  const norm = normalizeEmail(email);
  if (!norm) return false;
  return /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/.test(norm);
}

/**
 * Normalizes a mobile number to E.164 ("+14165550123"). Ten-digit numbers without a
 * country code are treated as North American (NANP, +1).
 * @param {string} mobile
 * @returns {string}
 */
export function normalizeMobile(mobile) {
  if (!mobile) return '';
  const raw = String(mobile).trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return `+${digits}`;
  if (raw.startsWith('00') && digits.length > 10) return `+${digits.slice(2)}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}

/**
 * Validates an international mobile number (E.164, 8-15 digits). North American numbers
 * must have a valid area code and exchange (both starting 2-9).
 * @param {string} mobile
 * @returns {boolean}
 */
export function isValidMobile(mobile) {
  const norm = normalizeMobile(mobile);
  if (!/^\+[1-9]\d{7,14}$/.test(norm)) return false;
  if (norm.startsWith('+1')) return /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(norm);
  return true;
}

/**
 * Compares two phone numbers by their trailing national digits, tolerant of formatting.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function samePhoneNumber(a, b) {
  const da = String(a || '').replace(/\D/g, '');
  const db = String(b || '').replace(/\D/g, '');
  if (da.length < 7 || db.length < 7) return false;
  const n = Math.min(da.length, db.length, 10);
  return da.slice(-n) === db.slice(-n);
}

/**
 * Validates password strength (minimum 6 characters).
 * @param {string} password
 * @returns {boolean}
 */
export function isValidPassword(password) {
  return typeof password === 'string' && password.length >= 6;
}

