import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiscordChannel } from '../channel.mjs';

const channelId = '100000000000000001';
const userId = '100000000000000002';
const messageId = '100000000000000003';
const otherChannelId = '100000000000000004';
const credential = JSON.stringify({ botToken: 'bot.token.value', channelIds: [channelId] });
const input = { peer: { chatId: channelId, userId }, text: 'hello @everyone', context: messageId };

function setup({ readCredential = () => credential, approveDelivery = () => true, status = 200, data, error } = {}) {
  const calls = [];
  const adapter = createDiscordChannel({ readCredential, approveDelivery }, {
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (error) throw error;
      return Response.json(data ?? { id: messageId, channel_id: channelId }, { status });
    },
  });
  return { adapter, calls };
}

test('verifies the connected bot through the scoped host credential', async () => {
  const { adapter, calls } = setup({ data: { id: userId, bot: true, username: 'assistant' } });
  assert.deepEqual(await adapter.inspect({}), { id: userId, label: 'assistant' });
  assert.equal(calls[0].url, 'https://discord.com/api/v10/users/@me');
  assert.equal(calls[0].options.headers.authorization, 'Bot bot.token.value');
  assert.equal(calls[0].options.redirect, 'error');
});

test('rejects accounts without a verified bot identity', async () => {
  const { adapter } = setup({ data: { id: userId, bot: false, username: 'person' } });
  await assert.rejects(adapter.inspect({}), { message: 'The provider could not verify the bot.' });
});

test('rejects malformed credentials before requests', async () => {
  for (const raw of ['{invalid', JSON.stringify({ botToken: 'bad', channelIds: [] }),
    JSON.stringify({ botToken: 'bot.token.value', channelIds: ['bad'] })]) {
    const { adapter, calls } = setup({ readCredential: () => raw });
    await assert.rejects(adapter.inspect({}));
    assert.deepEqual(await adapter.deliver(input), { kind: 'permanent-failure' });
    assert.deepEqual(calls, []);
  }
});

test('sends an approved reply with mentions disabled and verifies receipt channel', async () => {
  const approved = [];
  const { adapter, calls } = setup({ approveDelivery: value => { approved.push(value); return true; } });
  assert.deepEqual(await adapter.deliver(input), { kind: 'delivered', messageId, confirmation: 'accepted' });
  assert.deepEqual(approved, [input]);
  assert.equal(calls[0].url, `https://discord.com/api/v10/channels/${channelId}/messages`);
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    content: 'hello @everyone', allowed_mentions: { parse: [], replied_user: false }, flags: 4,
    message_reference: { message_id: messageId, channel_id: channelId, fail_if_not_exists: true },
  });
});

test('approval refusal or an aborted approval does not send anything', async () => {
  const denied = setup({ approveDelivery: () => false });
  assert.deepEqual(await denied.adapter.deliver(input), { kind: 'permanent-failure' });
  assert.deepEqual(denied.calls, []);
  const controller = new AbortController();
  const revoked = setup({ approveDelivery: () => { controller.abort(); return true; } });
  assert.deepEqual(await revoked.adapter.deliver(input, controller.signal), { kind: 'permanent-failure' });
  assert.deepEqual(revoked.calls, []);
});

test('unconfigured server channels, invalid reply IDs, and oversized text never send', async () => {
  const { adapter, calls } = setup();
  assert.deepEqual(await adapter.deliver({ ...input, peer: { chatId: otherChannelId, userId } }), { kind: 'permanent-failure' });
  assert.deepEqual(await adapter.deliver({ ...input, context: '..' }), { kind: 'permanent-failure' });
  assert.deepEqual(await adapter.deliver({ ...input, text: 'x'.repeat(1801) }), { kind: 'permanent-failure' });
  assert.deepEqual(calls, []);
});

test('permits approved direct messages without adding a reply reference', async () => {
  const { adapter, calls } = setup({ data: { id: messageId, channel_id: otherChannelId } });
  const result = await adapter.deliver({ peer: { chatId: `dm:${otherChannelId}`, userId }, text: 'direct' });
  assert.deepEqual(result, { kind: 'delivered', messageId, confirmation: 'accepted' });
  assert.equal(calls[0].url, `https://discord.com/api/v10/channels/${otherChannelId}/messages`);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    content: 'direct', allowed_mentions: { parse: [], replied_user: false }, flags: 4,
  });
});

test('classifies rejections and preserves uncertainty after failed or misaddressed receipts', async () => {
  assert.deepEqual(await setup({ status: 429 }).adapter.deliver(input), { kind: 'confirmed-no-effect' });
  assert.deepEqual(await setup({ status: 403 }).adapter.deliver(input), { kind: 'permanent-failure' });
  assert.deepEqual(await setup({ status: 503 }).adapter.deliver(input), { kind: 'uncertain' });
  assert.deepEqual(await setup({ data: { id: messageId, channel_id: otherChannelId } }).adapter.deliver(input), { kind: 'uncertain' });
  assert.deepEqual(await setup({ error: new Error('connection reset') }).adapter.deliver(input), { kind: 'uncertain', errorClass: 'Error' });
  const unreadable = { get name() { throw new Error('unavailable'); } };
  assert.deepEqual(await setup({ error: unreadable }).adapter.deliver(input), { kind: 'uncertain', errorClass: 'Error' });
  assert.deepEqual(await setup({ error: new TypeError('connection reset') }).adapter.deliver(input), { kind: 'uncertain', errorClass: 'TypeError' });
});

test('a caller cannot change the message or destination while approval is pending', async () => {
  let allow;
  let requestApproval;
  const waiting = new Promise(resolve => { requestApproval = resolve; });
  const { adapter, calls } = setup({
    approveDelivery: value => {
      requestApproval(value);
      return new Promise(resolve => { allow = resolve; });
    },
  });
  const mutable = { ...input, peer: { ...input.peer } };
  const outcome = adapter.deliver(mutable);
  assert.deepEqual(await waiting, input);
  mutable.text = 'a different message';
  mutable.peer.chatId = `dm:${otherChannelId}`;
  allow(true);
  assert.deepEqual(await outcome, { kind: 'delivered', messageId, confirmation: 'accepted' });
  assert.equal(calls[0].url, `https://discord.com/api/v10/channels/${channelId}/messages`);
  assert.equal(JSON.parse(calls[0].options.body).content, input.text);
});
