package com.youpi.observer;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

public class PaymentNotificationListenerService extends NotificationListenerService {
    private static final String TAG = "YoupiNotifListener";
    private ApiClient apiClient;

    // Generated from packages/common/src/banking-apps.js - Single Source of Truth
    private static final Set<String> ALLOWED_BANKING_PACKAGES = new HashSet<>(Arrays.asList(
        "ca.bnc.android",
        "ca.koho",
        "ca.tangerine.clients.banking.app",
        "co.uk.getmondo",
        "com.abnamro.nl.mobile.payments",
        "com.ally.mobilebanking",
        "com.barclays.android.barclaysmobilebanking",
        "com.bmo.mobile",
        "com.bunq.android",
        "com.chase.sig.android",
        "com.cibc.android.mobi",
        "com.citi.citimobile",
        "com.db.pwcc.dbmobile",
        "com.desjardins.mobile",
        "com.google.android.apps.messaging",
        "com.grppl.android.shell.cmblloydstsb73",
        "com.infonow.bofa",
        "com.ing.mobile",
        "com.konylabs.capitalone",
        "com.onedebit.chime",
        "com.paypal.android.p2pmobile",
        "com.pnc.ecommerce.mobile",
        "com.rbc.mobile.android",
        "com.rbs.mobile.android.natwest",
        "com.revolut.revolut",
        "com.samsung.android.messaging",
        "com.scotiabank.banking",
        "com.squareup.cash",
        "com.starfinanz.smob.android.sfinanzstatus",
        "com.starlingbank.android",
        "com.td",
        "com.transferwise.android",
        "com.usbank.mobilebanking",
        "com.venmo",
        "com.wf.wellsfargomobile",
        "com.zellepay.zelle",
        "de.commerzbanking.mobil",
        "de.ing_diba.kontostand",
        "de.number26.android",
        "net.bnpparibas.mescomptes",
        "nl.rabomobiel",
        "uk.co.hsbc.hsbcukmobilebanking"
    ));

    @Override
    public void onCreate() {
        super.onCreate();
        apiClient = new ApiClient(this);
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null || !apiClient.isPaired()) return;

        // Security Invariant (Issue #24): Strictly discard notifications originating from unverified apps
        final String pkgName = sbn.getPackageName();
        // The allowlist is stored lower-case; Android package names are compared case-insensitively.
        if (pkgName == null || !ALLOWED_BANKING_PACKAGES.contains(pkgName.toLowerCase(java.util.Locale.ROOT))) {
            return;
        }

        Notification notif = sbn.getNotification();
        if (notif == null) return;

        Bundle extras = notif.extras;
        if (extras == null) return;

        CharSequence titleCs = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_TEXT);
        CharSequence bigTextCs = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);

        String title = titleCs != null ? titleCs.toString() : "";
        String text = textCs != null ? textCs.toString() : "";
        if (bigTextCs != null && bigTextCs.length() > text.length()) {
            text = bigTextCs.toString();
        }

        String full = title + " " + text;
        // Only notifications reporting money arriving (received / deposited / sent you / reçu / ...)
        if (!AlertParser.isIncomingCredit(full)) {
            return;
        }

        AlertParser.Amount parsed = AlertParser.extractAmount(full);
        if (parsed == null || parsed.minor <= 0) return;

        final long amountMinor = parsed.minor;
        final double finalAmount = parsed.minor / 100.0;
        final String finalBankRef = AlertParser.extractReference(full);
        final String finalVpa = AlertParser.extractEmail(full);
        final String finalTitle = title;
        final String finalTex = text;
        final String finalPkg = pkgName;

        Log.i(TAG, "Captured incoming-credit notification: " + finalAmount + " " + (parsed.currency != null ? parsed.currency : "") + " from pkg: " + pkgName);

        new Thread(new Runnable() {
            @Override
            public void run() {
                apiClient.sendObservation(amountMinor, finalAmount, finalBankRef, finalVpa, finalTitle, finalTex, finalPkg);
            }
        }).start();
    }
}
