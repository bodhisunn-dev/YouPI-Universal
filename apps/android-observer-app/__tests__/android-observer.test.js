import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '@youpi/db';
import { startServer as startPaymentApi } from '../../../apps/payment-api/src/index.js';
import { AndroidObserverDriver } from '../driver.js';
import { PaymentStatus, resolveSecret } from '@youpi/common';

describe('Android Payment Observer Integration Tests', () => {
  let apiInstance;
  let driver;
  let testDb;

  before(async () => {
    testDb = new Database({ inMemory: true });
    apiInstance = await startPaymentApi(6217, testDb);
    driver = new AndroidObserverDriver({
      apiBaseUrl: `http://localhost:${apiInstance.port}`,
      deviceName: 'Pixel 8 Pro Tester',
      deviceModel: 'Pixel 8 Pro'
    });
  });

  after(async () => {
    driver.stopHeartbeat();
    await apiInstance.close();
    testDb.close();
  });

  async function ensurePaired() {
    if (!driver.deviceId || !driver.signingKey) {
      const enrollmentSecret = resolveSecret('android_enrollment_secret', 'ANDROID_ENROLLMENT_SECRET');
      await driver.pair(enrollmentSecret);
    }
  }

  function resetReceivingSlot(receivingAccountId = '00000000-0000-0000-0000-000000000002') {
    testDb.execute(
      "UPDATE payment_sessions SET status = 'EXPIRED' WHERE receiving_account_id = ? AND status IN ('ACTIVE', 'PROCESSING')",
      [receivingAccountId]
    );
    testDb.execute(
      'UPDATE payment_receiving_accounts SET is_slot_busy = 0, current_active_session_id = NULL WHERE id = ?',
      [receivingAccountId]
    );
  }

  test('rejects pairing with invalid enrollment token', async () => {
    await assert.rejects(
      () => driver.pair('invalid_token_123'),
      /Device pairing failed/
    );
  });

  test('successfully pairs Android device with valid enrollment token', async () => {
    const enrollmentSecret = resolveSecret('android_enrollment_secret', 'ANDROID_ENROLLMENT_SECRET');
    const pairResult = await driver.pair(enrollmentSecret);

    assert.ok(pairResult.paired);
    assert.ok(pairResult.deviceId);
    assert.ok(pairResult.signingKey);

    assert.equal(driver.deviceId, pairResult.deviceId);
    assert.equal(driver.signingKey, pairResult.signingKey);
  });

  test('sends heartbeat acknowledging liveness', async () => {
    await ensurePaired();
    const hbResult = await driver.sendHeartbeat();
    assert.equal(hbResult.status, 'HEARTBEAT_ACK');
    assert.ok(hbResult.timestamp);
  });

  test('rejects observation with expired/drifted timestamp (Replay Protection)', async () => {
    await ensurePaired();
    // Timestamp 2 minutes in the past (> 60s drift)
    const oldTimestamp = Date.now() - 120000;
    const res = await driver.submitObservation({
      amount: '200.00',
      timestampOverride: oldTimestamp
    });

    assert.equal(res.status, 401);
    assert.ok(res.body.error.includes('validity window'));
  });

  test('submits valid HMAC-signed observation and confirms payment in Payment API', async () => {
    await ensurePaired();
    resetReceivingSlot();
    // 1. Create and activate a payment session for $350
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      orderId: 'ANDR-ORD-350',
      amountMinor: 35000n
    });

    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, '00000000-0000-0000-0000-000000000002');
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    // 2. Android observer submits observation for $350
    const res = await driver.submitObservation({
      amount: '350.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      txnRef: 'bank reference-ANDR-9876',
      senderHandle: 'customer@example.com',
      notificationText: 'Payment of $350 received from customer@example.com on Interac'
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, true);
    assert.equal(res.body.attribution.attributed, true);
    assert.equal(res.body.attribution.paymentSessionId, session.id);
    assert.equal(res.body.attribution.outcomeStatus, PaymentStatus.OBSERVED_SUCCESS);

    // 3. Verify session in DB updated to SUCCESS
    const updated = apiInstance.app.context.sessionRepo.findById(session.id);
    assert.equal(updated.status, PaymentStatus.OBSERVED_SUCCESS);
  });

  test('Issue #61: rejects notification observation when rawNotification has missing or empty package', async () => {
    await ensurePaired();
    const resWithoutPkg = await driver.submitObservation({
      amount: '100.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      txnRef: 'bank reference-MISSING-PKG',
      notificationText: 'Payment of $100 received from user@bank.example by Interac e-Transfer',
      package: ''
    });

    assert.equal(resWithoutPkg.status, 400);
    assert.match(resWithoutPkg.body.error, /must specify a valid package name/);
  });

  test('Issue #61: rejects notification observation from untrusted/unallowed package name', async () => {
    await ensurePaired();
    const resUntrusted = await driver.submitObservation({
      amount: '100.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      txnRef: 'bank reference-UNTRUSTED-PKG',
      notificationText: 'Payment of $100 received from fake@bank.example on FakeApp',
      package: 'com.attacker.fake.banking'
    });

    assert.equal(resUntrusted.status, 400);
    assert.match(resUntrusted.body.error, /Untrusted Android notification package/);
  });

  test('submits observation with clientMessageId and returns it in response', async () => {
    await ensurePaired();
    resetReceivingSlot();
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      orderId: 'ANDR-CLIENT-MSG-1',
      amountMinor: 15000n
    });
    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, '00000000-0000-0000-0000-000000000002');
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    const clientMsgId = 'msg-uuid-999-client';
    const res = await driver.submitObservation({
      amount: '150.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      txnRef: 'bank reference-MSG-112233',
      clientMessageId: clientMsgId,
      notificationText: 'Payment of $150 received via Interac e-Transfer'
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, true);
    assert.equal(res.body.clientMessageId, clientMsgId);
  });

  test('submits raw bank SMS with clientMessageId and processes through pipeline', async () => {
    await ensurePaired();
    resetReceivingSlot();
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      orderId: 'ANDR-CLIENT-SMS-1',
      amountMinor: 50000n
    });
    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, '00000000-0000-0000-0000-000000000002');
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    const clientMsgId = 'sms-uuid-777-client';
    const res = await driver.submitSms({
      sender: 'RBC-ALERT',
      body: 'Dear Customer, CAD 500.00 credited to your A/C ending 4321 via Ref: 999888777666 on 20-OCT-26.',
      clientMessageId: clientMsgId
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, true);
    assert.equal(res.body.clientMessageId, clientMsgId);

    // Also verify clientMessageId is echoed on rejected/unresolved poller responses (400)
    const rejectedMsgId = 'sms-uuid-400-rejected';
    const rejectedRes = await driver.submitObservation({
      amount: '999.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      txnRef: 'bank reference-NO-ACTIVE-999',
      clientMessageId: rejectedMsgId,
      notificationText: 'Payment of $999 received via Interac e-Transfer'
    });
    assert.equal(rejectedRes.status, 400);
    assert.equal(rejectedRes.body.accepted, false);
    assert.equal(rejectedRes.body.clientMessageId, rejectedMsgId);
  });

  test('on-device bank SMS filter logic validates institutional senders and rejects personal numbers', () => {
    // Mirrors BankSmsFilter.java: alphanumeric sender IDs, 3-6 digit short codes, no personal numbers.
    const INSTITUTIONAL_SENDER_PATTERN = /^(?:[A-Za-z]{2}-)?(?=[A-Za-z0-9 ._&-]*[A-Za-z])([A-Za-z0-9 ._&-]{2,11})$/;
    const SHORT_CODE_PATTERN = /^[0-9]{3,6}$/;
    const NUMERIC_PHONE_PATTERN = /^\+?[0-9]{7,15}$/;
    const CREDIT_KEYWORD_PATTERN = /\b(?:credited|received|deposited|sent you|paid you|auto-?deposit(?:ed)?|reçu|gutschrift|ontvangen)/i;
    const EXPLICIT_DEBIT_PATTERN = /\b(?:debited|withdrawn|you sent|you paid|payment sent|purchase)/i;

    // Test institutional senders (UK / EU sender IDs) and North American short codes
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('Revolut'));
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('BARCLAYS'));
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('VM-Monzo'));
    assert.ok(SHORT_CODE_PATTERN.test('72000'));
    assert.ok(SHORT_CODE_PATTERN.test('26688'));

    // Test rejection of personal phone numbers
    assert.ok(NUMERIC_PHONE_PATTERN.test('+14165550123'));
    assert.ok(NUMERIC_PHONE_PATTERN.test('4165550123'));
    assert.ok(!SHORT_CODE_PATTERN.test('4165550123'));

    // Test credit vs debit intent
    const creditSms = 'RBC: JOHN DOE sent you $500.00 (CAD) by Interac e-Transfer. Deposited to acct ending 4321';
    const debitSms = 'You sent $500.00 to JANE DOE by Interac e-Transfer';
    assert.ok(CREDIT_KEYWORD_PATTERN.test(creditSms));
    assert.ok(EXPLICIT_DEBIT_PATTERN.test(debitSms));
  });
});
