import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCloudflaredInvocation,
  safeEqual,
  toMinor,
  toDecimalString,
  formatMoney,
  encrypt,
  decrypt,
  generateHmac,
  verifyHmac,
  hashPassword,
  verifyPassword,
  isValidPayeeAddress,
  PaymentRail,
  RAIL_DEFINITIONS,
  isValidIban,
  validateReceivingAccountConfig,
  inferRailFromAddress,
  buildPaymentInstructions,
  buildEpcQrPayload,
  buildRailDeepLink,
  generatePaymentReference,
  extractPaymentReferences,
  canonicalizeAmountString,
  parseBankAlert,
  extractAlertAmount,
  currencyMatches,
  isTrustedAlertEmailSender,
  isLikelyBankSmsSender,
  normalizeMobile,
  isValidMobile,
  getBankingApps,
  findBankingAppByPackage,
  ALLOWED_NOTIFICATION_PACKAGES,
  isAllowedNotificationPackage,
  calculateObservationFingerprint,
  resolveDefaultBranding
} from '../index.js';

describe('@youpi/common Unit Tests', () => {
  describe('Money and Currency Utilities', () => {
    test('converts valid decimal amounts and numbers to integer minor units', () => {
      assert.equal(toMinor('200.00'), 20000n);
      assert.equal(toMinor('200'), 20000n);
      assert.equal(toMinor(200), 20000n);
      assert.equal(toMinor('0.50'), 50n);
      assert.equal(toMinor('0.05'), 5n);
      assert.equal(toMinor('199.99'), 19999n);
    });

    test('rejects negative, zero, and malformed currency inputs', () => {
      assert.throws(() => toMinor('0.00'), /greater than 0/);
      assert.throws(() => toMinor('-50.00'), /Invalid amount format/);
      assert.throws(() => toMinor('12.345'), /Invalid amount format/);
      assert.throws(() => toMinor('abc'), /Invalid amount format/);
      assert.throws(() => toMinor(NaN), /Invalid monetary amount/);
    });

    test('formats minor units as decimal strings and currency-marked amounts', () => {
      assert.equal(toDecimalString(20000n), '200.00');
      assert.equal(toDecimalString(5n), '0.05');
      assert.equal(formatMoney(20000n, 'CAD'), 'CA$200.00');
      assert.equal(formatMoney(1999n, 'USD'), 'US$19.99');
      assert.equal(formatMoney(1250n, 'EUR'), '€12.50');
      assert.equal(formatMoney(500n, 'GBP'), '£5.00');
    });

    test('canonicalizes North American and European amount formats', () => {
      assert.equal(canonicalizeAmountString('1,234.56'), '1234.56');
      assert.equal(canonicalizeAmountString('1.234,56'), '1234.56');
      assert.equal(canonicalizeAmountString('12,50'), '12.50');
      assert.equal(canonicalizeAmountString("1'000.00"), '1000.00');
      assert.equal(canonicalizeAmountString('abc'), null);
    });
  });

  describe('Cryptographic Helpers', () => {
    const testMasterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    test('encrypts and decrypts with AES-256-GCM successfully', () => {
      const original = 'super-secret-oauth-token-12345';
      const encrypted = encrypt(original, testMasterKey);
      assert.notEqual(encrypted, original);
      assert.equal(encrypted.split(':').length, 3);

      const decrypted = decrypt(encrypted, testMasterKey);
      assert.equal(decrypted, original);
    });

    test('fails decryption if ciphertext or auth tag is tampered', () => {
      const encrypted = encrypt('sensitive data', testMasterKey);
      const parts = encrypted.split(':');
      const tampered = `${parts[0]}:${parts[1]}:${parts[2]}ab`;
      assert.throws(() => decrypt(tampered, testMasterKey));
    });

    test('generates and verifies HMAC-SHA256 signatures with timing safety', () => {
      const secret = 'merchant_webhook_secret_xyz';
      const payload = JSON.stringify({ event: 'SUCCESS', paymentId: 'p123' });
      const signature = generateHmac(payload, secret);

      assert.equal(verifyHmac(payload, secret, signature), true);
      assert.equal(verifyHmac(payload, 'wrong_secret', signature), false);
      assert.equal(verifyHmac('altered payload', secret, signature), false);
    });

    test('hashes and verifies passwords securely', () => {
      const pass = 'CorrectHorseBatteryStaple!42';
      const hash = hashPassword(pass);
      assert.ok(hash.startsWith('100000:'));

      assert.equal(verifyPassword(pass, hash), true);
      assert.equal(verifyPassword('WrongPassword', hash), false);
    });
  });

  describe('Payment Rails', () => {
    test('validates receiving addresses per rail', () => {
      assert.equal(isValidPayeeAddress('payments@shop.ca', 'INTERAC'), true);
      assert.equal(isValidPayeeAddress('+1 416 555 0123', 'INTERAC'), true);
      assert.equal(isValidPayeeAddress('not-an-address', 'INTERAC'), false);
      assert.equal(isValidPayeeAddress('pay@shop.com', 'ZELLE'), true);
      assert.equal(isValidPayeeAddress('DE89 3704 0044 0532 0130 00', 'SEPA'), true);
      assert.equal(isValidPayeeAddress('DE89 3704 0044 0532 0130 01', 'SEPA'), false);
      assert.equal(isValidPayeeAddress('12345678', 'FASTER_PAYMENTS'), true);
      assert.equal(isValidPayeeAddress('$shop', 'CASHAPP'), true);
      assert.equal(isValidPayeeAddress('@shop-ny', 'VENMO'), true);
      assert.equal(isValidPayeeAddress('shopny', 'PAYPAL_ME'), true);
      assert.equal(isValidIban('GB82WEST12345698765432'), true);
    });

    test('infers rails from address formats and validates full account configs', () => {
      assert.equal(inferRailFromAddress('DE89370400440532013000'), 'SEPA');
      assert.equal(inferRailFromAddress('$shop'), 'CASHAPP');
      assert.equal(inferRailFromAddress('pay@shop.com', 'ZELLE'), 'ZELLE');
      const ok = validateReceivingAccountConfig({ rail: 'FASTER_PAYMENTS', payeeAddress: '12345678', railDetails: { sortCode: '04-00-04' } });
      assert.equal(ok.ok, true);
      assert.equal(ok.value.currency, 'GBP');
      assert.equal(ok.value.railDetails.sortCode, '040004');
      const bad = validateReceivingAccountConfig({ rail: 'INTERAC', currency: 'USD', payeeAddress: 'pay@shop.ca' });
      assert.equal(bad.ok, false);
      assert.match(bad.errors.join(' '), /does not settle in USD/);
    });

    test('builds EPC069-12 SEPA QR payloads', () => {
      const payload = buildEpcQrPayload({ iban: 'DE89 3704 0044 0532 0130 00', name: 'Cafe Berlin', amountMinor: 1999n, remittance: 'YP7K3Q9M', bic: 'COBADEFFXXX' });
      assert.equal(payload, 'BCD\n002\n1\nSCT\nCOBADEFFXXX\nCafe Berlin\nDE89370400440532013000\nEUR19.99\n\n\nYP7K3Q9M');
      assert.throws(() => buildEpcQrPayload({ iban: 'DE00', name: 'x' }), /Invalid IBAN/);
    });

    test('builds deep links for link-based rails', () => {
      assert.equal(buildRailDeepLink({ rail: 'CASHAPP', payeeAddress: 'shop', amountMinor: 1250n }), 'https://cash.app/%24shop/12.50');
      assert.equal(buildRailDeepLink({ rail: 'VENMO', payeeAddress: '@shop-ny', amountMinor: 500n, reference: 'YPABCDEF' }), 'https://venmo.com/shop-ny?txn=pay&amount=5.00&note=YPABCDEF');
      assert.equal(buildRailDeepLink({ rail: 'PAYPAL_ME', payeeAddress: 'shopny', amountMinor: 500n, currency: 'EUR' }), 'https://paypal.me/shopny/5.00EUR');
      assert.equal(buildRailDeepLink({ rail: 'INTERAC', payeeAddress: 'a@b.ca', amountMinor: 1n }), null);
    });

    test('builds buyer instructions with server-side amount and payment reference', () => {
      const interac = buildPaymentInstructions({ rail: 'INTERAC', payeeAddress: 'Pay@Shop.ca', payeeName: 'Maple Shop', amountMinor: 2500n, reference: 'YP7K3Q9M' });
      assert.equal(interac.payeeAddress, 'pay@shop.ca');
      assert.equal(interac.displayAmount, 'CA$25.00');
      assert.equal(interac.qrPayload, null);
      assert.ok(interac.steps.some(step => step.includes('YP7K3Q9M') && step.includes('Message')));
      const sepa = buildPaymentInstructions({ rail: 'SEPA', payeeAddress: 'DE89370400440532013000', payeeName: 'Cafe', amountMinor: 999n, reference: 'YP7K3Q9M' });
      assert.equal(sepa.qrKind, 'EPC');
      assert.ok(sepa.qrPayload.includes('EUR9.99'));
      assert.throws(() => buildPaymentInstructions({ rail: 'ZELLE', payeeAddress: 'nope', payeeName: 'x', amountMinor: 1n }), /Invalid/);
    });

    test('generates hand-typeable payment references and finds them in text', () => {
      const ref = generatePaymentReference();
      assert.match(ref, /^YP[2-9A-HJKMNP-Z]{6}$/);
      assert.deepEqual(extractPaymentReferences(`Message: ${ref.toLowerCase()} thanks`), [ref]);
      assert.deepEqual(extractPaymentReferences('no code here'), []);
    });

    test('every rail declares at least one currency', () => {
      for (const rail of Object.values(PaymentRail)) {
        assert.ok(RAIL_DEFINITIONS[rail].currencies.length >= 1, rail);
      }
    });

    test('validates the banking-app notification allowlist', () => {
      assert.ok(Array.isArray(ALLOWED_NOTIFICATION_PACKAGES));
      assert.ok(ALLOWED_NOTIFICATION_PACKAGES.length >= 30);
      assert.equal(isAllowedNotificationPackage('com.rbc.mobile.android'), true);
      assert.equal(isAllowedNotificationPackage('com.chase.sig.android'), true);
      assert.equal(isAllowedNotificationPackage('com.revolut.revolut'), true);
      assert.equal(isAllowedNotificationPackage('com.google.android.apps.messaging'), true);
      assert.equal(isAllowedNotificationPackage('com.example.fakebank'), false);
      assert.equal(isAllowedNotificationPackage(''), false);
      assert.equal(findBankingAppByPackage('com.td')?.name, 'TD Canada');
      assert.ok(getBankingApps('CA').every(app => app.region === 'CA' || app.region === 'GLOBAL'));
    });
  });

  describe('Bank alert parsing', () => {
    test('parses Interac, Zelle, SEPA and UK credit alerts', () => {
      const interac = parseBankAlert('JOHN DOE sent you $25.00 (CAD) and the money has been automatically deposited. Message: YP7K3Q9M Reference Number: C1AbCdEfGhIj');
      assert.equal(interac.amountMinor, 2500n);
      assert.equal(interac.currency, 'CAD');
      assert.equal(interac.bankReferenceNumber, 'C1AbCdEfGhIj');
      assert.deepEqual(interac.paymentReferences, ['YP7K3Q9M']);
      assert.equal(interac.senderHandle, 'JOHN DOE');

      const zelle = parseBankAlert('You received $40.00 from Mike Jones with Zelle. Confirmation: ab12cd34ef. Available balance $3,210.55');
      assert.equal(zelle.amountMinor, 4000n);
      assert.equal(zelle.bankReferenceNumber, 'ab12cd34ef');

      const sepa = parseBankAlert('Zahlungseingang: 1.234,56 EUR von Max Mustermann, Verwendungszweck YP7K3Q9M. Kontostand 5.000,00 EUR');
      assert.equal(sepa.amountMinor, 123456n);
      assert.equal(sepa.currency, 'EUR');

      const uk = parseBankAlert('Monzo: You received £5.00 from Sam Patel. Reference: YPABCDEF');
      assert.equal(uk.currency, 'GBP');
      assert.equal(uk.amountMinor, 500n);
    });

    test('rejects outgoing transfers and ignores balances', () => {
      assert.equal(parseBankAlert('You sent $20.00 to John Doe. It was deposited.'), null);
      assert.equal(extractAlertAmount('Your balance is $4,000.00. $250.00 credited').amountMinor, 25000n);
      assert.equal(extractAlertAmount('Vous avez reçu 50,00 $ le 2025-01-01').amountMinor, 5000n);
      assert.equal(extractAlertAmount('You received $-50.00 by Interac e-Transfer'), null);
      assert.equal(extractAlertAmount('Credit -$50.00 posted'), null);
      assert.equal(extractAlertAmount('received -50.00 EUR'), null);
    });

    test('matches alert currencies against session currencies', () => {
      assert.equal(currencyMatches('$', 'CAD'), true);
      assert.equal(currencyMatches('$', 'USD'), true);
      assert.equal(currencyMatches('$', 'EUR'), false);
      assert.equal(currencyMatches('EUR', 'EUR'), true);
      assert.equal(currencyMatches('USD', 'CAD'), false);
    });

    test('recognises trusted alert senders', () => {
      assert.equal(isTrustedAlertEmailSender('Interac <notify@payments.interac.ca>'), true);
      assert.equal(isTrustedAlertEmailSender('onlinebanking@ealerts.bankofamerica.com'), true);
      assert.equal(isTrustedAlertEmailSender('attacker@gmail.com'), false);
      assert.equal(isLikelyBankSmsSender('72000'), true);
      assert.equal(isLikelyBankSmsSender('Revolut'), true);
      assert.equal(isLikelyBankSmsSender('+14165550123'), false);
    });

    test('bounds regex work on hostile input', () => {
      const started = Date.now();
      parseBankAlert('received ' + '1'.repeat(8000));
      parseBankAlert('credited ' + ' '.repeat(8000) + '$');
      parseBankAlert('1,'.repeat(4000));
      assert.ok(Date.now() - started < 500);
    });
  });

  describe('Phone numbers', () => {
    test('normalizes to E.164 and validates international numbers', () => {
      assert.equal(normalizeMobile('(416) 555-0123'), '+14165550123');
      assert.equal(normalizeMobile('+44 20 7946 0958'), '+442079460958');
      assert.equal(isValidMobile('416-555-0123'), true);
      assert.equal(isValidMobile('+44 20 7946 0958'), true);
      assert.equal(isValidMobile('123'), false);
      assert.equal(isValidMobile('+1 016 555 0123'), false);
    });
  });

  describe('Observation Fingerprinting', () => {
    test('generates consistent fingerprints with bank reference numbers', () => {
      const fp1 = calculateObservationFingerprint({
        receivingAccountId: 'acc_1',
        amountMinor: 20000n,
        bankReferenceNumber: 'Ref: 12345678',
        observedAt: new Date('2026-09-08T10:00:00Z')
      });

      const fp2 = calculateObservationFingerprint({
        receivingAccountId: 'acc_1',
        amountMinor: 20000n,
        bankReferenceNumber: 'Ref: 12345678',
        observedAt: new Date('2026-09-08T10:02:00Z')
      });

      assert.equal(fp1, fp2);
    });

    test('generates cluster fingerprints within same 60-second window when no reference', () => {
      const fp1 = calculateObservationFingerprint({
        receivingAccountId: 'acc_1',
        amountMinor: 20000n,
        observedAt: new Date('2026-09-08T10:00:10Z')
      });

      const fp2 = calculateObservationFingerprint({
        receivingAccountId: 'acc_1',
        amountMinor: 20000n,
        observedAt: new Date('2026-09-08T10:00:45Z')
      });

      assert.equal(fp1, fp2);

      const fpDiffTime = calculateObservationFingerprint({
        receivingAccountId: 'acc_1',
        amountMinor: 20000n,
        observedAt: new Date('2026-09-08T10:05:00Z')
      });

      assert.notEqual(fp1, fpDiffTime);
    });
  });
});

