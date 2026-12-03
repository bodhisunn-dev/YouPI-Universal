import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { GmailPoller } from '../gmail-poller.js';

function makePoller() {
  const poller = new GmailPoller({
    receivingAccountId: '00000000-0000-0000-0000-000000000002',
    storagePath: path.join(os.tmpdir(), `gmail-ids-${process.pid}-${Date.now()}.json`)
  });
  poller.getAccessToken = async () => 'fake-token';
  return poller;
}

describe('Gmail poll error reporting', () => {
  test('a Gmail API failure is recorded with Google\'s message, then cleared on success', async () => {
    const realFetch = globalThis.fetch;
    const poller = makePoller();
    const logs = [];
    const realWarn = console.warn;
    console.warn = (...a) => logs.push(a.join(' '));
    try {
      globalThis.fetch = async () => new Response(JSON.stringify({
        error: { code: 403, message: 'Gmail API has not been used in project 123 before or it is disabled.' }
      }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      await poller.pollCycle();
      assert.match(poller.lastPollError, /^Gmail API HTTP 403: Gmail API has not been used/);
      assert.equal(poller.lastSuccessfulPollAt, null);
      await poller.pollCycle();
      assert.equal(logs.filter(l => l.includes('Inbox search failed')).length, 1, 'same error logged once');

      globalThis.fetch = async () => new Response(JSON.stringify({ messages: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
      await poller.pollCycle();
      assert.equal(poller.lastPollError, null);
      assert.ok(poller.lastSuccessfulPollAt instanceof Date);
    } finally {
      globalThis.fetch = realFetch;
      console.warn = realWarn;
      poller.stop?.();
    }
  });

  test('a missing access token is reported', async () => {
    const poller = makePoller();
    poller.getAccessToken = async () => null;
    await poller.pollCycle();
    assert.match(poller.lastPollError, /access token/);
  });
});
