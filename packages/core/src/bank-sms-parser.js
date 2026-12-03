import { extractAlertAmount, parseBankAlert, MAX_ALERT_SCAN_CHARS } from '@youpi/common';

/**
 * Extracts the credited amount (and currency, when stated) from bank alert text.
 * Balances and credit limits are ignored. Supports CAD/USD/EUR/GBP formats such as
 * "$1,234.56", "$25.00 (CAD)", "1.234,56 €", "£5", "CAD 50.00".
 * @param {string} text
 * @returns {{ amountStr: string, amountMinor: bigint, currency: string | null } | null}
 */
export function extractIntelligentAmount(text) {
  return extractAlertAmount(text);
}

/**
 * Bank SMS / push-notification parser for incoming credits in Canada (Interac e-Transfer),
 * the US (Zelle, Cash App, Venmo), the UK (Faster Payments) and the euro area (SEPA).
 */
export class BankSmsParser {
  /**
   * @param {{ text: string, sender?: string, timestamp?: Date | number | string }} sms
   * @returns {{
   *   amountMinor: bigint,
   *   amount: string,
   *   currency: string | null,
   *   bankReferenceNumber?: string,
   *   paymentReferences: string[],
   *   senderHandle?: string,
   *   observedAt: Date,
   *   rawText: string
   * } | null}
   */
  static parse(sms) {
    const text = String(sms?.text || '').trim().slice(0, MAX_ALERT_SCAN_CHARS);
    if (!text) return null;
    const parsed = parseBankAlert(text, { timestamp: sms.timestamp });
    if (!parsed) return null;
    return { ...parsed, rawText: text };
  }
}