describe('buildCloudflaredInvocation', () => {
  const token = 'eyJhIjoiMDEyMzQ1Njc4OSIsInQiOiJhYmNkZWYifQ==';

  test('extracts the token from pasted cloudflared commands and never returns the pasted text', () => {
    for (const cmd of [
      `cloudflared.exe service install ${token}`,
      `cloudflared tunnel run --token ${token}`,
      token
    ]) {
      const inv = buildCloudflaredInvocation(cmd);
      assert.equal(inv.file, 'cloudflared');
      assert.deepEqual(inv.args, ['tunnel', '--no-autoupdate', 'run', '--token', token]);
      assert.ok(!inv.redacted.includes(token));
    }
  });

  test('rejects commands without a token, including shell payloads', () => {
    assert.throws(() => buildCloudflaredInvocation(''), /empty/);
    assert.throws(() => buildCloudflaredInvocation('calc.exe & whoami'), /No valid Cloudflare tunnel token/);
    assert.throws(() => buildCloudflaredInvocation('curl http://x | sh'), /No valid Cloudflare tunnel token/);
  });
});

describe('safeEqual', () => {
  test('compares strings in constant time and rejects non-strings', () => {
    assert.equal(safeEqual('abc', 'abc'), true);
    assert.equal(safeEqual('abc', 'abd'), false);
    assert.equal(safeEqual('abc', 'abcd'), false);
    assert.equal(safeEqual(undefined, 'abc'), false);
  });
});

