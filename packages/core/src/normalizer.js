import { ObserverSource, ObservationAttributionStatus, toMinor, calculateObservationFingerprint, extractAlertAmount, extractBankReference, extractSenderHandle, extractPaymentReferences, detectCurrency } from '@youpi/common';

/**
 * Extracts the credited amount in integer minor units from alert text, or null.
 * @param {string} text
 * @returns {bigint | null}
 */
export function extractIntelligentMinor(text) {
  const found = extractAlertAmount(text);
  return found ? found.amountMinor : null;
}

export class ObservationNormalizer {
  /**
   * Normalizes raw incoming data from any observation source into a canonical observation record.
   * @param {{
   *   source: string,
   *   receivingAccountId: string,
   *   rawPayload: Record<string, any>,
   *   amountMinor?: bigint | number | string,
   *   amount?: string | number,
   *   observedAt?: Date | string,
   *   senderHandle?: string,
   *   bankReferenceNumber?: string,
   *   currency?: string,
   *   paymentReference?: string
   * }} input
   * @returns {{
   *   receivingAccountId: string,
   *   source: string,
   *   amountMinor: bigint,
   *   observedAt: Date,
   *   senderHandle?: string,
   *   bankReferenceNumber?: string,
   *   fingerprintHash: string,
   *   attributionStatus: string,
   *   rawPayload: Record<string, any>
   * }}
   */
  static normalize(input) {
    if (!input.receivingAccountId) {
      throw new Error('Observation normalization failed: receivingAccountId is required.');
    }
    if (!input.source || !Object.values(ObserverSource).includes(input.source)) {
      throw new Error(`Observation normalization failed: invalid or unknown source '${input.source}'.`);
    }

    const payload = input.rawPayload || {};
    const textContent = (payload.text || payload.body || payload.notificationText || payload.snippet || '').toString();

    // 1. Resolve Amount using priority resolution: explicit minor -> explicit amount -> intelligent multi-pattern extraction
    let finalAmountMinor;
    if (input.amountMinor !== undefined && input.amountMinor !== null && input.amountMinor !== '') {
      finalAmountMinor = BigInt(input.amountMinor);
    } else if (input.amount !== undefined && input.amount !== null && input.amount !== '') {
      finalAmountMinor = toMinor(input.amount);
    } else {
      const extracted = extractIntelligentMinor(textContent);
      if (!extracted) {
        throw new Error(`Observation normalization failed: could not extract valid monetary amount from payload text: "${textContent}"`);
      }
      finalAmountMinor = extracted;
    }

    // 2. Resolve Observed Timestamp
    let observedAtDate;
    if (input.observedAt) {
      observedAtDate = input.observedAt instanceof Date ? input.observedAt : new Date(input.observedAt);
    } else if (payload.timestamp || payload.postTime || payload.date) {
      const rawTs = payload.timestamp || payload.postTime || payload.date;
      observedAtDate = new Date(typeof rawTs === 'number' ? rawTs : rawTs.toString());
    } else {
      observedAtDate = new Date();
    }

    if (isNaN(observedAtDate.getTime())) {
      observedAtDate = new Date();
    }

    // 3. Resolve bank reference (Interac reference number, Zelle confirmation, SEPA transaction ID, ...)
    let bankRef = input.bankReferenceNumber;
    if (!bankRef && textContent) {
      bankRef = extractBankReference(textContent) || undefined;
    }

    // 4. Resolve sender (e-mail / phone handle or display name)
    let senderHandle = input.senderHandle;
    if (!senderHandle && textContent) {
      senderHandle = extractSenderHandle(textContent) || undefined;
    }

    // 5. Currency and gateway payment reference quoted by the buyer
    const currency = input.currency || (textContent ? detectCurrency(textContent) : null) || undefined;
    const paymentReference = input.paymentReference || (textContent ? extractPaymentReferences(textContent)[0] : undefined) || undefined;

    // 6. Compute Deterministic Fingerprint
    const fingerprintHash = calculateObservationFingerprint({
      receivingAccountId: input.receivingAccountId,
      amountMinor: finalAmountMinor,
      source: input.source,
      bankReferenceNumber: bankRef,
      observedAt: observedAtDate
    });

    return {
      receivingAccountId: input.receivingAccountId,
      source: input.source,
      amountMinor: finalAmountMinor,
      observedAt: observedAtDate,
      senderHandle: senderHandle || undefined,
      bankReferenceNumber: bankRef || undefined,
      currency: currency && currency !== '$' ? currency : undefined,
      paymentReference,
      fingerprintHash,
      attributionStatus: ObservationAttributionStatus.UNATTRIBUTED,
      rawPayload: payload
    };
  }
}
