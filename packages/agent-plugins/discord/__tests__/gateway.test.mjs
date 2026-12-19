import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiscordChannel } from '../channel.mjs';

const channelId = '100000000000000001';
const userId = '100000000000000002';
const messageId = '100000000000000003';
const otherChannelId = '100000000000000004';
const replyId = '100000000000000005';
const botId = '100000000000000006';

class Socket extends EventTarget {
  readyState = 1;
  sent = [];
  closed = [];

  send(raw) {
    this.sent.push(JSON.parse(raw));
  }

  inbound(frame) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }

  close(code) {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.closed.push(code);
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
}

function harness(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 42_000 });
  const sockets = [];
  let token = 'bot.token.value';
  const adapter = createDiscordChannel({
    readCredential: () => JSON.stringify({ botToken: token, channelIds: [channelId] }),
    approveDelivery: () => false,
  }, {
    timers: { now: () => Date.now(), random: () => 0, setTimeout, clearTimeout, setInterval, clearInterval },
    openSocket(url) {
      const socket = new Socket();
      sockets.push({ socket, url });
      return socket;
    },
  });
  t.after(() => adapter.close());
  return { adapter, sockets, rotate: () => { token = 'other.token.value'; } };
}

const hello = { op: 10, d: { heartbeat_interval: 2000 } };
const ready = { op: 0, t: 'READY', s: 42, d: { session_id: 'session', resume_gateway_url: 'wss://resume.discord.gg' } };
const message = {
  id: messageId, channel_id: channelId, guild_id: 'guild', type: 19,
  author: { id: userId }, content: 'reply',
  referenced_message: { id: replyId, author: { id: botId }, channel_id: channelId },
};

function inbound(socket, data) {
  socket.inbound({ op: 0, t: 'MESSAGE_CREATE', d: data });
}

test('identifies, filters gateway traffic, preserves reply context, and acknowledges cursors', async t => {
  const { adapter, sockets } = harness(t);
  assert.deepEqual(await adapter.receive({}), { updates: [], problem: true });
  const { socket, url } = sockets[0];
  assert.equal(url, 'wss://gateway.discord.gg/?v=10&encoding=json');
  socket.inbound(hello);
  assert.deepEqual(socket.sent[0], {
    op: 2, d: { token: 'bot.token.value', intents: 37377, properties: { os: process.platform, browser: 'agent gateway', device: 'agent gateway' } },
  });
  socket.inbound(ready);
  inbound(socket, { ...message, channel_id: otherChannelId });
  inbound(socket, { ...message, author: { id: userId, bot: true } });
  inbound(socket, { ...message, webhook_id: 'hook' });
  inbound(socket, { ...message, type: 2 });
  inbound(socket, { ...message, content: '  ' });
  inbound(socket, message);
  inbound(socket, { ...message, guild_id: undefined, channel_id: otherChannelId });
  const at = Number((BigInt(messageId) >> 22n) + 1420070400000n);
  assert.deepEqual(await adapter.receive({}), { problem: false, updates: [
    { cursor: 42_000, message: { chatId: channelId, userId, text: 'reply',
      replyTo: { messageId: replyId, userId: botId }, event: { at, id: messageId, context: messageId } } },
    { cursor: 42_001, message: { chatId: `dm:${otherChannelId}`, userId, text: 'reply',
      event: { at, id: messageId, context: messageId } } },
  ] });
  assert.deepEqual(await adapter.receive({ cursor: 42_001 }), { problem: false, updates: [] });
  assert.equal(sockets.length, 1);
});

test('sends heartbeat and resumes after a missing acknowledgement', async t => {
  const { adapter, sockets } = harness(t);
  await adapter.receive({});
  const first = sockets[0].socket;
  first.inbound(hello);
  first.inbound(ready);
  t.mock.timers.tick(1);
  assert.deepEqual(first.sent[1], { op: 1, d: 42 });
  first.inbound({ op: 11 });
  t.mock.timers.tick(2000);
  assert.deepEqual(first.sent[2], { op: 1, d: 42 });
  t.mock.timers.tick(2000);
  assert.deepEqual(first.closed, [4000]);
  t.mock.timers.tick(1000);
  const { socket, url } = sockets[1];
  assert.equal(url, 'wss://resume.discord.gg/?v=10&encoding=json');
  socket.inbound(hello);
  assert.deepEqual(socket.sent[0], { op: 6, d: { token: 'bot.token.value', session_id: 'session', seq: 42 } });
  socket.inbound({ op: 0, t: 'RESUMED', s: 43 });
  assert.deepEqual(await adapter.receive({}), { updates: [], problem: false });
});

test('falls back to the default gateway for an untrusted resume destination', async t => {
  const { adapter, sockets } = harness(t);
  await adapter.receive({});
  const first = sockets[0].socket;
  first.inbound(hello);
  first.inbound({ ...ready, d: { ...ready.d, resume_gateway_url: 'wss://gateway.discord.gg.invalid' } });
  first.inbound({ op: 7 });
  t.mock.timers.tick(1000);
  assert.equal(sockets[1].url, 'wss://gateway.discord.gg/?v=10&encoding=json');
});

test('clears invalid sessions, spaces identifies and stops on fatal errors', async t => {
  const { adapter, sockets } = harness(t);
  await adapter.receive({});
  const first = sockets[0].socket;
  first.inbound(hello);
  first.inbound(ready);
  first.inbound({ op: 9, d: false });
  t.mock.timers.tick(4999);
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1);
  const second = sockets[1].socket;
  second.inbound(hello);
  assert.equal(second.sent[0].op, 2);
  second.close(4014);
  t.mock.timers.tick(60_000);
  assert.equal(sockets.length, 2);
  assert.deepEqual(await adapter.receive({}), { updates: [], problem: true });
});

test('a changed credential closes the old connection and clears its inbox', async t => {
  const { adapter, sockets, rotate } = harness(t);
  await adapter.receive({});
  const first = sockets[0].socket;
  first.inbound(hello);
  first.inbound(ready);
  inbound(first, message);
  rotate();
  assert.deepEqual(await adapter.receive({}), { updates: [], problem: true });
  assert.deepEqual(first.closed, [undefined]);
  sockets[1].socket.inbound(hello);
  assert.equal(sockets[1].socket.sent[0].d.token, 'other.token.value');
  adapter.close();
  t.mock.timers.tick(30_000);
  assert.equal(sockets.length, 2);
  assert.deepEqual(await adapter.receive({}), { updates: [], problem: true });
});

test('keeps the newest 200 updates and returns at most eight per acknowledgement', async t => {
  const { adapter, sockets } = harness(t);
  await adapter.receive({});
  const first = sockets[0].socket;
  first.inbound(hello);
  first.inbound(ready);
  for (let index = 0; index < 205; index += 1) inbound(first, { ...message, content: String(index) });
  const page = await adapter.receive({});
  assert.deepEqual(page.updates.map(({ cursor, message }) => [cursor, message.text]),
    Array.from({ length: 8 }, (_unused, index) => [42_005 + index, String(5 + index)]));
  const second = await adapter.receive({ cursor: page.updates.at(-1).cursor });
  assert.deepEqual(second.updates.map(({ message }) => message.text), ['13', '14', '15', '16', '17', '18', '19', '20']);
});