describe('resolveDefaultBranding', () => {
  const origEnv = { ...process.env };

  test('resolves default platform branding when env is unset', () => {
    delete process.env.DEFAULT_APP_NAME;
    delete process.env.DEFAULT_PRIMARY_COLOR;
    delete process.env.DEFAULT_SUPPORT_EMAIL;
    delete process.env.DEFAULT_SUPPORT_PHONE;
    delete process.env.DEFAULT_LOGO_URL;
    delete process.env.DEFAULT_TRUST_BADGE_TEXT;
    delete process.env.DEFAULT_FOOTER_GUARANTEE;

    const b = resolveDefaultBranding();
    assert.equal(b.appName, 'YOUPI PG');
    assert.equal(b.primaryColor, '#2563eb');
    assert.equal(b.supportEmail, 'support@youpi.local');
    assert.equal(b.supportPhone, '9876543210');
    assert.equal(b.logoUrl, null);
    assert.equal(b.trustBadgeText, 'YOUPI PG Verified Business');
    assert.equal(b.footerGuarantee, '100% Payment Protection by YOUPI PG');
  });

  test('honors environment variable overrides', () => {
    process.env.DEFAULT_APP_NAME = 'ApexPay';
    process.env.DEFAULT_PRIMARY_COLOR = '#10b981';
    process.env.DEFAULT_SUPPORT_EMAIL = 'help@apexpay.com';
    process.env.DEFAULT_SUPPORT_PHONE = '9999888877';
    process.env.DEFAULT_LOGO_URL = 'https://apexpay.com/logo.png';
    process.env.DEFAULT_TRUST_BADGE_TEXT = 'Apex Certified';
    process.env.DEFAULT_FOOTER_GUARANTEE = 'Protected by ApexPay';

    const b = resolveDefaultBranding();
    assert.equal(b.appName, 'ApexPay');
    assert.equal(b.primaryColor, '#10b981');
    assert.equal(b.supportEmail, 'help@apexpay.com');
    assert.equal(b.supportPhone, '9999888877');
    assert.equal(b.logoUrl, 'https://apexpay.com/logo.png');
    assert.equal(b.trustBadgeText, 'Apex Certified');
    assert.equal(b.footerGuarantee, 'Protected by ApexPay');

    // Restore environment
    process.env = { ...origEnv };
  });

  test('gives explicit caller overrides highest priority over env', () => {
    process.env.DEFAULT_APP_NAME = 'ApexPay';

    const b = resolveDefaultBranding({ appName: 'MerchantBrand' });
    assert.equal(b.appName, 'MerchantBrand');
    assert.equal(b.trustBadgeText, 'MerchantBrand Verified Business');
    assert.equal(b.footerGuarantee, '100% Payment Protection by MerchantBrand');

    // Restore environment
    process.env = { ...origEnv };
  });
});

