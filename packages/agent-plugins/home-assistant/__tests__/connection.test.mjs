import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHomeAssistantConnection } from '../connection.mjs';

class TestSocket extends EventTarget {
  sent = [];
  closed = false;

  deliver(data) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  }

  send(frame) {
    const message = JSON.parse(frame);
    this.sent.push(message);
    queueMicrotask(() => {
      if (message.type === 'auth') {
        this.deliver({ type: 'auth_ok' });
        return;
      }
      this.deliver({ type: 'result', success: true, id: message.id, result: { echoed: 'fixture-automation-token' } });
    });
  }

  close() { this.closed = true; }
}

test('binds credentials to a saved connection, signs in, redacts echoed tokens and closes the socket', async () => {
  const socket = new TestSocket();
  const connection = createHomeAssistantConnection({
    credentials: { async getAccessToken(input) {
      assert.deepEqual(input, { connectionRef: 'scoped-home' });
      return 'fixture-automation-token';
    } },
    async resolveEndpoint(input) {
      assert.deepEqual(input, { connectionRef: 'scoped-home' });
      return 'https://home.example.org/base/';
    },
    async openSocket({ url }) {
      assert.equal(url, 'wss://home.example.org/base/api/websocket');
      setImmediate(() => socket.deliver({ type: 'auth_required' }));
      return socket;
    },
  });
  assert.deepEqual(await connection({ connectionRef: 'scoped-home' }, request => request('get_states')), { echoed: '[redacted]' });
  assert.deepEqual(socket.sent, [
    { type: 'auth', access_token: 'fixture-automation-token' },
    { type: 'get_states', id: 1 },
  ]);
  assert.equal(socket.closed, true);
});

test('refuses endpoints with inline credentials before opening a socket or resolving the token', async () => {
  const connection = createHomeAssistantConnection({
    resolveEndpoint: async () => 'https://username:password@home.example.org',
    openSocket: () => assert.fail('Unexpected socket'),
    credentials: { getAccessToken: () => assert.fail('Unexpected credential lookup') },
  });
  await assert.rejects(connection({ connectionRef: 'scoped-home' }, () => assert.fail('Unexpected request')), /saved automation endpoint/);
});
