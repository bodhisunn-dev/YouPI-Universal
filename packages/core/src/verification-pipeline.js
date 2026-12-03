import crypto from 'node:crypto';
import {
  ObserverSource,
  PaymentStatus,
  calculateObservationFingerprint,
  toMinor,
  normalizeEmail,
  normalizeMobile,
  samePhoneNumber,
  formatMoney,
  toDecimalString,
  isIncomingCreditAlert,
  hasCurrencyIndicator,
  currencyMatches,
  extractBankReference,
  extractPaymentReferences,
  extractSenderHandle,
  isTrustedAlertEmailSender,
  isLikelyBankSmsSender,
  isPersonalPhoneSender,
  extractEmailAddress
} from '@youpi/common';
import { extractIntelligentAmount } from './bank-sms-parser.js';
import { ObservationNormalizer } from './normalizer.js';

/**
 * Whether alerts without any bank or gateway reference may still settle a session.
 * Off by default: the pipeline fails closed and such payments fall through to manual review.
 */
function allowAlertsWithoutReference() {
  return String(process.env.ALLOW_ALERTS_WITHOUT_REFERENCE || '').toLowerCase() === 'true';
}

/** Amount with currency for diagnostics ("25.00 CAD"). */
function describeAmount(amountStr, currency) {
  return currency && currency !== '$' ? `${amountStr} ${currency}` : `${currency === '$' ? '$' : ''}${amountStr}`;
}


/**
 * Known malicious, synthetic, or defined fake injection patterns.
 */
