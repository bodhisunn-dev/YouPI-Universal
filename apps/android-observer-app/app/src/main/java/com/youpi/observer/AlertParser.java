package com.youpi.observer;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * On-device parser for incoming-credit alerts from banks and payment apps in Canada
 * (Interac e-Transfer), the US (Zelle, Cash App, Venmo), the UK (Faster Payments) and the
 * euro area (SEPA). Mirrors packages/common/src/bank-alerts.js on the server; the server
 * re-parses and verifies everything, so this only decides what is worth sending.
 */
public final class AlertParser {
    private AlertParser() {}

    /** Bounded input keeps every regex below linear-time on hostile notifications. */
    static final int MAX_SCAN_CHARS = 4096;

    static final Pattern CREDIT_PATTERN = Pattern.compile(
        "\\b(?:credited|received|deposited|deposit of|money in|incoming (?:payment|transfer)|sent you|paid you|"
            + "you(?:'ve| have)? got money|auto-?deposit(?:ed)?|payment received|transfer received|"
            + "added to your (?:account|balance|wallet)|re[çc]u|vous a envoy[ée]|a [ée]t[ée] d[ée]pos[ée]|cr[ée]dit[ée]|"
            + "gutschrift|gutgeschrieben|eingegangen|zahlungseingang|erhalten|ontvangen|bijgeschreven|"
            + "recibido|abono|accredito|accreditato|ricevuto)",
        Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );

    static final Pattern DEBIT_PATTERN = Pattern.compile(
        "\\b(?:debited|withdrawn|withdrawal|deducted|spent|purchase|you sent|you have sent|you've sent|you paid|"
            + "payment sent|transfer sent|card transaction|direct debit|d[ée]bit[ée]|retrait|pr[ée]l[èe]vement|"
            + "vous avez envoy[ée]|abgebucht|lastschrift|belastet|afgeschreven|addebito)",
        Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );

    private static final String CUR = "(CA\\$|C\\$|US\\$|USD|CAD|EUR|GBP|CHF|\\$|€|£)";
    private static final String NUM = "((?:\\d{1,3}(?:[,.' ]\\d{3})+|\\d{1,12})(?:[.,]\\d{1,2})?)(?!\\d)";

    static final Pattern BALANCE_PATTERN = Pattern.compile(
        "\\b(?:avail(?:able)?\\s|avl\\s|current\\s|new\\s|account\\s)?(?:bal(?:ance)?|solde|kontostand|saldo)\\b[^\\d$€£]{0,20}"
            + "(?:" + CUR + "\\s?)?(?:\\d{1,3}(?:[,.' ]\\d{3})+|\\d{1,12})(?:[.,]\\d{1,2})?",
        Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );
    static final Pattern PREFIX_PATTERN = Pattern.compile(CUR + "\\s?" + NUM, Pattern.CASE_INSENSITIVE);
    static final Pattern SUFFIX_PATTERN = Pattern.compile("(?:^|[^\\w.,])" + NUM + "\\s?" + CUR, Pattern.CASE_INSENSITIVE);

    static final Pattern REFERENCE_PATTERN = Pattern.compile(
        "\\b(?:reference|ref|confirmation|transaction|txn|trans|end-to-end|trace|r[ée]f[ée]rence|referenz)"
            + "\\s*(?:number|no\\.?|num|#|id|code)?\\s*[:#=.-]?\\s*([A-Za-z0-9][A-Za-z0-9_-]{5,34})",
        Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );

    static final Pattern EMAIL_PATTERN = Pattern.compile("([a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,253}\\.[a-zA-Z]{2,24})");

    public static final class Amount {
        public final long minor;
        public final String currency; // ISO code, "$" when ambiguous, or null

        Amount(long minor, String currency) {
            this.minor = minor;
            this.currency = currency;
        }
    }

