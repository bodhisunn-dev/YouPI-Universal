package com.youpi.observer;

import android.util.Log;
import java.util.regex.Pattern;

/**
 * On-Device Bank SMS Filter & Validator.
 *
 * Implements strict Google Play data-minimization and user privacy requirements:
 * 1. Accepts SMS only from bank short codes (3-6 digits, used in Canada and the US) or
 *    alphanumeric sender IDs (UK / EU banks, e.g. "Revolut", "BARCLAYS").
 * 2. Immediately drops and discards personal phone number SMS on-device.
 * 3. Enforces that the SMS text represents a genuine inbound credit/deposit.
 * 4. Discards non-financial, OTP, promotional, or debit SMS before any network call.
 */
public class BankSmsFilter {
    private static final String TAG = "BankSmsFilter";

    // Alphanumeric sender ID (max 11 chars per GSM), optionally carrier-prefixed ("VM-BARCLAYS")
    private static final Pattern INSTITUTIONAL_SENDER_PATTERN = Pattern.compile(
        "^(?:[A-Za-z]{2}-)?(?=[A-Za-z0-9 ._&-]*[A-Za-z])([A-Za-z0-9 ._&-]{2,11})$"
    );

    // Bank short codes (Canada / US)
    private static final Pattern SHORT_CODE_PATTERN = Pattern.compile("^[0-9]{3,6}$");

    // Full-length phone numbers (personal senders)
    private static final Pattern NUMERIC_PHONE_PATTERN = Pattern.compile(
        "^\\+?[0-9]{7,15}$"
    );

    public static class FilterDecision {
        public final boolean isAllowed;
        public final String reason;
        public final double amount;
        public final long amountMinor;
        public final String currency;
        public final String bankRef;

        public FilterDecision(boolean isAllowed, String reason, double amount, long amountMinor, String currency, String bankRef) {
            this.isAllowed = isAllowed;
            this.reason = reason;
            this.amount = amount;
            this.amountMinor = amountMinor;
            this.currency = currency;
            this.bankRef = bankRef;
        }

        public static FilterDecision reject(String reason) {
            return new FilterDecision(false, reason, 0.0, 0L, null, null);
        }

        public static FilterDecision accept(long amountMinor, String currency, String bankRef) {
            return new FilterDecision(true, "ACCEPTED_BANK_CREDIT_ALERT", amountMinor / 100.0, amountMinor, currency, bankRef);
        }
    }

    /**
     * Evaluates an incoming SMS on-device before any network dispatch.
     * @param sender Originating address / phone number
     * @param body Text message content
     * @return FilterDecision with acceptance status and parsed details
     */
    public static FilterDecision evaluate(String sender, String body) {
        if (sender == null || sender.trim().isEmpty()) {
            return FilterDecision.reject("EMPTY_SENDER");
        }
        if (body == null || body.trim().isEmpty()) {
            return FilterDecision.reject("EMPTY_BODY");
        }

        String cleanSender = sender.trim();
        String compactSender = cleanSender.replaceAll("[\\s()+.-]", "");

        // 1. Bank short codes are allowed; any other all-digit sender is a personal number
        boolean isShortCode = SHORT_CODE_PATTERN.matcher(compactSender).matches();
        if (!isShortCode && NUMERIC_PHONE_PATTERN.matcher(compactSender).matches()) {
            Log.d(TAG, "Dropped personal SMS from numeric sender");
            return FilterDecision.reject("PERSONAL_PHONE_NUMBER_REJECTED");
        }

        // 2. Validate institutional sender format
        if (!isShortCode && !INSTITUTIONAL_SENDER_PATTERN.matcher(cleanSender).matches()) {
            Log.d(TAG, "Dropped non-institutional sender");
            return FilterDecision.reject("NON_INSTITUTIONAL_SENDER");
        }

        // 3-4. Must report money arriving, with no debit phrase ahead of the credit
        if (!AlertParser.CREDIT_PATTERN.matcher(AlertParser.prepare(body)).find()) {
            return FilterDecision.reject("NO_CREDIT_KEYWORD");
        }
        if (!AlertParser.isIncomingCredit(body) && !body.toLowerCase().contains("reversed")) {
            return FilterDecision.reject("DEBIT_ALERT_REJECTED");
        }

        // 5. Extract monetary amount ($, CA$, US$, €, £, CAD, USD, EUR, GBP)
        AlertParser.Amount amount = AlertParser.extractAmount(body);
        if (amount == null) {
            return FilterDecision.reject("NO_AMOUNT_FOUND");
        }
        if (amount.minor <= 0) {
            return FilterDecision.reject("ZERO_AMOUNT");
        }

        // 6. Optional bank / network reference
        String bankRef = AlertParser.extractReference(body);

        Log.i(TAG, "Accepted banking alert: " + (amount.minor / 100.0) + " " + (amount.currency != null ? amount.currency : "") + (bankRef != null ? " ref present" : ""));
        return FilterDecision.accept(amount.minor, amount.currency, bankRef);
    }
}
