import assert from 'node:assert/strict';
import test from 'node:test';
import { createSlackConnector } from '../connector.mjs';
import { slackTools } from '../rpc.mjs';

const credential = JSON.stringify({
  appToken: 'xapp-example-abcdef123456', botToken: 'xoxb-example-abcdef123456', channelIds: ['C100'],
});
const account = { ok: true, user_id: 'U100', bot_id: 'B100', team_id: 'T100', user: 'Bridge' };
const address = 'wss://socket.example.slack.com/link?ticket=test-token';
const time = '1800000000.000001';
const parent = '1799999999.000002';
const timestamp = Math.floor(Number(time) * 1000);

class TestSocket extends EventTarget {
  readyState = 1;
  sent = [];
  send(text) { this.sent.push(JSON.parse(text)); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  frame(data) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
}

function fixture(responses) {
  const calls = [];
  const timers = new Map();
  const sockets = [];
  const connector = createSlackConnector({
    credential,
    now: () => timestamp,
    schedule(run, ms) {
      const id = Symbol();
      timers.set(id, { run, ms });
      return id;
    },
    cancel: id => timers.delete(id),
    async fetch(url, init) {
      calls.push({ method: new URL(url).pathname, headers: init.headers, body: JSON.parse(init.body) });
      const response = responses.shift();
      assert.ok(response, 'Unexpected request');
      if (response instanceof Error) throw response;
      return Response.json(response.body, { status: response.status ?? 200 });
    },
    connectSocket(url) {
      assert.equal(url, address);
      const socket = new TestSocket();
      sockets.push(socket);
      return socket;
    },
  });
  return { connector, calls, timers, sockets };
}

const profile = { body: account };
const ticket = { body: { ok: true, url: address } };
const flush = () => new Promise(resolve => setImmediate(resolve));

function event(overrides = {}) {
  return {
    type: 'events_api', envelope_id: 'envelope-1',
    payload: {
      team_id: 'T100', authorizations: [{ user_id: 'U100', is_bot: true }],
      event: { type: 'message', text: 'hello', user: 'U222', channel: 'C100', channel_type: 'channel',
        ts: time, thread_ts: parent, ...overrides },
    },
  };
}

test('inspects the bot and opens a provider ticket with separate credentials', async () => {
  const { connector, calls } = fixture([profile, ticket]);
  assert.deepEqual(await connector.inspect({}), { id: 'U100', label: 'Bridge' });
  assert.deepEqual(calls.map(call => [call.method, call.headers.authorization]), [
    ['/api/auth.test', 'Bearer xoxb-example-abcdef123456'],
    ['/api/apps.connections.open', 'Bearer xapp-example-abcdef123456'],
  ]);
});

test('rejects socket tickets for another domain', async () => {
  const { connector, sockets } = fixture([profile, { body: { ok: true, url: 'wss://slack.com.example.org/ticket' } }]);
  await assert.rejects(connector.inspect({}), /verify the bot/);
  assert.equal(sockets.length, 0);
});

test('accepts direct and configured threaded messages, acknowledges envelopes and cursors', async () => {
  const { connector, sockets } = fixture([profile, ticket]);
  assert.deepEqual(connector.receive({}), { updates: [], problem: true });
  await flush();
  const [socket] = sockets;
  socket.frame({ type: 'hello' });
  socket.frame(event({ channel: 'C999' }));
  socket.frame(event({ user: 'U100' }));
  socket.frame(event());
  socket.frame(event({ channel: 'D111', channel_type: 'im', thread_ts: undefined }));
  assert.deepEqual(socket.sent, Array.from({ length: 4 }, () => ({ envelope_id: 'envelope-1' })));
  const reply = {
    userId: 'U222', chatId: 'C100', text: 'hello', replyTo: { userId: 'U100', messageId: parent },
    event: { id: `C100:${time}`, at: timestamp, context: parent },
  };
  const direct = {
    userId: 'U222', chatId: 'D111', text: 'hello',
    event: { id: `D111:${time}`, at: timestamp, context: time },
  };
  assert.deepEqual(connector.receive({}), { problem: false, updates: [
    { cursor: timestamp, message: reply }, { cursor: timestamp + 1, message: direct },
  ] });
  assert.deepEqual(connector.receive({ cursor: timestamp }), { problem: false, updates: [
    { cursor: timestamp + 1, message: direct },
  ] });
  connector.close();
  assert.equal(socket.readyState, 3);
});

test('reconnects after a server disconnect and cancels timers on close', async () => {
  const { connector, sockets, timers } = fixture([profile, ticket, profile, ticket]);
  connector.receive({});
  await flush();
  sockets[0].frame({ type: 'hello' });
  assert.equal(timers.size, 0);
  sockets[0].frame({ type: 'disconnect' });
  assert.deepEqual(connector.receive({}), { updates: [], problem: true });
  const [[key, retry]] = timers;
  assert.equal(retry.ms, 1000);
  timers.delete(key);
  retry.run();
  await flush();
  assert.equal(sockets.length, 2);
  assert.deepEqual([...timers.values()].map(timer => timer.ms), [12000]);
  connector.close();
  assert.equal(timers.size, 0);
});

test('requires authorization for sends and wires plain text, threads, and receipts', async () => {
  const { connector, calls } = fixture([
    { body: { ok: true, channel: 'C100', ts: time } }, { body: {}, status: 429 },
    { body: { ok: false, error: 'not_in_channel' } }, { body: { ok: true, channel: 'C999', ts: time } },
  ]);
  const args = { peer: { userId: 'U222', chatId: 'C100' }, text: 'hello', context: parent };
  const tool = approvedTool => slackTools({ getConnector: () => connector, approvedTool })
    .find(entry => entry.name === 'channel_deliver');
  await assert.rejects(tool(undefined).handler({ args, ctx: {} }), /host approval/);
  assert.equal(calls.length, 0);
  const result = await tool('channel_deliver').handler({ args, ctx: {} });
  assert.deepEqual(result.structuredContent, { kind: 'delivered', messageId: time, confirmation: 'accepted' });
  assert.deepEqual(calls[0].body, { channel: 'C100', text: 'hello', thread_ts: parent,
    mrkdwn: false, unfurl_links: false, unfurl_media: false });
  assert.deepEqual(await connector.deliver(args), { kind: 'confirmed-no-effect' });
  assert.deepEqual(await connector.deliver(args), { kind: 'permanent-failure' });
  assert.deepEqual(await connector.deliver(args), { kind: 'uncertain' });
  assert.deepEqual(await connector.deliver({ ...args, peer: { userId: 'U222', chatId: 'C999' } }), { kind: 'permanent-failure' });
  assert.equal(calls.length, 4);
});

test('reports the class of a send failure without its text', async () => {
  const { connector } = fixture([new TypeError('connection reset')]);
  assert.deepEqual(await connector.deliver({ peer: { userId: 'U222', chatId: 'C100' }, text: 'hello', context: parent }),
    { kind: 'uncertain', errorClass: 'TypeError' });
});

test('reports permanent failure before sending with a malformed stored credential', async () => {
  let requests = 0;
  const [inspect, , deliver] = slackTools({
    approvedTool: 'channel_deliver',
    getConnector: () => createSlackConnector({
      credential: '{',
      fetch() { requests++; },
    }),
  });
  const ctx = {};
  const args = { peer: { userId: 'U222', chatId: 'C100' }, text: 'hello' };
  await assert.rejects(inspect.handler({ args: {}, ctx }), /Enter /);
  assert.deepEqual((await deliver.handler({ args, ctx })).structuredContent, { kind: 'permanent-failure' });
  await assert.rejects(deliver.handler({ args, ctx }), /host approval/);
  assert.equal(requests, 0);
});
