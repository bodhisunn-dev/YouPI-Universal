import { parseBankAlert, MAX_ALERT_SCAN_CHARS, isTrustedAlertEmailSender } from '@youpi/common';
import { extractIntelligentAmount } from './bank-sms-parser.js';

export { extractIntelligentAmount };

/**
 * Bank / payment-app e-mail parser for incoming credits: Interac e-Transfer deposit
 * notices, Zelle / PayPal / Venmo / Cash App "you received money" e-mails and SEPA /
 * Faster Payments incoming-transfer notifications.
 */
export class BankEmailParser {
  /**
   * @param {{ subject: string, body: string, from?: string, date?: Date | string }} email
   * @returns {{
   *   amountMinor: bigint,
   *   amount: string,
   *   currency: string | null,
   *   bankReferenceNumber?: string,
   *   paymentReferences: string[],
   *   senderHandle?: string,
   *   observedAt: Date,
   *   isTrustedSender: boolean,
   *   rawSnippet: string
   * } | null}
   */
  static parse(email) {
    if (!email) return null;
    const combinedText = `${email.subject || ''} ${email.body || ''}`.trim().slice(0, MAX_ALERT_SCAN_CHARS);
    if (!combinedText) return null;
    const parsed = parseBankAlert(combinedText, { timestamp: email.date });
    if (!parsed) return null;
    return {
      ...parsed,
      isTrustedSender: email.from ? isTrustedAlertEmailSender(email.from) : false,
      rawSnippet: combinedText.substring(0, 300)
    };
  }
}
