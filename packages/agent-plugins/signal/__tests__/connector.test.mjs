import assert from 'node:assert/strict';
import test from 'node:test';
import { createSignalConnector } from '../connector.mjs';
import { signalTools } from '../rpc.mjs';

const number = '+15555550111';
const peer = '+15555550222';
const aci = 'b540f28d-a99a-4886-b4c5-a9a333a22cf9';
const credential = JSON.stringify({ baseUrl: 'https://bridge.example', number, bearerToken: 'test-secret' });
const account = [{ number, aci }];
const time = 1_800_000_000_000;
const message = { envelope: { sourceNumber: peer, dataMessage: {
  timestamp: time, message: 'Hello', quote: { id: time - 100, authorUuid: aci },
} } };

function fixture(responses, clock = Date.now) {
  const requests = [];
  const connector = createSignalConnector({
    credential, now: clock,
    async fetch(url, init) {
      requests.push({ url, init });
      const response = responses.shift();
      assert.ok(response, 'Unexpected request');
      if (response instanceof Error) throw response;
      return Response.json(response.body, { status: response.status ?? 200 });
    },
  });
  return { connector, requests };
}

test('verifies normal and native bridge accounts with the scoped header', async () => {
  for (const mode of ['normal', 'native']) {
    const { connector, requests } = fixture([{ body: { mode } }, { body: account }]);
    assert.deepEqual(await connector.inspect({}), { id: aci, label: number });
    assert.deepEqual(requests.map(item => new URL(item.url).pathname), ['/v1/about', '/v1/accounts']);
    assert.equal(requests[0].init.headers.get('authorization'), 'Bearer test-secret');
    assert.equal(requests[0].init.redirect, 'error');
  }
});

test('rejects insecure remote endpoint and unsupported bridge mode', async () => {
  assert.throws(() => createSignalConnector({ credential: credential.replace('https:', 'http:') }), /valid bridge origin/);
  const { connector, requests } = fixture([{ body: { mode: 'json-rpc' } }]);
  await assert.rejects(connector.inspect({}), /normal or native mode/);
  assert.equal(requests.length, 1);
});

test('buffers direct replies, filters groups and self-sends, and acknowledges cursors', async () => {
  const group = { envelope: { ...message.envelope, dataMessage: { ...message.envelope.dataMessage, groupV2: {} } } };
  const self = { envelope: { ...message.envelope, sourceNumber: number } };
  const { connector, requests } = fixture([{ body: account }, { body: [group, self, message] }], () => time);
  const expected = { updates: [{ cursor: time, message: {
    chatId: peer, userId: peer, text: 'Hello',
    replyTo: { messageId: String(time - 100), userId: aci },
    event: { id: `${peer}:${time}`, at: time },
  } }], problem: false };
  const [first, concurrent] = await Promise.all([connector.receive({}), connector.receive({})]);
  assert.deepEqual(first, expected);
  assert.deepEqual(concurrent, expected);
  assert.deepEqual(await connector.receive({}), expected);
  assert.deepEqual(await connector.receive({ cursor: time }), { updates: [], problem: false });
  assert.equal(requests.length, 2);
  assert.match(requests[1].url, /\/v1\/receive\/%2B15555550111\?timeout=1&max_messages=8/);
});

test('backs off on receive failures and rediscovers the linked account', async () => {
  let now = time;
  const { connector, requests } = fixture([{ body: account }, { body: null, status: 503 },
    { body: account }, { body: [] }], () => now);
  assert.deepEqual(await connector.receive({}), { updates: [], problem: true });
  now += 7999;
  assert.deepEqual(await connector.receive({}), { updates: [], problem: true });
  assert.equal(requests.length, 2);
  now += 1;
  assert.deepEqual(await connector.receive({}), { updates: [], problem: false });
  assert.equal(new URL(requests[2].url).pathname, '/v1/accounts');
});

test('requires a host approval grant and reports provider delivery outcomes', async () => {
  const { connector, requests } = fixture([
    { status: 201, body: [{ timestamp: String(time) }] },
    { status: 429, body: {} }, { status: 403, body: {} }, { status: 201, body: {} },
  ]);
  const args = { peer: { chatId: peer, userId: peer }, text: 'Approved text' };
  const tools = approvedTool => signalTools({ getConnector: () => connector, approvedTool });
  const denied = tools(undefined).find(item => item.name === 'channel_deliver');
  await assert.rejects(denied.handler({ args, ctx: {} }), /host approval/);
  assert.equal(requests.length, 0);
  const deliver = tools('channel_deliver').find(item => item.name === 'channel_deliver');
  assert.deepEqual((await deliver.handler({ args, ctx: {} })).structuredContent,
    { kind: 'delivered', messageId: String(time), confirmation: 'accepted' });
  assert.deepEqual(JSON.parse(requests[0].init.body),
    { number, recipients: [peer], message: 'Approved text', text_mode: 'normal', notify_self: false });
  assert.deepEqual(await connector.deliver(args), { kind: 'confirmed-no-effect' });
  assert.deepEqual(await connector.deliver(args), { kind: 'permanent-failure' });
  assert.deepEqual(await connector.deliver(args), { kind: 'uncertain' });
  assert.deepEqual(await connector.deliver({ ...args, peer: { chatId: peer, userId: aci } }), { kind: 'permanent-failure' });
  assert.equal(requests.length, 4);
});

test('reports the class of a send failure without its text', async () => {
  const { connector } = fixture([new TypeError('connection reset')]);
  assert.deepEqual(await connector.deliver({ peer: { chatId: peer, userId: peer }, text: 'hello' }),
    { kind: 'uncertain', errorClass: 'TypeError' });
});

test('reports permanent failure before sending with a malformed stored credential', async () => {
  let requests = 0;
  const [inspect, , deliver] = signalTools({
    approvedTool: 'channel_deliver',
    getConnector: () => createSignalConnector({
      credential: '{',
      fetch() { requests++; },
    }),
  });
  const ctx = {};
  const args = { peer: { chatId: peer, userId: peer }, text: 'hello' };
  await assert.rejects(inspect.handler({ args: {}, ctx }), /Enter /);
  assert.deepEqual((await deliver.handler({ args, ctx })).structuredContent, { kind: 'permanent-failure' });
  await assert.rejects(deliver.handler({ args, ctx }), /host approval/);
  assert.equal(requests, 0);
});
