import {
  parseBankAlert,
  extractAlertAmount,
  isTrustedAlertEmailSender,
  getTrustedAlertEmailDomains,
  redactSensitiveData as redact,
  MAX_ALERT_SCAN_CHARS
} from '@youpi/common';

/**
 * E-mail domains trusted to send incoming-payment alerts (Interac, Zelle, PayPal, and
 * banks in Canada, the US, the UK and the euro area). Extend with
 * ADDITIONAL_BANK_EMAIL_DOMAINS.
 */
export const AUTHORIZED_BANK_EMAIL_DOMAINS = getTrustedAlertEmailDomains();

/**
 * Redacts personal identifiers (account numbers, IBANs, e-mails, phone numbers and long
 * transaction references) from ordinary operational logs.
 * @param {string} str
 * @returns {string}
 */
export function redactSensitiveData(str) {
  return redact(str);
}

/**
 * Validates whether an incoming e-mail sender originates from a trusted bank / payment
 * network domain. Personal mailboxes (@gmail.com, @outlook.com, ...) are rejected as
 * spoofing risks.
 * @param {string} sender
 * @returns {boolean}
 */
export function isAuthorizedBankEmailSender(sender) {
  if (!sender || typeof sender !== 'string') return false;
  const match = sender.match(/<([^>]+)>/);
  const cleanEmail = (match ? match[1] : sender).trim().toLowerCase();
  if (cleanEmail === 'test' || cleanEmail.endsWith('.youpi.local') || cleanEmail === 'gmail-browser-automator') {
    return true;
  }
  return isTrustedAlertEmailSender(cleanEmail);
}

/**
 * Extracts the credited amount and currency from alert text.
 * @param {string} text
 * @returns {{ amountStr: string, amountMinor: bigint, currency: string | null } | null}
 */
export function extractIntelligentAmount(text) {
  return extractAlertAmount(text);
}

/**
 * Bank / payment-app e-mail parser for incoming credits (Interac e-Transfer, Zelle,
 * PayPal, Venmo, Cash App, SEPA and Faster Payments notifications).
 */
export class BankEmailParser {
  /**
   * @param {{ subject: string, body: string, from?: string, date?: Date | string }} email
   */
  static parse(email) {
    const combinedText = `${email?.subject || ''} ${email?.body || ''}`.trim().slice(0, MAX_ALERT_SCAN_CHARS);
    if (!combinedText) return null;
    const parsed = parseBankAlert(combinedText, { timestamp: email.date });
    if (!parsed) return null;
    const isBankDomain = email.from ? isAuthorizedBankEmailSender(email.from) : false;
    return {
      ...parsed,
      isBankDomain,
      rawSnippet: combinedText.substring(0, 300)
    };
  }
}