describe('placeholder secrets', async () => {
  const { isPlaceholderSecret, resolveSecret } = await import('../secrets.js');
  test('known example values are rejected and replaced by a generated secret', () => {
    assert.equal(isPlaceholderSecret('android_pairing_enrollment_secret_key_32_chars'), true);
    assert.equal(isPlaceholderSecret('your-google-client-secret'), true);
    assert.equal(isPlaceholderSecret('changeme'), true);
    assert.equal(isPlaceholderSecret('9f1c2e0d8b7a6f5e4d3c2b1a0f9e8d7c'), false);
    const prev = process.env.YOUPI_TEST_PLACEHOLDER_SECRET;
    process.env.YOUPI_TEST_PLACEHOLDER_SECRET = 'android_pairing_enrollment_secret_key_32_chars';
    try {
      const v = resolveSecret('youpi_test_placeholder_secret', 'YOUPI_TEST_PLACEHOLDER_SECRET');
      assert.notEqual(v, 'android_pairing_enrollment_secret_key_32_chars');
      assert.match(v, /^[0-9a-f]{64}$/);
    } finally {
      if (prev === undefined) delete process.env.YOUPI_TEST_PLACEHOLDER_SECRET; else process.env.YOUPI_TEST_PLACEHOLDER_SECRET = prev;
    }
  });
});
