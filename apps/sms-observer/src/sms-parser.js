import { parseBankAlert, extractAlertAmount, MAX_ALERT_SCAN_CHARS } from '@youpi/common';

/**
 * Extracts the credited amount and currency from alert text.
 * @param {string} text
 * @returns {{ amountStr: string, amountMinor: bigint, currency: string | null } | null}
 */
export function extractIntelligentAmount(text) {
  return extractAlertAmount(text);
}

/**
 * Bank SMS parser for incoming credits from banks and payment apps in Canada, the US,
 * the UK and the euro area.
 */
export class BankSmsParser {
  /**
   * @param {{ text: string, sender?: string, timestamp?: Date | number | string }} sms
   */
  static parse(sms) {
    const text = String(sms?.text || '').trim().slice(0, MAX_ALERT_SCAN_CHARS);
    if (!text) return null;
    const parsed = parseBankAlert(text, { timestamp: sms.timestamp });
    if (!parsed) return null;
    return { ...parsed, rawText: text };
  }
}
