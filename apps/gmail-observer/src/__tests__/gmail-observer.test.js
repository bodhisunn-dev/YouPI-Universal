import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Database } from '@youpi/db';
import { startServer as startPaymentApi } from '../../../payment-api/src/index.js';
import { startGmailObserver } from '../index.js';
import { BankEmailParser } from '../parser.js';
import { PaymentStatus, createOAuthState } from '@youpi/common';
import { TEST_OBSERVER_TOKEN } from '../../../../scripts/test-support.js';

describe('Gmail Payment Observer Integration Tests', () => {
  let apiInstance;
  let gmailInstance;
  let gmailBaseUrl;
  let testDb;

  before(async () => {
    testDb = new Database({ inMemory: true });
    apiInstance = await startPaymentApi(6198, testDb);
    gmailInstance = await startGmailObserver(6099, {
      apiBaseUrl: `http://localhost:${apiInstance.port}`,
      receivingAccountId: '00000000-0000-0000-0000-000000000002'
    });
    gmailBaseUrl = `http://localhost:${gmailInstance.port}`;
  });

  after(async () => {
    await gmailInstance.close();
    await apiInstance.close();
    testDb.close();
  });

  function get(path, headers = {}) {
    return new Promise((resolve, reject) => {
      http.get(`${gmailBaseUrl}${path}`, { headers }, res => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          resolve({ status: res.statusCode, text: data });
        });
      }).on('error', reject);
    });
  }

  describe('Bank Email Parser', () => {
    test('correctly parses an Interac e-Transfer deposit e-mail', () => {
      const email = {
        subject: 'INTERAC e-Transfer: Your money has been deposited',
        body: 'Hi, your account has been credited with $200.00 (CAD) on 08-Sep-2026. Reference Number: CA-RBC-9911 from sender@payer.example.',
        from: 'notify@payments.interac.ca'
      };

      const parsed = BankEmailParser.parse(email);
      assert.ok(parsed);
      assert.equal(parsed.amountMinor, 20000n);
      assert.equal(parsed.amount, '200.00');
      assert.equal(parsed.bankReferenceNumber, 'CA-RBC-9911');
      assert.equal(parsed.currency, 'CAD');
      assert.equal(parsed.senderHandle, 'sender@payer.example');
    });

    test('correctly parses custom or alt-account emails like "20.00 received"', () => {
      const altEmail = {
        subject: '20.00 received',
        body: '20.00 received from alt account',
        from: 'alt@gmail.com'
      };

      const parsed = BankEmailParser.parse(altEmail);
      assert.ok(parsed);
      assert.equal(parsed.amountMinor, 2000n);
      assert.equal(parsed.amount, '20.00');
    });

    test('ignores debit notification emails', () => {
      const debitEmail = {
        subject: 'ALERT: Account debited with $500.00',
        body: 'Your account was debited for purchase at Amazon.',
        from: 'notify@payments.interac.ca'
      };

      const parsed = BankEmailParser.parse(debitEmail);
      assert.equal(parsed, null);
    });
  });

  describe('Gmail Observer HTTP Service', () => {
    test('GET /health returns UP', async () => {
      const res = await get('/health');
      assert.equal(res.status, 200);
      const json = JSON.parse(res.text);
      assert.equal(json.status, 'UP');
      assert.equal(json.service, 'gmail-observer');
    });

    test('GET /oauth/url requires a token and returns a Google OAuth URL carrying a signed state', async () => {
      assert.equal((await get('/oauth/url')).status, 401);

      const res = await get('/oauth/url', { Authorization: `Bearer ${TEST_OBSERVER_TOKEN}` });
      assert.equal(res.status, 200);
      const json = JSON.parse(res.text);
      assert.ok(json.authUrl.includes('accounts.google.com/o/oauth2/v2/auth'));
      assert.ok(json.authUrl.includes('gmail.readonly'));
      assert.ok(new URL(json.authUrl).searchParams.get('state'));
      assert.ok(!json.redirectUri.includes('staging-tunnel'));
    });

    test('GET /oauth/callback rejects a missing, forged or reused state', async () => {
      const bad = await get('/oauth/callback?code=abc');
      assert.equal(bad.status, 400);
      assert.ok(bad.text.includes('Invalid or expired OAuth state'));

      const forged = await get('/oauth/callback?code=abc&state=aaaa.9999999999999.bbbb');
      assert.ok(forged.text.includes('Invalid or expired OAuth state'));

      const state = createOAuthState();
      const first = await get(`/oauth/callback?code=abc&state=${encodeURIComponent(state)}`);
      assert.ok(!first.text.includes('Invalid or expired OAuth state')); // passes the state check, fails later (no credentials)
      const replay = await get(`/oauth/callback?code=abc&state=${encodeURIComponent(state)}`);
      assert.ok(replay.text.includes('Invalid or expired OAuth state'));
    });

    test('GET /oauth/callback refuses a token that lacks Gmail read permission', async () => {
      const realFetch = globalThis.fetch;
      const prevId = process.env.GMAIL_CLIENT_ID;
      const prevSecret = process.env.GMAIL_CLIENT_SECRET;
      process.env.GMAIL_CLIENT_ID = 'test-client.apps.googleusercontent.com';
      process.env.GMAIL_CLIENT_SECRET = 'test-client-secret';
      const savedBodies = [];
      globalThis.fetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.startsWith('https://oauth2.googleapis.com/token')) {
          // The user unticked "View your email messages and settings" on the consent screen.
          return new Response(JSON.stringify({
            access_token: 'ya29.test', refresh_token: '1//test-refresh', expires_in: 3599,
            scope: 'https://www.googleapis.com/auth/userinfo.email openid', token_type: 'Bearer'
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.includes('googleapis.com')) return new Response('{}', { status: 200 });
        if (u.includes('/api/v1/admin/gmail/credentials') && opts.method === 'POST') savedBodies.push(opts.body);
        return realFetch(url, opts);
      };
      try {
        const state = createOAuthState();
        const res = await get(`/oauth/callback?code=abc&state=${encodeURIComponent(state)}`);
        assert.equal(res.status, 400);
        assert.ok(res.text.includes('Gmail permission was not granted'));
        assert.equal(savedBodies.length, 0, 'a token without Gmail access must not be saved');
      } finally {
        globalThis.fetch = realFetch;
        if (prevId === undefined) delete process.env.GMAIL_CLIENT_ID; else process.env.GMAIL_CLIENT_ID = prevId;
        if (prevSecret === undefined) delete process.env.GMAIL_CLIENT_SECRET; else process.env.GMAIL_CLIENT_SECRET = prevSecret;
      }
    });

    test('End-to-End: processing bank email confirms active payment session in Payment API', async () => {
      // 1. Create a payment in Payment API
      const session = apiInstance.app.context.sessionRepo.create({
        merchantId: '00000000-0000-0000-0000-000000000001',
        receivingAccountId: '00000000-0000-0000-0000-000000000002',
        orderId: 'GMAIL-ORD-777',
        amountMinor: 20000n
      });

      apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, '00000000-0000-0000-0000-000000000002');
      apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

      // 2. Process matching incoming bank email via Gmail Observer
      const result = await gmailInstance.poller.processEmail({
        subject: 'Credit alert: $200.00 received',
        body: 'Your account received $200.00 from buyer@upi.example Ref: 123456789012',
        from: 'alerts@scotiabank.com'
      });

      assert.ok(result);
      assert.equal(result.accepted, true);
      assert.equal(result.attribution.attributed, true);
      assert.equal(result.attribution.paymentSessionId, session.id);

      // Verify session updated to SUCCESS in DB
      const updated = apiInstance.app.context.sessionRepo.findById(session.id);
      assert.equal(updated.status, PaymentStatus.OBSERVED_SUCCESS);
    });
  });
});
