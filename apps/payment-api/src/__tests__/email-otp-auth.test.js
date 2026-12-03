import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';

import { createPaymentApp } from '../index.js';
import { EmailOtpService } from '../services/email-otp.service.js';
import { Database } from '@youpi/db';
import { authFetch } from '../../../../scripts/test-support.js';

/** In-memory SMTP transport: records messages, never opens a socket. */
function createMemoryTransport({ failWith = null } = {}) {
  const sent = [];
  return {
    sent,
    async sendMail(msg) {
      if (failWith) throw new Error(failWith);
      sent.push(msg);
      return { messageId: `<test-${sent.length}@local>` };
    },
    async verify() {
      if (failWith) throw new Error(failWith);
      return true;
    }
  };
}

test('E-mail OTP customer auth & merchant e-mail configuration suite', async (t) => {
  const customDb = new Database({ inMemory: true });
  const transport = createMemoryTransport();
  const mailer = new EmailOtpService({ transport, from: 'Checkout <no-reply@shop.example>', brand: 'Maple Shop' });
  const app = createPaymentApp(customDb, { otpCooldownMs: 0, emailOtpService: mailer });
  const testPort = 6288;

  const serverInstance = await new Promise(resolve => {
    const s = app.rawServer.listen(testPort, () => resolve(s));
  });

  t.after(() => {
    app.destroy();
    serverInstance.close();
  });

  const apiBase = `http://localhost:${testPort}`;
  const post = (path, body) => authFetch(`${apiBase}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  await t.test('1. check-user identifies a new, unregistered e-mail', async () => {
    const res = await post('/api/v1/customer/check-user', { email: 'Rohan@Example.COM' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.exists, false);
    assert.equal(data.email, 'rohan@example.com');
    assert.equal(data.customer, null);
  });

  await t.test('2. check-user rejects malformed e-mail addresses', async () => {
    const res = await post('/api/v1/customer/check-user', { email: 'not-an-email' });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
  });

  let signupOtp = null;

  await t.test('3. send-otp e-mails a 6-digit code for a new signup', async () => {
    const res = await post('/api/v1/customer/send-otp', {
      email: 'rohan@example.com',
      name: 'Rohan Singh',
      mobileNumber: '416-555-0142',
      isNewUser: true
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.email, 'ro***@example.com');
    assert.equal(data.dispatch.delivered, true);
    assert.ok(data.devOtp);
    assert.equal(data.devOtp.length, 6);
    signupOtp = data.devOtp;

    const msg = transport.sent.at(-1);
    assert.equal(msg.to, 'rohan@example.com');
    assert.equal(msg.from, 'Checkout <no-reply@shop.example>');
    assert.ok(msg.subject.includes(signupOtp));
    assert.ok(msg.text.includes(signupOtp));
    assert.ok(msg.text.includes('Hi Rohan Singh'));
  });

  await t.test('4. send-otp rejects an invalid optional phone number', async () => {
    const res = await post('/api/v1/customer/send-otp', { email: 'other@example.com', mobileNumber: '123', isNewUser: true, name: 'X' });
    assert.equal(res.status, 400);
  });

  await t.test('5. verify-otp rejects an incorrect code', async () => {
    const res = await post('/api/v1/customer/verify-otp', { email: 'rohan@example.com', otp: '000000' });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error.includes('Invalid'));
  });

  let customerId = null;

  await t.test('6. verify-otp completes signup and issues a session token', async () => {
    const res = await post('/api/v1/customer/verify-otp', { email: 'rohan@example.com', otp: signupOtp });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.ok(data.token);
    assert.equal(data.customer.name, 'Rohan Singh');
    assert.equal(data.customer.email, 'rohan@example.com');
    assert.equal(data.customer.mobileNumber, '+14165550142');
    customerId = data.customerId;
    assert.match(res.headers.get('set-cookie') || '', /youpi_session=/);
  });

  await t.test('7. check-user now finds the customer and masks the e-mail', async () => {
    const res = await post('/api/v1/customer/check-user', { email: 'rohan@example.com' });
    const data = await res.json();
    assert.equal(data.exists, true);
    assert.equal(data.customer.name, 'Rohan Singh');
    assert.equal(data.customer.email, 'ro***@example.com');
  });

  let loginOtp = null;

  await t.test('8. send-otp e-mails a login code to an existing customer', async () => {
    const res = await post('/api/v1/customer/send-otp', { email: 'rohan@example.com' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.devOtp);
    loginOtp = data.devOtp;
  });

  await t.test('9. verify-otp logs the existing customer in', async () => {
    const res = await post('/api/v1/customer/verify-otp', { email: 'rohan@example.com', otp: loginOtp });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.customer.id, customerId);
  });

  await t.test('10. a used code cannot be replayed', async () => {
    const res = await post('/api/v1/customer/verify-otp', { email: 'rohan@example.com', otp: loginOtp });
    assert.equal(res.status, 400);
  });

  await t.test('11. wrong guesses are budgeted for new signups', async () => {
    const send = await post('/api/v1/customer/send-otp', { email: 'guess@example.com', name: 'Guess', isNewUser: true });
    const { devOtp } = await send.json();
    const wrong = devOtp === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) {
      assert.equal((await post('/api/v1/customer/verify-otp', { email: 'guess@example.com', otp: wrong })).status, 400);
    }
    const locked = await post('/api/v1/customer/verify-otp', { email: 'guess@example.com', otp: devOtp });
    assert.equal(locked.status, 429);
  });

  await t.test('12. merchant e-mail status reports the configured channel', async () => {
    const res = await authFetch(`${apiBase}/api/v1/admin/email/status`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.channel, 'EMAIL');
    assert.equal(data.status, 'CONNECTED');
    assert.ok(data.sentCount >= 3);
  });

  await t.test('13. merchant can verify SMTP and send a test e-mail', async () => {
    const verify = await authFetch(`${apiBase}/api/v1/admin/email/verify`, { method: 'POST' });
    assert.equal(verify.status, 200);
    const res = await authFetch(`${apiBase}/api/v1/admin/email/test-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'owner@shop.example', message: 'hello' })
    });
    assert.equal(res.status, 200);
    assert.equal(transport.sent.at(-1).to, 'owner@shop.example');
    const bad = await authFetch(`${apiBase}/api/v1/admin/email/test-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'nope' })
    });
    assert.equal(bad.status, 400);
  });
});

test('EmailOtpService delivery modes', async (t) => {
  await t.test('log-only mode outside production does not deliver', async () => {
    const logs = [];
    const svc = new EmailOtpService({ host: '', logger: { log: (m) => logs.push(m), warn() {}, error() {} } });
    assert.equal(svc.getStatus(), 'LOG_ONLY');
    const result = await svc.sendOtp('a@b.example', '123456', 'A');
    assert.equal(result.success, true);
    assert.equal(result.delivered, false);
    assert.equal(result.simulated, true);
    assert.ok(logs[0].includes('a@b.example'));
  });

  await t.test('log-only mode refuses to run in production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const svc = new EmailOtpService({ host: '', logger: { log() {}, warn() {}, error() {} } });
      const result = await svc.sendOtp('a@b.example', '123456');
      assert.equal(result.success, false);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await t.test('SMTP failures are reported, not thrown', async () => {
    const svc = new EmailOtpService({ transport: createMemoryTransport({ failWith: 'connection refused' }), logger: { log() {}, warn() {}, error() {} } });
    const result = await svc.sendOtp('a@b.example', '123456');
    assert.equal(result.success, false);
    assert.equal(svc.getStatus(), 'ERROR');
  });
});
