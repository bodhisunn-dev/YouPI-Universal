import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '@youpi/db';
import { startServer as startPaymentApi } from '../index.js';
import { TEST_ADMIN_TOKEN } from '../../../../scripts/test-support.js';

const MERCHANT = '00000000-0000-0000-0000-000000000001';
const CAD_ACCOUNT = '00000000-0000-0000-0000-000000000002';

describe('One active receiving account per currency (Interac CAD + Zelle USD)', () => {
  let api;
  let baseUrl;
  let db;
  let ctx;
  let usdAccount;

  const createPayment = async (body) => {
    const res = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_ADMIN_TOKEN}`, 'X-Merchant-Id': MERCHANT },
      body: JSON.stringify({ merchantId: MERCHANT, autoActivate: true, ...body })
    });
    return { status: res.status, body: await res.json() };
  };

  const settle = (sessionId) => {
    // Release the slot so the next test can use the same account.
    const s = ctx.sessionRepo.findById(sessionId);
    if (s && ['ACTIVE', 'PROCESSING', 'QUEUED', 'INITIATED'].includes(s.status)) {
      ctx.sessionRepo.transitionToTerminal(sessionId, 'CANCELLED');
    }
    for (const id of [CAD_ACCOUNT, usdAccount?.id]) if (id) ctx.accountRepo.setSlotStatus(id, false, null);
  };

  before(async () => {
    process.env.NODE_ENV = 'test';
    db = new Database({ inMemory: true });
    api = await startPaymentApi(6191, db);
    baseUrl = `http://localhost:${api.port}`;
    ctx = api.app.context;
    usdAccount = ctx.accountRepo.create({
      merchantId: MERCHANT,
      rail: 'ZELLE',
      currency: 'USD',
      payeeAddress: 'pay@usstore.example',
      payeeName: 'US Store',
      isActive: true
    });
  });

  after(async () => {
    await api.close();
    db.close();
  });

  test('activating a USD account keeps the CAD account active; same-currency activation still swaps', () => {
    assert.equal(ctx.accountRepo.findById(CAD_ACCOUNT).isActive, true);
    assert.equal(ctx.accountRepo.findById(usdAccount.id).isActive, true);
    assert.equal(ctx.accountRepo.findActiveForMerchant(MERCHANT, 'USD').id, usdAccount.id);
    assert.equal(ctx.accountRepo.findActiveForMerchant(MERCHANT, 'CAD').id, CAD_ACCOUNT);
    assert.equal(ctx.accountRepo.findActiveForMerchant(MERCHANT).id, CAD_ACCOUNT, 'primary = default currency');
    assert.equal(ctx.accountRepo.findAllActiveForMerchant(MERCHANT).length, 2);

    const secondCad = ctx.accountRepo.create({
      merchantId: MERCHANT, rail: 'INTERAC', currency: 'CAD', payeeAddress: 'second@store.example', isActive: false
    });
    ctx.accountRepo.activateAccount(MERCHANT, secondCad.id);
    assert.equal(ctx.accountRepo.findById(CAD_ACCOUNT).isActive, false);
    assert.equal(ctx.accountRepo.findById(usdAccount.id).isActive, true, 'USD untouched');
    ctx.accountRepo.activateAccount(MERCHANT, CAD_ACCOUNT);
    ctx.accountRepo.deleteAccount(MERCHANT, secondCad.id);
    assert.equal(ctx.accountRepo.findActiveForMerchant(MERCHANT, 'CAD').id, CAD_ACCOUNT);
  });

  test('the order currency picks the account: CAD -> Interac, USD -> Zelle, EUR -> refused', async () => {
    const cad = await createPayment({ orderId: 'MC-CAD-1', amount: '20.00', currency: 'CAD' });
    assert.equal(cad.status, 201, JSON.stringify(cad.body));
    assert.equal(cad.body.rail, 'INTERAC');
    settle(cad.body.paymentId);

    const usd = await createPayment({ orderId: 'MC-USD-1', amount: '25.00', currency: 'USD' });
    assert.equal(usd.status, 201, JSON.stringify(usd.body));
    assert.equal(usd.body.rail, 'ZELLE');
    assert.equal(ctx.sessionRepo.findById(usd.body.paymentId).receivingAccountId, usdAccount.id);
    settle(usd.body.paymentId);

    const eur = await createPayment({ orderId: 'MC-EUR-1', amount: '10.00', currency: 'EUR' });
    assert.equal(eur.status, 400);
    assert.equal(eur.body.code, 'CURRENCY_NOT_SUPPORTED_BY_ACCOUNT');
    assert.deepEqual(eur.body.acceptedCurrencies.sort(), ['CAD', 'USD']);
  });

  test('a Zelle alert reported against the CAD account is routed to the USD session by its payment code', async () => {
    const usd = await createPayment({ orderId: 'MC-USD-2', amount: '25.00', currency: 'USD' });
    assert.equal(usd.status, 201, JSON.stringify(usd.body));
    const code = usd.body.paymentReference;
    const result = ctx.pipeline.process({
      source: 'GMAIL',
      sender: 'Chase <no.reply.alerts@chase.com>',
      receivingAccountId: CAD_ACCOUNT, // the single Gmail observer reports for the primary account
      rawText: `JORDAN LEE sent you $25.00 with Zelle. Memo: ${code}. Confirmation 9X8Y7Z6W01`
    });
    assert.equal(result.status === 'REJECTED', false, JSON.stringify(result.failingCondition || result.reason));
    assert.equal(result.attribution?.attributed, true, JSON.stringify(result));
    assert.equal(result.attribution?.paymentSessionId, usd.body.paymentId);
    settle(usd.body.paymentId);
  });

  test('a Zelle alert without a code is routed by rail; an Interac alert stays on the CAD account', async () => {
    const usd = await createPayment({ orderId: 'MC-USD-3', amount: '30.00', currency: 'USD' });
    const viaRail = ctx.pipeline.process({
      source: 'GMAIL',
      sender: 'no.reply.alerts@chase.com',
      receivingAccountId: CAD_ACCOUNT,
      rawText: 'JORDAN LEE sent you $30.00 with Zelle. Confirmation 7Q6W5E4R3T'
    });
    assert.equal(viaRail.attribution?.paymentSessionId, usd.body.paymentId, JSON.stringify(viaRail));
    settle(usd.body.paymentId);

    const cad = await createPayment({ orderId: 'MC-CAD-2', amount: '15.00', currency: 'CAD' });
    const interac = ctx.pipeline.process({
      source: 'GMAIL',
      sender: 'notify@payments.interac.ca',
      receivingAccountId: CAD_ACCOUNT,
      rawText: `JORDAN LEE sent you $15.00 (CAD) and the money has been automatically deposited. Message: ${cad.body.paymentReference}. Reference Number: CA1INTERAC01`
    });
    assert.equal(interac.attribution?.paymentSessionId, cad.body.paymentId, JSON.stringify(interac));
    settle(cad.body.paymentId);
  });

  test('routing never crosses merchants', async () => {
    const other = ctx.merchantRepo.create({ businessName: 'Other Shop', slug: 'other-shop-mc', contactEmail: 'o@other.example', contactPhone: '+14165550199', webhookUrl: null, webhookSecret: 'whsec_other_shop_test_secret_0123456789' });
    const otherUsd = ctx.accountRepo.create({
      merchantId: other.id, rail: 'ZELLE', currency: 'USD', payeeAddress: 'o@other.example', isActive: true
    });
    const res = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_ADMIN_TOKEN}`, 'X-Merchant-Id': other.id },
      body: JSON.stringify({ merchantId: other.id, autoActivate: true, orderId: 'MC-OTHER-1', amount: '40.00', currency: 'USD' })
    });
    const body = await res.json();
    assert.equal(res.status, 201, JSON.stringify(body));
    const result = ctx.pipeline.process({
      source: 'GMAIL',
      sender: 'no.reply.alerts@chase.com',
      receivingAccountId: CAD_ACCOUNT, // merchant A's observer
      rawText: `JORDAN LEE sent you $40.00 with Zelle. Memo: ${body.paymentReference}. Confirmation 1A2B3C4D5E`
    });
    assert.notEqual(result.attribution?.paymentSessionId, body.paymentId, 'must not attribute to another merchant');
    assert.equal(ctx.sessionRepo.findById(body.paymentId).status !== 'OBSERVED_SUCCESS', true);
    ctx.accountRepo.setSlotStatus(otherUsd.id, false, null);
  });
});
