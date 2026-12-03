import { AndroidObserverDriver } from './driver.js';
import { resolveSecret } from '@youpi/common';

/**
 * Android Notification Push Simulator CLI.
 * Simulates real status bar notifications being captured on an Android device
 * and dispatched to the self-hosted YOUPI Payment Gateway.
 */

const API_BASE = process.env.BASE_PAYMENT_API_URL || 'http://localhost:6100';
const ENROLLMENT_SECRET = resolveSecret('android_enrollment_secret', 'ANDROID_ENROLLMENT_SECRET');

async function main() {
  console.log('========================================================');
  console.log('📱 YOUPI Android Payment Observer Notification Simulator');
  console.log('========================================================');

  const driver = new AndroidObserverDriver({
    apiBaseUrl: API_BASE,
    deviceName: 'Pixel 8 Pro (Simulated)',
    deviceModel: 'Google Pixel 8 Pro'
  });

  // Step 1: Pair simulated device
  console.log('\n[1/3] Enrolling & Pairing Android Device with Gateway...');
  const pairData = await driver.pair(ENROLLMENT_SECRET);
  console.log(`[✓] Device Paired! Assigned ID: ${pairData.deviceId}`);

  // Step 2: Send Heartbeat
  console.log('\n[2/3] Emitting Liveness Heartbeat...');
  const hb = await driver.sendHeartbeat();
  console.log(`[✓] Heartbeat Acknowledged at: ${hb.timestamp}`);

  // Step 3: Simulate Incoming bank-transfer Notification
  console.log('\n[3/3] Simulating an incoming RBC Interac e-Transfer notification...');
  const sampleNotification = {
    amount: '200.00',
    txnRef: `CA${Math.random().toString(36).slice(2, 12).toUpperCase()}`,
    senderHandle: 'customer@example.com',
    notificationText: 'JOHN DOE sent you $200.00 (CAD) by Interac e-Transfer and it was automatically deposited. Ref: CA1AbCdEfGhI'
  };

  console.log(`• App: RBC Mobile (com.rbc.mobile.android)`);
  console.log(`• Amount: $${sampleNotification.amount}`);
  console.log(`• bank reference: ${sampleNotification.txnRef}`);
  console.log(`• Text: "${sampleNotification.notificationText}"`);

  console.log('\nSigning payload with HMAC-SHA256 and dispatching to /api/v1/pollers/android/events...');
  const result = await driver.submitObservation(sampleNotification);

  console.log(`\n========================================================`);
  console.log(`Response Status: HTTP ${result.status}`);
  console.log(`Observation Ingest Result:`, JSON.stringify(result.body, null, 2));
  console.log(`========================================================`);

  if (result.status === 200) {
    console.log('🟢 Observation successfully recorded and fed into Attribution Engine!');
  } else {
    console.log('🔴 Observation was rejected or failed.');
  }
}

main().catch(err => {
  console.error('Simulator Error:', err.message);
  process.exit(1);
});