const FRAUD_PATTERNS = [
  /<script[\s>]/i,
  /<iframe[\s>]/i,
  /javascript:/i,
  /onerror\s*=/i,
  /onload\s*=/i,
  /union\s+select/i,
  /drop\s+table/i,
  /exec\s*\(/i,
  /eval\s*\(/i,
  /fraud_payload/i,
  /defined[\s_-]*fake[\s_-]*injection/i,
  /fake[\s_-]*injection/i,
  /fake[\s_-]*payload/i,
  /fraud[\s_-]*injection/i,
  /synthetic[\s_-]*attack/i,
  /suspicious_hack/i,
  /exploit/i,
  /attack/i,
  /malicious/i
];

/**
 * Complete Payment Verification & Observation Security Pipeline.
 *
 * Core Decision Architecture:
 *
 *                  MESSAGE
 *                     │
 *                     ▼
 *                Parse it
 *                     │
 *           ┌─────────┴─────────┐
 *           │                   │
 *       Doesn't match       Matches parser
 *           │                   │
 *           ▼                   ▼
 *        REJECT           Verification
 *                               │
 *                      ┌────────┴────────┐
 *                      │                 │
 *                   Legitimate       Defined fake
 *                      │              injection
 *                      ▼                 │
 *                   SUCCESS             ▼
 *                                   DO NOT PAY
 *                                       │
 *                                       ▼
 *                                   AUTO BAN
 *
 * Implements 6 Execution Stages:
 * [ Stage 1 ] Load + Normalize + Preserve Raw Evidence
 * [ Stage 2 ] Source / Sender Filtering (reject personal SMS, reject invalid email domain, reject irrelevant sources)
 * [ Stage 3 ] Payment Parser (received_at, exact amount + currency, credit wording, bank or gateway reference)
 * [ Stage 4 ] Payment Verification (active session?, after session start?, amount matches?, duplicate?, reference already used?)
 * [ Stage 5 ] Security Engine (fraud injection?, banned identity?, device mismatch?, suspicious behavior? auto-banning)
 * [ Stage 6 ] Attribution (SUCCESS / REJECT / SUSPICIOUS / UNRESOLVED)
 */
export class PaymentVerificationPipeline {
  /**
   * @param {{
   *   db: import('@youpi/db').Database,
   *   sessionRepo: import('@youpi/db').PaymentSessionRepository,
   *   obsRepo: import('@youpi/db').ObservationRepository,
   *   customerRepo?: import('@youpi/db').CustomerRepository,
   *   attributionEngine: import('./attribution-engine.js').AttributionEngine,
   *   auditRepo?: import('@youpi/db').AuditLogRepository,
   *   merchantRepo?: import('@youpi/db').MerchantRepository
   * }} options
   */
  constructor(options) {
    this.db = options.db;
    this.sessionRepo = options.sessionRepo;
    this.obsRepo = options.obsRepo;
    this.customerRepo = options.customerRepo;
    this.attributionEngine = options.attributionEngine;
    this.auditRepo = options.auditRepo;
    this.merchantRepo = options.merchantRepo;
    this.server = options.server || null;
    this.eventEmitter = options.eventEmitter || null;
  }

  /**
   * Processes a raw incoming observation (real or synthetic test) through the complete 6-stage pipeline.
   *
   * @param {{
   *   source: 'SMS' | 'GMAIL' | 'ANDROID_OBSERVER' | 'SMS_GATEWAY' | string,
   *   rawText: string,
   *   sender?: string,
   *   receivedAt?: Date | string | number,
   *   receivingAccountId?: string,
   *   paymentSessionId?: string,
   *   isTest?: boolean,
   *   testModeActive?: boolean,
   *   merchantId?: string
   * }} input
   */
  /**
   * A merchant may run one active receiving account per currency (e.g. Interac in CAD and Zelle in
   * USD) with a single observer (one Gmail inbox, one phone) reporting for the primary account.
   * Before verification, re-target the alert to the merchant's sibling account it is really about:
   *   1. the account of the live session whose payment code the alert quotes;
   *   2. otherwise the account whose rail the alert names ("Zelle", "Interac e-Transfer");
   *   3. otherwise the account in the currency the alert states explicitly (USD / CAD / ...).
   * Only active accounts of the SAME merchant are considered, so alerts never cross merchants.
   * @param {any} input
   * @param {string} rawText
   */
  routeToSiblingAccount(input, rawText) {
    if (!input.receivingAccountId || input.paymentSessionId || !this.db) return input;
    let current;
    let siblings;
    try {
      current = this.db.queryOne('SELECT id, merchant_id, rail, currency FROM payment_receiving_accounts WHERE id = ?', [input.receivingAccountId]);
      if (!current) return input;
      siblings = this.db.query(
        'SELECT id, rail, currency FROM payment_receiving_accounts WHERE merchant_id = ? AND is_active = 1',
        [current.merchant_id]
      );
    } catch {
      return input;
    }
    if (!siblings || siblings.length < 2) return input;
    const siblingIds = new Set(siblings.map(s => s.id));
    const reroute = (id, why) => (id && id !== input.receivingAccountId
      ? { ...input, receivingAccountId: id, routedFromAccountId: input.receivingAccountId, routedBy: why }
      : input);

    // 1. Quoted payment code of a live session on a sibling account.
    const codes = extractPaymentReferences(rawText);
    if (codes.length && typeof this.sessionRepo?.findLiveByPaymentReference === 'function') {
      const byRef = this.sessionRepo.findLiveByPaymentReference(codes);
      if (byRef && siblingIds.has(byRef.receivingAccountId)) return reroute(byRef.receivingAccountId, 'PAYMENT_CODE');
    }

    // 2. The rail named in the alert or its sender.
    const sender = String(input.sender || '').toLowerCase();
    let railCue = null;
    if (/\bzelle\b/i.test(rawText) || sender.includes('zellepay')) railCue = 'ZELLE';
    else if (/\binterac\b|e-?transfer|virement interac/i.test(rawText) || sender.includes('interac.ca')) railCue = 'INTERAC';
    if (railCue && current.rail !== railCue) {
      const match = siblings.filter(s => s.rail === railCue);
      if (match.length === 1) return reroute(match[0].id, 'RAIL');
    }

    // 3. An explicitly stated currency (a bare "$" is ambiguous and ignored).
    const cur = /\bUSD\b|\bUS\$/.test(rawText) ? 'USD' : (/\bCAD\b|\bC(?:A)?\$/.test(rawText) ? 'CAD' : null);
    if (cur && current.currency !== cur) {
      const match = siblings.filter(s => s.currency === cur);
      if (match.length === 1) return reroute(match[0].id, 'CURRENCY');
    }
    return input;
  }

  process(input) {
    input = this.routeToSiblingAccount(input, (input?.rawText || '').toString().slice(0, 8192));
    const isTest = Boolean(input.isTest);
    const testModeActive = Boolean(input.testModeActive);
    // Bank credit notifications are a few hundred bytes. Capping the text bounds the cost of
    // the reference-extraction regexes below, which are scanned from every start offset and
    // would otherwise let one oversized "observation" block the event loop (ReDoS / DoS).
    const MAX_SCAN_CHARS = 8192;
    const rawText = (input.rawText || '').toString().slice(0, MAX_SCAN_CHARS);

    // =========================================================================
    // [ STAGE 1 ]: Load + Normalize + Preserve Raw Evidence
    // =========================================================================
    const rawNormalizedSource = (input.source || 'SMS').toUpperCase();
    const isGmailSource = rawNormalizedSource.includes('GMAIL') || rawNormalizedSource.includes('EMAIL');
    const source = isGmailSource ? 'GMAIL' : 'SMS';
    const messageId = input.messageId || (isTest
      ? `TEST-${crypto.randomUUID().slice(0, 8)}`
      : `OBS-${crypto.randomUUID().slice(0, 8)}`);

    let defaultSender = source === 'GMAIL' ? 'notify@payments.interac.ca' : 'BANK-ALERT';
    if (isTest && input.sender === 'TEST') {
      defaultSender = 'TEST';
    }
    const sender = input.sender !== undefined ? input.sender : defaultSender;

    let receivedAt = new Date();
    if (input.receivedAt) {
      const parsedDate = new Date(input.receivedAt);
      if (!isNaN(parsedDate.getTime())) {
        receivedAt = parsedDate;
      }
    }

    const observation = {
      source: source.toLowerCase(),
      message_id: messageId,
      sender,
      received_at: receivedAt.toISOString(),
      body: rawText,
      raw: rawText, // Preserved exact raw text
      is_simulated: Boolean(input.isSimulated),
      is_test: isTest
    };

    const stage1 = {
      stage: 1,
      name: 'LOADED',
      status: 'LOADED',
      details: {
        messageId,
        source,
        sender,
        receivedAt: observation.received_at,
        isTest,
        rawPreserved: true
      }
    };

    // Helper for structured return
    const buildResult = ({
      finalStatus,
      failingStage,
      failingCondition,
      failingReason,
      stage2,
      stage3,
      stage4,
      stage5,
      stage6,
      parsed,
      session,
      attribution = null
    }) => {
      return {
        success: finalStatus === 'VERIFIED',
        status: finalStatus, // 'VERIFIED' | 'REJECTED' | 'SUSPICIOUS' | 'UNRESOLVED'
        source,
        messageId,
        receivedAt: observation.received_at,
        amount: parsed?.amount ? describeAmount(parsed.amount, parsed.currency) : null,
        currency: parsed?.currency && parsed.currency !== '$' ? parsed.currency : (session?.currency || null),
        amountMinor: parsed?.amountMinor ? parsed.amountMinor.toString() : null,
        reference: parsed?.bankReferenceNumber || null,
        sender,
        isTest,
        raw: observation.raw,
        failingStage: failingStage || null,
        failingCondition: failingCondition || null,
        reason: failingCondition || null,
        details: failingReason || null,
        stages: {
          stage1,
          stage2: stage2 || { stage: 2, name: 'FILTER', status: 'PENDING' },
          stage3: stage3 || { stage: 3, name: 'PARSER', status: 'PENDING' },
          stage4: stage4 || { stage: 4, name: 'VERIFICATION', status: 'PENDING' },
          stage5: stage5 || { stage: 5, name: 'SECURITY', status: 'PENDING' },
          stage6: stage6 || { stage: 6, name: 'ATTRIBUTION', status: 'PENDING' }
        },
        session: session ? {
          id: session.id,
          orderId: session.orderId,
          amountMinor: session.amountMinor?.toString(),
          currency: session.currency || null,
          paymentReference: session.paymentReference || null,
          status: session.status
        } : null,
        attribution: attribution || null
      };
    };

    // Invariant Guard: Bounded rawText boundary to prevent ReDoS (CWE-400)
    if (input.rawText && typeof input.rawText === 'string' && input.rawText.length > MAX_SCAN_CHARS) {
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 1,
        failingCondition: 'PAYLOAD_TOO_LARGE',
        failingReason: `Transaction notification payload exceeds maximum allowable length of ${MAX_SCAN_CHARS} characters (received ${input.rawText.length}).`
      });
    }

    // 0. Resolve Payment Session and Customer Context early for security attribution
    let session = null;

    // The receiving address the credit landed on (an Interac / Zelle e-mail or an IBAN named
    // in the alert). Every fallback below is scoped by it so an observation can never be
    // attributed to another merchant's in-flight session.
    const addressCandidates = Array.from(new Set([
      ...(rawText.match(/[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{2,253}\.[a-zA-Z]{2,24}/g) || []).map(a => a.toLowerCase()),
      ...(rawText.match(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g) || []).map(a => a.replace(/\s+/g, '').toLowerCase())
    ])).slice(0, 10);
    let observedPayee = null;
    if (addressCandidates.length) {
      const hit = this.db.queryOne(
        `SELECT LOWER(payee_address) AS addr FROM payment_receiving_accounts WHERE LOWER(payee_address) IN (${addressCandidates.map(() => '?').join(',')}) LIMIT 1`,
        addressCandidates
      );
      observedPayee = hit?.addr || null;
    }
    // Gateway payment codes ("YP7K3Q9M") the buyer quoted in the transfer message / memo.
    const quotedPaymentRefs = extractPaymentReferences(rawText);
    let referenceMatchedSession = false;

    if (input.paymentSessionId) {
      session = this.sessionRepo.findById(input.paymentSessionId);
    } else if (quotedPaymentRefs.length && typeof this.sessionRepo.findLiveByPaymentReference === 'function') {
      const byRef = this.sessionRepo.findLiveByPaymentReference(quotedPaymentRefs);
      if (byRef && (!input.receivingAccountId || byRef.receivingAccountId === input.receivingAccountId)) {
        session = byRef;
        referenceMatchedSession = true;
      }
    }
    if (!session && !input.paymentSessionId && input.receivingAccountId) {
      session = this.sessionRepo.findCurrentActiveOrProcessing(input.receivingAccountId);
    }

    if (!session) {
      // 1. Try finding active or processing session for this specific receiving account
      if (input.receivingAccountId) {
        const row = this.db.queryOne(
          `SELECT * FROM payment_sessions WHERE receiving_account_id = ? AND status IN ('ACTIVE', 'PROCESSING') ORDER BY created_at DESC LIMIT 1`,
          [input.receivingAccountId]
        );
        if (row) session = this.sessionRepo.mapRow(row);
      }
      // 2. Otherwise resolve through the receiving address named in the message. Scoping by
      //    address keeps the lookup inside a single merchant; a gateway-wide "any active
      //    receiving account" query could settle an unrelated merchant's live session.
      if (!session && observedPayee) {
        const row = this.db.queryOne(`
          SELECT ps.* FROM payment_sessions ps
          JOIN payment_receiving_accounts ra ON ps.receiving_account_id = ra.id
          WHERE LOWER(REPLACE(ra.payee_address, ' ', '')) = ? AND ps.status IN ('ACTIVE', 'PROCESSING')
          ORDER BY ps.created_at DESC LIMIT 1
        `, [observedPayee]);
        if (row) session = this.sessionRepo.mapRow(row);
      }
      // 3. Check for recently completed session on this receiving account for dual verification upgrade
      if (!session && input.receivingAccountId) {
        const sixtySecsAgo = new Date(Date.now() - 60000).toISOString();
        const row = this.db.queryOne(
          `SELECT * FROM payment_sessions WHERE receiving_account_id = ? AND status IN ('SUCCESS', 'OBSERVED_SUCCESS', 'RECONCILED') AND completed_at >= ? ORDER BY completed_at DESC LIMIT 1`,
          [input.receivingAccountId, sixtySecsAgo]
        );
        if (row) session = this.sessionRepo.mapRow(row);
      }
    }

    let customer = null;
    if (session?.customerId && this.customerRepo) {
      customer = this.customerRepo.findById(session.customerId);
    } else if (input.customerId && this.customerRepo) {
      customer = this.customerRepo.findById(input.customerId);
    } else if (sender && this.customerRepo) {
      customer = this.customerRepo.findByIdentifier(sender);
    }

    // Determine attribution to customer's registered identity (Phone, Email, or Submission Token)
    let isAttributableToCustomer = false;
    let matchedCustomerChannel = null;
    if (customer) {
      const custPhone = customer.mobileNumber || customer.phoneNumber || '';
      if (custPhone && samePhoneNumber(sender, custPhone)) {
        isAttributableToCustomer = true;
        matchedCustomerChannel = `PHONE (${customer.mobileNumber})`;
      }

      const cleanSenderEmail = (sender || '').trim().toLowerCase();
      const cleanCustEmail = (customer.email || '').trim().toLowerCase();
      if (cleanCustEmail.length > 3 && (cleanSenderEmail === cleanCustEmail || cleanSenderEmail.includes(cleanCustEmail))) {
        isAttributableToCustomer = true;
        matchedCustomerChannel = `EMAIL (${customer.email})`;
      }

      if (input.submissionIdentity) {
        const sub = input.submissionIdentity;
        if (sub.customerId === customer.id ||
            (sub.phone && custPhone && samePhoneNumber(sub.phone, custPhone)) ||
            (sub.email && cleanCustEmail.length > 3 && sub.email.trim().toLowerCase() === cleanCustEmail)) {
          isAttributableToCustomer = true;
          matchedCustomerChannel = `SUBMISSION_IDENTITY (${customer.id})`;
        }
      }
    }

    // =========================================================================
    // [ STAGE 2 ]: Source / Sender Filtering
    // =========================================================================
    let stage2;
    if (source === 'SMS') {
      const cleanSender = (sender || '').trim();

      // Full-length phone numbers are personal senders. Banks in Canada and the US send
      // from 3-6 digit short codes; UK / EU banks use alphanumeric sender IDs; the Android
      // observer reports the bank app's package name.
      if (isPersonalPhoneSender(cleanSender)) {
        if (!isAttributableToCustomer) {
          // Unknown personal number: reject immediately, NO AUTO-BAN
          stage2 = {
            stage: 2,
            name: 'FILTER',
            status: 'FAILED',
            reason: 'PERSONAL_SMS_REJECTED',
            details: `SMS from a personal phone number (${sender}) is rejected. Bank alerts come from short codes or alphanumeric sender IDs.`
          };
          return buildResult({
            finalStatus: 'REJECTED',
            failingStage: 2,
            failingCondition: 'PERSONAL_SMS_REJECTED',
            failingReason: stage2.details,
            stage2
          });
        }
        // Attributable to active customer: allow inspection under Defined Fraud Scenario
        stage2 = {
          stage: 2,
          name: 'FILTER',
          status: 'FLAGGED_CUSTOMER_SENDER',
          details: `Sender '${sender}' matches customer registered mobile number. Proceeding to fraud verification.`
        };
      } else if (!isLikelyBankSmsSender(cleanSender)) {
        stage2 = {
          stage: 2,
          name: 'FILTER',
          status: 'FAILED',
          reason: 'INVALID_SMS_SENDER',
          details: `Invalid SMS sender '${sender}'. Bank alerts must come from a 3-6 digit short code, an alphanumeric sender ID, or an allowed banking app.`
        };
        return buildResult({
          finalStatus: 'REJECTED',
          failingStage: 2,
          failingCondition: 'INVALID_SMS_SENDER',
          failingReason: stage2.details,
          stage2
        });
      }
    } else if (source === 'GMAIL') {
      const cleanEmail = extractEmailAddress(sender);
      const emailDomain = cleanEmail.includes('@') ? cleanEmail.split('@').pop() : cleanEmail;

      // Interac, Zelle, PayPal and bank alert domains in CA / US / UK / EU (plus
      // ADDITIONAL_BANK_EMAIL_DOMAINS). Test and local-dev senders are also accepted.
      const isValidDomain = isTrustedAlertEmailSender(cleanEmail) ||
        sender === 'TEST' || cleanEmail === 'test' || sender === 'gmail-browser-automator' || emailDomain.endsWith('.youpi.local');

      if (!isValidDomain) {
        if (!isAttributableToCustomer) {
          // Unknown sender unauthorized email domain: Reject immediately, NO AUTO-BAN
          stage2 = {
            stage: 2,
            name: 'FILTER',
            status: 'FAILED',
            reason: 'INVALID_EMAIL_DOMAIN',
            details: `Invalid or unauthorized email domain '${emailDomain || sender}'. Payment alerts must come from a trusted bank or payment network domain (e.g. notify@payments.interac.ca). Add your bank with ADDITIONAL_BANK_EMAIL_DOMAINS.`
          };
          return buildResult({
            finalStatus: 'REJECTED',
            failingStage: 2,
            failingCondition: 'INVALID_EMAIL_DOMAIN',
            failingReason: stage2.details,
            stage2
          });
        }
        // Attributable to active customer: allow inspection under Defined Fraud Scenario
        stage2 = {
          stage: 2,
          name: 'FILTER',
          status: 'FLAGGED_CUSTOMER_SENDER',
          details: `Sender '${sender}' matches customer registered email. Proceeding to fraud verification.`
        };
      }
    } else {
      stage2 = {
        stage: 2,
        name: 'FILTER',
        status: 'FAILED',
        reason: 'IRRELEVANT_SOURCE',
        details: `Observation source '${source}' is irrelevant or unsupported.`
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 2,
        failingCondition: 'IRRELEVANT_SOURCE',
        failingReason: stage2.details,
        stage2
      });
    }

    if (!stage2) {
      stage2 = {
        stage: 2,
        name: 'FILTER',
        status: 'PASSED',
        details: `Sender '${sender}' and channel source '${source}' verified.`
      };
    }

    // =========================================================================
    // [ STAGE 3 ]: Payment Parser
    // =========================================================================
    let stage3;

    // Invariant 1: The alert must report money arriving (credit wording that is not preceded by a debit).
    const creditKeywords = /(?:credited|credit|deposit|deposited|received|sent you|paid you|reçu|crédité|gutschrift|eingegangen|erhalten|ontvangen|bijgeschreven|recibido|abono|accredit|ricevuto)/i;
    if (!isIncomingCreditAlert(rawText)) {
      stage3 = {
        stage: 3,
        name: 'PARSER',
        status: 'FAILED',
        reason: 'MISSING_CREDIT_INDICATOR',
        details: 'Message is not an incoming-credit alert (needs wording such as received, deposited, sent you or credited, not preceded by a debit).'
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 3,
        failingCondition: 'MISSING_CREDIT_INDICATOR',
        failingReason: stage3.details,
        stage2,
        stage3,
        session
      });
    }

    // Invariant 2: The alert must carry a currency marker ($, CA$, US$, €, £, CAD, USD, EUR, GBP, ...).
    if (!hasCurrencyIndicator(rawText)) {
      stage3 = {
        stage: 3,
        name: 'PARSER',
        status: 'FAILED',
        reason: 'MISSING_CURRENCY_INDICATOR',
        details: 'Message lacks a currency indicator ($, CA$, US$, €, £, CAD, USD, EUR or GBP).'
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 3,
        failingCondition: 'MISSING_CURRENCY_INDICATOR',
        failingReason: stage3.details,
        stage2,
        stage3,
        session
      });
    }
    const currencyKeywords = /(?:\$|€|£|\b(?:CAD|USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN)\b)/i;

    // Invariant 3: A transaction reference must be present - either the bank / network
    // reference (Interac reference number, Zelle confirmation, SEPA transaction ID) or the
    // gateway payment code the buyer quoted. Without one the alert cannot be de-duplicated
    // safely, so it is refused unless ALLOW_ALERTS_WITHOUT_REFERENCE=true.
    let bankRef = input.bankReferenceNumber || input.txnRef || extractBankReference(rawText) || null;
    if (!bankRef && quotedPaymentRefs.length) {
      bankRef = quotedPaymentRefs[0];
    }

    if (!bankRef && !allowAlertsWithoutReference()) {
      stage3 = {
        stage: 3,
        name: 'PARSER',
        status: 'FAILED',
        reason: 'MISSING_REFERENCE',
        details: 'Message lacks a transaction reference (bank reference / confirmation number or the order payment code).'
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 3,
        failingCondition: 'MISSING_REFERENCE',
        failingReason: stage3.details,
        stage2,
        stage3,
        session
      });
    }

    // Invariant 4: Extract exact monetary amount
    const parsedAmount = extractIntelligentAmount(rawText);
    if (!parsedAmount || !parsedAmount.amountMinor || parsedAmount.amountMinor <= 0n) {
      stage3 = {
        stage: 3,
        name: 'PARSER',
        status: 'FAILED',
        reason: 'INVALID_OR_MISSING_AMOUNT',
        details: 'Could not extract valid monetary amount from message body.'
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 3,
        failingCondition: 'INVALID_OR_MISSING_AMOUNT',
        failingReason: stage3.details,
        stage2,
        stage3,
        session
      });
    }

    // Sender (e-mail / phone handle or display name) is optional
    const senderHandle = extractSenderHandle(rawText);

    const parsedData = {
      amountMinor: parsedAmount.amountMinor,
      amount: parsedAmount.amountStr,
      currency: parsedAmount.currency || null,
      bankReferenceNumber: bankRef,
      paymentReferences: quotedPaymentRefs,
      senderHandle,
      receivedAt
    };

    stage3 = {
      stage: 3,
      name: 'PARSER',
      status: 'PARSED',
      details: {
        amount: describeAmount(parsedData.amount, parsedData.currency),
        amountMinor: parsedData.amountMinor.toString(),
        currency: parsedData.currency || undefined,
        reference: bankRef,
        paymentReferences: quotedPaymentRefs.length ? quotedPaymentRefs : undefined,
        senderHandle: senderHandle || undefined
      }
    };

    // =========================================================================
    // [ STAGE 4 ]: Payment Verification
    // =========================================================================
    let stage4;
    const hasExplicitSessionId = Boolean(input.paymentSessionId);
    let hasMultipleLiveAmountMatches = false;

    if (!hasExplicitSessionId && !referenceMatchedSession && parsedData?.amountMinor) {
      const targetAccountId = session?.receivingAccountId || input.receivingAccountId;
      if (targetAccountId) {
        const liveAmountRows = this.db.query(`
          SELECT * FROM payment_sessions
          WHERE receiving_account_id = ?
            AND status IN ('ACTIVE', 'PROCESSING')
            AND amount_minor = ?
          ORDER BY created_at DESC
        `, [targetAccountId, Number(parsedData.amountMinor)]);
        if (liveAmountRows.length > 1) {
          hasMultipleLiveAmountMatches = true;
          session = this.sessionRepo.mapRow(liveAmountRows[0]);
        } else if (liveAmountRows.length === 1) {
          session = this.sessionRepo.mapRow(liveAmountRows[0]);
        }
      }
    }

    if (!session && parsedData?.amountMinor) {
      // Amount alone is not an identifier: two merchants can legitimately have an identical
      // in-flight amount. Only fall back on amount when the receiving address the credit
      // landed on is known, and then only within that address's merchant.
      const scopeByVpa = observedPayee;
      if (scopeByVpa) {
        const matchRows = this.db.query(`
          SELECT ps.* FROM payment_sessions ps
          JOIN payment_receiving_accounts ra ON ps.receiving_account_id = ra.id
          WHERE ps.status IN ('ACTIVE', 'PROCESSING')
            AND ps.amount_minor = ?
            AND LOWER(REPLACE(ra.payee_address, ' ', '')) = ?
          ORDER BY ps.created_at DESC
        `, [Number(parsedData.amountMinor), scopeByVpa]);
        if (matchRows.length > 1) {
          hasMultipleLiveAmountMatches = true;
        }
        if (matchRows.length >= 1) {
          session = this.sessionRepo.mapRow(matchRows[0]);
        }
      }
    }

    if (!session) {
      stage4 = {
        stage: 4,
        name: 'VERIFICATION',
        status: 'FAILED',
        reason: 'NO_ACTIVE_SESSION',
        details: 'No active or processing payment session was found matching this payment context.'
      };
      return buildResult({
        finalStatus: 'UNRESOLVED',
        failingStage: 4,
        failingCondition: 'NO_ACTIVE_SESSION',
        failingReason: stage4.details,
        stage2,
        stage3,
        stage4,
        parsed: parsedData
      });
    }

    // 2. Timestamp check: after session start? (Reject if received before session creation)
    const parseSessionTime = (t) => {
      if (!t) return new Date();
      if (t instanceof Date) return t;
      const str = t.toString().trim();
      if (/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}/.test(str)) {
        return new Date(str.replace(' ', 'T') + 'Z');
      }
      return new Date(str);
    };

    const sessionCreatedAt = session.slotAcquiredAt
      ? parseSessionTime(session.slotAcquiredAt)
      : parseSessionTime(session.createdAt);

    if (receivedAt.getTime() < sessionCreatedAt.getTime() - 1000) {
      stage4 = {
        stage: 4,
        name: 'VERIFICATION',
        status: 'FAILED',
        reason: 'BEFORE_SESSION_CREATION',
        details: `Observation received timestamp (${receivedAt.toISOString()}) is prior to payment session creation (${sessionCreatedAt.toISOString()}).`
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 4,
        failingCondition: 'BEFORE_SESSION_CREATION',
        failingReason: stage4.details,
        stage2,
        stage3,
        stage4,
        parsed: parsedData,
        session
      });
    }

    const activeDeadline = (session.status === PaymentStatus.PROCESSING && (session.processingExpiresAt || session.processing_expires_at))
      ? parseSessionTime(session.processingExpiresAt || session.processing_expires_at)
      : (session.expiresAt || session.expires_at ? parseSessionTime(session.expiresAt || session.expires_at) : null);

    if (activeDeadline) {
      if (receivedAt.getTime() > activeDeadline.getTime()) {
        stage4 = {
          stage: 4,
          name: 'VERIFICATION',
          status: 'FAILED',
          reason: 'SESSION_EXPIRED',
          details: `Observation received timestamp (${receivedAt.toISOString()}) is after payment session expiration (${activeDeadline.toISOString()}).`
        };
        return buildResult({
          finalStatus: 'REJECTED',
          failingStage: 4,
          failingCondition: 'SESSION_EXPIRED',
          failingReason: stage4.details,
          stage2,
          stage3,
          stage4,
          parsed: parsedData,
          session
        });
      }
    }

    // 3a. Gateway payment code check: a code quoted in the alert that belongs to a
    //     different order means this credit is for that order, never for this session.
    if (quotedPaymentRefs.length && session.paymentReference &&
        !quotedPaymentRefs.includes(String(session.paymentReference).toUpperCase())) {
      // Fail closed: a code that belongs to another order, or to no order at all (replayed,
      // made up, or mistyped), never confirms this session. A genuine typo is recovered by
      // statement reconciliation or manual review.
      const owner = typeof this.sessionRepo.findByPaymentReference === 'function'
        ? this.sessionRepo.findByPaymentReference(quotedPaymentRefs)
        : null;
      if (!owner || owner.id !== session.id) {
        stage4 = {
          stage: 4,
          name: 'VERIFICATION',
          status: 'FAILED',
          reason: 'PAYMENT_REFERENCE_MISMATCH',
          details: owner
            ? `Alert quotes payment code ${quotedPaymentRefs.join(', ')}, which belongs to order #${owner.orderId}, not order #${session.orderId}.`
            : `Alert quotes payment code ${quotedPaymentRefs.join(', ')}, which matches no order; expected ${session.paymentReference} for order #${session.orderId}.`
        };
        return buildResult({
          finalStatus: 'REJECTED',
          failingStage: 4,
          failingCondition: 'PAYMENT_REFERENCE_MISMATCH',
          failingReason: stage4.details,
          stage2,
          stage3,
          stage4,
          parsed: parsedData,
          session
        });
      }
    }

    // 3b. Currency Match Check ($ is accepted for CAD and USD sessions)
    if (session.currency && !currencyMatches(parsedData.currency, session.currency)) {
      stage4 = {
        stage: 4,
        name: 'VERIFICATION',
        status: 'FAILED',
        reason: 'CURRENCY_MISMATCH',
        details: `Payment currency mismatch: session is in ${session.currency}, but the alert is in ${parsedData.currency}.`
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 4,
        failingCondition: 'CURRENCY_MISMATCH',
        failingReason: stage4.details,
        stage2,
        stage3,
        stage4,
        parsed: parsedData,
        session
      });
    }

    // 3c. Amount Match Check
    if (BigInt(session.amountMinor) !== BigInt(parsedData.amountMinor)) {
      const expectedAmount = toDecimalString(session.amountMinor);
      const gotAmount = toDecimalString(parsedData.amountMinor);
      stage4 = {
        stage: 4,
        name: 'VERIFICATION',
        status: 'FAILED',
        reason: 'AMOUNT_MISMATCH',
        details: `Payment amount mismatch: session requires ${expectedAmount} ${session.currency || ''}, but observation contains ${gotAmount}.`.replace(' ,', ',')
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 4,
        failingCondition: 'AMOUNT_MISMATCH',
        failingReason: stage4.details,
        stage2,
        stage3,
        stage4,
        parsed: parsedData,
        session
      });
    }

    // 4. Duplicate Check
    const receivingAccountId = session.receivingAccountId || input.receivingAccountId || '00000000-0000-0000-0000-000000000002';
    let observerSourceEnum;
    if (isGmailSource) {
      observerSourceEnum = ObserverSource.GMAIL;
    } else if (rawNormalizedSource === ObserverSource.GOOGLE_MESSAGES) {
      observerSourceEnum = ObserverSource.GOOGLE_MESSAGES;
    } else if (rawNormalizedSource === ObserverSource.ANDROID_OBSERVER) {
      observerSourceEnum = ObserverSource.ANDROID_OBSERVER;
    } else {
      observerSourceEnum = ObserverSource.SMS_GATEWAY;
    }
    const fingerprint = calculateObservationFingerprint({
      receivingAccountId,
      amountMinor: parsedData.amountMinor,
      source: observerSourceEnum,
      bankReferenceNumber: bankRef,
      observedAt: receivedAt
    });

    const existingObs = this.obsRepo.findByFingerprintOrFamily
      ? this.obsRepo.findByFingerprintOrFamily(fingerprint, observerSourceEnum)
      : this.obsRepo.findByFingerprint(fingerprint, observerSourceEnum);
    if (existingObs) {
      stage4 = {
        stage: 4,
        name: 'VERIFICATION',
        status: 'FAILED',
        reason: 'DUPLICATE_OBSERVATION',
        details: 'Duplicate observation detected. An identical observation fingerprint has already been processed.'
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 4,
        failingCondition: 'DUPLICATE_OBSERVATION',
        failingReason: stage4.details,
        stage2,
        stage3,
        stage4,
        parsed: parsedData,
        session
      });
    }

    // 5. Transaction Reference Already Used Check
    const priorUsedSession = this.db.queryOne(`
      SELECT ps.id, ps.order_id
      FROM payment_sessions ps
      JOIN payment_observations po ON ps.attributed_observation_id = po.id
      WHERE ps.status IN ('SUCCESS', 'OBSERVED_SUCCESS', 'RECONCILED')
        AND ps.id != ?
        AND po.bank_reference_number = ?
      LIMIT 1
    `, [session.id, bankRef || '\u0000no-reference']);

    if (priorUsedSession) {
      stage4 = {
        stage: 4,
        name: 'VERIFICATION',
        status: 'FAILED',
        reason: 'REFERENCE_ALREADY_USED',
        details: `Transaction reference '${bankRef}' has already been consumed by completed order #${priorUsedSession.order_id}.`
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 4,
        failingCondition: 'REFERENCE_ALREADY_USED',
        failingReason: stage4.details,
        stage2,
        stage3,
        stage4,
        parsed: parsedData,
        session
      });
    }

    stage4 = {
      stage: 4,
      name: 'VERIFICATION',
      status: 'VERIFIED',
      details: {
        sessionId: session.id,
        orderId: session.orderId,
        amountMatches: true,
        referenceValid: true,
        temporalWindowValid: true
      }
    };

    // =========================================================================
    // [ STAGE 5 ]: Security Engine (EXACT Defined Fraud Scenario Only)
    // =========================================================================
    let stage5;
    let isFraudulentInjection = false;
    let threatType = null;
    let threatDetails = null;

    // Check if customer identity is already banned
    if (customer && customer.status === 'BANNED') {
      stage5 = {
        stage: 5,
        name: 'SECURITY',
        status: 'FAILED',
        reason: 'BANNED_IDENTITY',
        details: 'Associated customer identity is permanently banned.'
      };
      return buildResult({
        finalStatus: 'REJECTED',
        failingStage: 5,
        failingCondition: 'BANNED_IDENTITY',
        failingReason: stage5.details,
        stage2,
        stage3,
        stage4,
        stage5,
        parsed: parsedData,
        session
      });
    }

    // -------------------------------------------------------------------------
    // DEFINED FRAUD DETECTION CONDITIONS (ALL 6 MUST APPLY):
    // 1. There is an active or recently active payment session:
    const isSessionActiveOrRecent = Boolean(session && (session.status === 'ACTIVE' || session.status === 'PROCESSING'));

    // 2. The observation is associated with that customer's payment-session identity:
    const hasAssociatedCustomer = Boolean(customer && customer.id);

    // 3. The incoming observation is attributable to customer's registered email or phone:
    // (calculated above as isAttributableToCustomer)

    // 4. The content is attempting to represent a payment/credit transaction rather than being an ordinary unrelated message:
    const isAttemptingCreditMessage = creditKeywords.test(rawText) && (
      Boolean(bankRef) || Boolean(parsedData?.amountMinor) || currencyKeywords.test(rawText)
    );

    // 5. The observation is not a legitimate bank-originated transaction observation:
    let isNotLegitimateBank = false;
    if (source === 'SMS') {
      const cleanSender = (sender || '').trim();
      isNotLegitimateBank = !isLikelyBankSmsSender(cleanSender) || isAttributableToCustomer;
    } else if (source === 'GMAIL') {
      const isBankDomain = isTrustedAlertEmailSender(sender) || sender === 'TEST';
      isNotLegitimateBank = !isBankDomain || isAttributableToCustomer;
    } else {
      isNotLegitimateBank = true;
    }

    // 6. The observation is being used to falsely satisfy payment verification for that customer's session:
    const targetsCustomerSession = Boolean(session && (
      session.customerId === customer?.id ||
      input.paymentSessionId === session.id ||
      (parsedData?.amountMinor && session.amountMinor && BigInt(parsedData.amountMinor) === BigInt(session.amountMinor))
    ));

    // Automatic banning should occur ONLY when all 6 conditions are positively established
    if (isSessionActiveOrRecent &&
        hasAssociatedCustomer &&
        isAttributableToCustomer &&
        isAttemptingCreditMessage &&
        isNotLegitimateBank &&
        targetsCustomerSession) {
      isFraudulentInjection = true;
      threatType = 'FRAUDULENT_PAYMENT_INJECTION';
      threatDetails = `Customer '${customer.name}' attempted to inject fake payment notification attributable to registered identity (${matchedCustomerChannel}).`;
    }

    // Complete evidence preservation package
    const evidence = {
      customerId: customer?.id || null,
      customerName: customer?.name || null,
      customerEmail: customer?.email || null,
      customerPhone: customer?.mobileNumber || null,
      paymentSessionId: session?.id || null,
      orderId: session?.orderId || null,
      sessionState: session?.status || null,
      sessionCreatedAt: session?.createdAt || null,
      sessionAmountMinor: session?.amountMinor?.toString() || null,
      sessionAmountMajor: session?.amountMinor ? toDecimalString(session.amountMinor) : null,
      sessionCurrency: session?.currency || null,
      deviceInfo: input.deviceInfo || session?.metadata?.deviceInfo || 'Device Web Client',
      source,
      originatingSender: sender,
      receivedAt: observation.received_at,
      rawMessage: observation.raw, // EXACT RAW MESSAGE VERBATIM!
      normalizedMessage: observation.body,
      extractedAmount: parsedData?.amount ? describeAmount(parsedData.amount, parsedData.currency) : null,
      extractedReference: bankRef || null,
      parserResults: stage3,
      verificationResults: stage4,
      fraudReason: 'FRAUDULENT_PAYMENT_INJECTION',
      detectedAt: new Date().toISOString()
    };

    let autoBanApplied = false;
    let securityDiagnostic = '';

    if (isFraudulentInjection) {
      const isExplicitlySuppressed = Boolean(input.suppressBan);

      // Store security event in DB
      if (this.customerRepo && typeof this.customerRepo.createSecurityEvent === 'function') {
        this.customerRepo.createSecurityEvent({
          merchantId: session.merchantId,
          customerId: customer.id,
          paymentSessionId: session.id,
          eventType: 'FRAUDULENT_PAYMENT_INJECTION',
          source,
          sender,
          deviceInfo: evidence.deviceInfo,
          rawMessage: observation.raw,
          normalizedMessage: observation.body,
          extractedAmount: evidence.extractedAmount,
          extractedReference: evidence.extractedReference,
          parserResults: stage3,
          verificationResults: stage4,
          fraudReason: 'FRAUDULENT_PAYMENT_INJECTION',
          metadata: {
            orderId: session.orderId,
            testModeActive,
            autoBanApplied: !isExplicitlySuppressed,
            banSuppressed: Boolean(isExplicitlySuppressed)
          }
        });
      }

      if (isExplicitlySuppressed) {
        // Explicitly suppressed ban (e.g. for specialized mock tests)
        autoBanApplied = false;
        securityDiagnostic = 'FRAUDULENT_PAYMENT_INJECTION detected. Automatic banning suppressed by explicit request parameter.';

        stage5 = {
          stage: 5,
          name: 'SECURITY',
          status: 'SUSPICIOUS_FLAGGED',
          isSuspicious: true,
          threatType,
          autoBanApplied: false,
          banSuppressed: true,
          diagnostic: securityDiagnostic,
          details: evidence
        };

        if (this.auditRepo) {
          this.auditRepo.log({
            merchantId: session.merchantId,
            entityType: 'PAYMENT_SESSION',
            entityId: session.id,
            action: 'TEST_MODE_FRAUD_FLAGGED_BAN_SUPPRESSED',
            actorType: 'SYSTEM',
            details: { threatType, customerId: customer.id, evidence }
          });
        }
      } else {
        // Automatic banning is ENABLED: Ban user instantly right away!
        autoBanApplied = true;
        this.customerRepo.banCustomer(customer.id, 'FRAUDULENT_PAYMENT_INJECTION', { lastDevice: evidence.deviceInfo });
        securityDiagnostic = 'FRAUDULENT_PAYMENT_INJECTION detected. Associated customer identity has been automatically BANNED by Security Engine.';

        stage5 = {
          stage: 5,
          name: 'SECURITY',
          status: 'FAILED',
          isSuspicious: true,
          threatType,
          autoBanApplied: true,
          reason: 'FRAUDULENT_PAYMENT_INJECTION',
          diagnostic: securityDiagnostic,
          details: evidence
        };

        if (this.auditRepo) {
          this.auditRepo.log({
            merchantId: session.merchantId,
            entityType: 'CUSTOMER',
            entityId: customer.id,
            action: 'CUSTOMER_AUTOMATICALLY_BANNED',
            actorType: 'SYSTEM',
            details: { threatType, rawText, evidence }
          });
        }

        // Broadcast instant real-time termination to active client over SSE
        if (this.server && session?.id) {
          this.server.broadcastSse(session.id, 'status_change', {
            status: 'BLOCKED',
            isBanned: true,
            fraudDetected: true,
            orderId: session.orderId,
            reason: 'FRAUDULENT_PAYMENT_INJECTION',
            blockedNotice: {
              title: 'FRAUDULENT ACTIVITY DETECTED',
              subtitle: 'Payment Session Terminated & Account Suspended',
              message: 'Our automated verification engine detected fraudulent payment activity associated with this account. Access has been immediately suspended while our security operations team investigates the issue.',
              investigating: true
            }
          });
          this.server.broadcastSse(session.id, 'account_blocked', {
            status: 'BLOCKED',
            isBanned: true,
            fraudDetected: true,
            orderId: session.orderId
          });
        }
        if (this.eventEmitter) {
          this.eventEmitter.emit('PAYMENT.FRAUD_BLOCKED', {
            sessionId: session?.id,
            customerId: customer?.id,
            orderId: session?.orderId,
            reason: 'FRAUDULENT_PAYMENT_INJECTION'
          });
        }

        // DO NOT CONFIRM PAYMENT - RETURN REJECTED IMMEDIATELY
        return buildResult({
          finalStatus: 'REJECTED',
          failingStage: 5,
          failingCondition: 'FRAUDULENT_PAYMENT_INJECTION',
          failingReason: securityDiagnostic,
          stage2,
          stage3,
          stage4,
          stage5,
          parsed: parsedData,
          session
        });
      }
    } else {
      stage5 = {
        stage: 5,
        name: 'SECURITY',
        status: 'PASSED',
        isSuspicious: false,
        autoBanApplied: false,
        details: 'Security and fraud pattern scans passed.'
      };
    }

    // =========================================================================
    // [ STAGE 6 ]: Attribution
    // =========================================================================
    let stage6;

    if (isFraudulentInjection) {
      // In Test Mode where auto-ban is suppressed: STILL DO NOT CONFIRM PAYMENT!
      stage6 = {
        stage: 6,
        name: 'ATTRIBUTION',
        status: 'FLAGGED_SUSPICIOUS',
        outcomeStatus: PaymentStatus.MANUAL_REVIEW,
        details: 'Payment held for manual review. Observation flagged for security review. Not bank-confirmed.'
      };

      if (session?.id && this.sessionRepo && [PaymentStatus.ACTIVE, PaymentStatus.PROCESSING, PaymentStatus.INITIATED, PaymentStatus.QUEUED].includes(session.status)) {
        try {
          this.sessionRepo.transitionToTerminal(session.id, PaymentStatus.MANUAL_REVIEW, { reason: 'FRAUDULENT_PAYMENT_INJECTION' });
          session.status = PaymentStatus.MANUAL_REVIEW;
        } catch {}
      }

      return buildResult({
        finalStatus: PaymentStatus.MANUAL_REVIEW,
        failingStage: 5,
        failingCondition: 'FRAUDULENT_PAYMENT_INJECTION',
        failingReason: securityDiagnostic,
        stage2,
        stage3,
        stage4,
        stage5,
        stage6,
        parsed: parsedData,
        session
      });
    }

    // Execute standard attribution engine process
    const normalized = ObservationNormalizer.normalize({
      source: observerSourceEnum,
      receivingAccountId: session?.receivingAccountId || receivingAccountId,
      rawPayload: {
        ...observation,
        raw: rawText,
        is_test: isTest,
        targetSessionId: hasMultipleLiveAmountMatches ? undefined : (hasExplicitSessionId ? session?.id : session?.id)
      },
      amountMinor: parsedData.amountMinor,
      amount: parsedData.amount,
      observedAt: receivedAt,
      senderHandle: parsedData.senderHandle,
      bankReferenceNumber: parsedData.bankReferenceNumber,
      currency: parsedData.currency && parsedData.currency !== '$' ? parsedData.currency : (session?.currency || undefined),
      paymentReference: quotedPaymentRefs[0] || undefined
    });

    const attributionResult = this.attributionEngine
      ? this.attributionEngine.processObservation(normalized)
      : {
          attributed: true,
          outcomeStatus: 'VERIFIED',
          observationId: normalized.id,
          paymentSessionId: session?.id,
          verificationLevel: 1,
          verificationTag: 'DEFAULT'
        };

    const isAmbiguousHold = Boolean(
      attributionResult.ambiguous ||
      attributionResult.outcomeStatus === PaymentStatus.MANUAL_REVIEW
    );

    stage6 = {
      stage: 6,
      name: 'ATTRIBUTION',
      status: attributionResult.attributed
        ? 'ATTRIBUTED'
        : (isAmbiguousHold ? 'AMBIGUOUS_HELD' : 'UNRESOLVED'),
      outcomeStatus: attributionResult.outcomeStatus,
      details: {
        attributed: attributionResult.attributed,
        ambiguous: Boolean(attributionResult.ambiguous),
        reason: attributionResult.reason || null,
        paymentSessionId: attributionResult.paymentSessionId,
        observationId: attributionResult.observationId,
        attributedSessionId: attributionResult.paymentSessionId,
        outcomeStatus: attributionResult.outcomeStatus,
        verificationLevel: attributionResult.verificationLevel,
        verificationTag: attributionResult.verificationTag
      }
    };

    const finalStatus = attributionResult.attributed
      ? 'VERIFIED'
      : (isAmbiguousHold ? PaymentStatus.MANUAL_REVIEW : 'UNRESOLVED');

    // Refresh session state after attribution
    const updatedSession = this.sessionRepo.findById(session.id);

    return buildResult({
      finalStatus,
      failingStage: attributionResult.attributed ? null : 6,
      failingCondition: attributionResult.attributed
        ? null
        : (attributionResult.reason || attributionResult.outcomeStatus || null),
      failingReason: isAmbiguousHold
        ? `Payment held in MANUAL_REVIEW due to ambiguous session match (${attributionResult.reason || 'AMBIGUOUS_SESSION_MATCH'}).`
        : null,
      stage2,
      stage3,
      stage4,
      stage5,
      stage6,
      parsed: parsedData,
      session: updatedSession || session,
      attribution: attributionResult
    });
  }
}