    static String prepare(String text) {
        if (text == null) return "";
        String t = text.length() > MAX_SCAN_CHARS ? text.substring(0, MAX_SCAN_CHARS) : text;
        return t.replaceAll("[\\s\\u00a0\\u202f]+", " ").trim();
    }

    /** True when the text reports money arriving and no debit phrase comes first. */
    public static boolean isIncomingCredit(String text) {
        String t = prepare(text);
        Matcher credit = CREDIT_PATTERN.matcher(t);
        if (!credit.find()) return false;
        Matcher debit = DEBIT_PATTERN.matcher(t);
        return !debit.find() || credit.start() < debit.start();
    }

    static String currencyFromToken(String token) {
        if (token == null) return null;
        String t = token.trim().toUpperCase(Locale.ROOT);
        switch (t) {
            case "CA$": case "C$": case "CAD": return "CAD";
            case "US$": case "USD": return "USD";
            case "€": case "EUR": return "EUR";
            case "£": case "GBP": return "GBP";
            case "CHF": return "CHF";
            case "$": return "$";
            default: return null;
        }
    }

    /** "1,234.56" / "1.234,56" / "12,50" -> minor units, or -1 when unreadable. */
    static long toMinor(String raw) {
        String s = raw.replaceAll("[\\s']", "");
        int lastComma = s.lastIndexOf(',');
        int lastDot = s.lastIndexOf('.');
        int sep = Math.max(lastComma, lastDot);
        String whole;
        String frac = "";
        if (sep >= 0 && s.length() - sep - 1 <= 2) {
            whole = s.substring(0, sep).replaceAll("[.,]", "");
            frac = s.substring(sep + 1);
        } else {
            whole = s.replaceAll("[.,]", "");
        }
        if (whole.isEmpty() || !whole.matches("\\d{1,12}") || !frac.matches("\\d{0,2}")) return -1;
        while (frac.length() < 2) frac = frac + "0";
        return Long.parseLong(whole) * 100L + Long.parseLong(frac);
    }

    /** True when the number at index is written as negative ("-50.00", "$-50", "(50.00)"). */
    static boolean isNegatedAt(String text, int index) {
        String before = text.substring(Math.max(0, index - 6), index)
            .replaceAll("(?i)(CA|US|C)?\\$|€|£|\\b(CAD|USD|EUR|GBP)\\b|\\s", "");
        return before.endsWith("-") || before.endsWith("−") || before.endsWith("(");
    }

    /** Extracts the credited amount, ignoring balances. Earliest prefix/suffix match wins. Negative amounts return null. */
    public static Amount extractAmount(String text) {
        String t = BALANCE_PATTERN.matcher(prepare(text)).replaceAll(" ");
        Matcher p = PREFIX_PATTERN.matcher(t);
        Matcher s = SUFFIX_PATTERN.matcher(t);
        boolean hasP = p.find();
        boolean hasS = s.find();
        if (hasP && (!hasS || p.start(2) <= s.start(1))) {
            if (isNegatedAt(t, p.start(2))) return null;
            long minor = toMinor(p.group(2));
            if (minor > 0) return new Amount(minor, currencyFromToken(p.group(1)));
        }
        if (hasS) {
            if (isNegatedAt(t, s.start(1))) return null;
            long minor = toMinor(s.group(1));
            if (minor > 0) return new Amount(minor, currencyFromToken(s.group(2)));
        }
        return null;
    }

    /** Interac reference number, Zelle confirmation, SEPA transaction ID, UK reference. */
    public static String extractReference(String text) {
        Matcher m = REFERENCE_PATTERN.matcher(prepare(text));
        while (m.find()) {
            String candidate = m.group(1);
            if (candidate.matches(".*\\d.*") || candidate.length() >= 8) return candidate;
        }
        return null;
    }

    public static String extractEmail(String text) {
        Matcher m = EMAIL_PATTERN.matcher(prepare(text));
        return m.find() ? m.group(1).toLowerCase(Locale.ROOT) : null;
    }
}
