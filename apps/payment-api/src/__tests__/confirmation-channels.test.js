import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { paymentConfirmationChannels, observersAcceptingPayments } from '../routes/checkout.routes.js';

const ORIGINAL = process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS;

describe('YOUPI_PAYMENT_CONFIRMATION_CHANNELS gate', () => {
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS;
    else process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS = ORIGINAL;
  });

  test('defaults to SMS only', () => {
    delete process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS;
    assert.deepEqual([...paymentConfirmationChannels()], ['sms']);
    assert.equal(observersAcceptingPayments({ smsHealthy: true }), true);
    assert.equal(observersAcceptingPayments({ smsHealthy: false, gmailHealthy: true, gmailPolling: true }), false);
  });

  test('gmail accepts only when Gmail is actually polling', () => {
    process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS = 'gmail';
    assert.equal(observersAcceptingPayments({ smsHealthy: false, gmailHealthy: true, gmailPolling: true }), true);
    // Configured but not polling (token only, or observer down) is not enough.
    assert.equal(observersAcceptingPayments({ smsHealthy: false, gmailHealthy: true, gmailPolling: false }), false);
    // SMS alone does not count when only gmail is allowed.
    assert.equal(observersAcceptingPayments({ smsHealthy: true, gmailPolling: false }), false);
  });

  test('any / comma list accepts either channel', () => {
    for (const v of ['any', 'sms,gmail', ' gmail , sms ']) {
      process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS = v;
      assert.equal(observersAcceptingPayments({ smsHealthy: true }), true, v);
      assert.equal(observersAcceptingPayments({ gmailPolling: true }), true, v);
      assert.equal(observersAcceptingPayments({}), false, v);
    }
  });

  test('unknown values fall back to SMS; dev overrides never open the gate', () => {
    process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS = 'carrier-pigeon';
    assert.deepEqual([...paymentConfirmationChannels()], ['sms']);
    process.env.YOUPI_PAYMENT_CONFIRMATION_CHANNELS = 'any';
    assert.equal(observersAcceptingPayments({ smsHealthy: true, gmailPolling: true, isFalseNarrative: true }), false);
    assert.equal(observersAcceptingPayments(null), false);
  });
});
