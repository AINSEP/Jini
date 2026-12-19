import assert from 'node:assert/strict';
import test from 'node:test';
import { createChannelAdapter } from '../adapter.mjs';
import { createChannelTools } from '../rpc.mjs';

const credential = '42:fixture_token_only_example';
const base = 'https://api.telegram.org/bot' + credential + '/';
const peer = { chatId: '71', userId: '71' };
const safe = result => Response.json({ ok: true, result });

function host(steps, options = {}) {
  const expected = [...steps];
  const actual = [];
  function expectRequests() {
    assert.deepEqual(actual, steps.map(([method]) => method));
  }
  async function fetch(url, request) {
    const [method, answer] = expected.shift() ?? [];
    actual.push(url.slice(base.length));
    assert.equal(url, base + method);
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    const input = request.body instanceof FormData ? request.body : JSON.parse(request.body);
    return answer(input);
  }
  return {
    channel: createChannelAdapter({ credential, fetch }),
    tools: createChannelTools({ credential, fetch, ...options }),
    expectRequests,
  };
}

const privateText = {
  date: 1_800_000_000,
  chat: { id: 71, type: 'private' },
  from: { id: 71, is_bot: false },
  text: 'approve',
  reply_to_message: { message_id: 52, from: { id: 42 } },
};

test('inspects the bot and verifies that it can poll', async () => {
  const fixture = host([
    ['getMe', input => { assert.deepEqual(input, {}); return safe({ id: 42, is_bot: true, username: 'fixture_bot' }); }],
    ['getWebhookInfo', () => safe({ url: '' })],
  ]);
  assert.deepEqual(await fixture.channel.inspect({}), { id: '42', label: 'fixture_bot' });
  fixture.expectRequests();
});

test('refuses to poll a webhook-configured bot', async () => {
  const fixture = host([
    ['getMe', () => safe({ id: 42, is_bot: true, username: 'fixture_bot' })],
    ['getWebhookInfo', () => safe({ url: 'https://example.test/webhook' })],
  ]);
  await assert.rejects(fixture.channel.inspect({}), /webhook configured/u);
  fixture.expectRequests();
});

test('rejects a user identity before checking for a webhook', async () => {
  const fixture = host([['getMe', () => safe({ id: 42, is_bot: false, username: 'fixture_bot' })]]);
  await assert.rejects(fixture.channel.inspect({}), /valid bot/u);
  fixture.expectRequests();
});

test('polls from the next cursor and delivers ordered private messages, references, and voice notes', async () => {
  const fixture = host([['getUpdates', body => {
    assert.deepEqual(body, { offset: 9, timeout: 8, limit: 50, allowed_updates: ['message'] });
    return safe([
      { update_id: 12, message: { ...privateText, voice: { file_id: 'voice-42' } } },
      { update_id: 9, message: { ...privateText, text: 'stale duplicate' } },
      { update_id: 10, message: { ...privateText, chat: { id: 71, type: 'group' } } },
      { update_id: 8, message: privateText },
      { update_id: 9, message: privateText },
      { update_id: 11, message: { ...privateText, forward_origin: { type: 'user' } } },
    ]);
  }]]);
  const at = 1_800_000_000_000;
  assert.deepEqual(await fixture.channel.receive({ cursor: 8 }), { updates: [
    { cursor: 9, at, message: { ...peer, text: 'approve', replyTo: { messageId: '52', userId: '42' } } },
    { cursor: 10, at, message: undefined },
    { cursor: 11, at, message: undefined },
    { cursor: 12, at, message: { ...peer, text: '', voice: { id: 'voice-42', at } } },
  ] });
  fixture.expectRequests();
});

test('rejects malformed cursors, oversized batches, and a polling conflict', async () => {
  const fixture = host([
    ['getUpdates', () => safe([{ update_id: 0 }])],
    ['getUpdates', () => safe(Array.from({ length: 51 }, () => ({ update_id: 1 })))],
    ['getUpdates', () => new Response(null, { status: 409 })],
  ]);
  await assert.rejects(fixture.channel.receive({ cursor: Number.MAX_SAFE_INTEGER }), /Invalid polling cursor/u);
  await assert.rejects(fixture.channel.receive({}), /invalid update cursor/u);
  await assert.rejects(fixture.channel.receive({}), /invalid update batch/u);
  await assert.rejects(fixture.channel.receive({}), /already being polled/u);
  fixture.expectRequests();
});

test('sends protected text and correlates the receipt with the paired chat', async () => {
  const receipt = { chat: { id: 71 }, message_id: 34 };
  const fixture = host([
    ['sendMessage', input => {
      assert.deepEqual(input, {
        chat_id: '71', text: 'Review this', protect_content: true,
        reply_markup: { force_reply: true, input_field_placeholder: 'approve or reject' },
      });
      return safe(receipt);
    }],
    ['sendMessage', () => safe({ ...receipt, chat: { id: 70 } })],
  ]);
  assert.deepEqual(await fixture.channel.deliver({ peer, text: 'Review this', requestReply: true }),
    { kind: 'delivered', messageId: '34' });
  assert.deepEqual(await fixture.channel.deliver({ peer, text: 'Second' }), { kind: 'uncertain' });
  assert.deepEqual(await fixture.channel.deliver({ peer: { ...peer, userId: '72' }, text: 'Third' }), { kind: 'permanent-failure' });
  fixture.expectRequests();
});

test('distinguishes rate limits, permanent failures, and uncertain deliveries', async () => {
  const fixture = host([
    ['sendMessage', () => new Response(null, { status: 429 })],
    ['sendMessage', () => new Response(null, { status: 403 })],
    ['sendMessage', () => new Response(null, { status: 503 })],
    ['sendMessage', () => Response.json({ ok: false })],
    ['sendMessage', () => { throw new Error(credential); }],
  ]);
  for (const kind of ['confirmed-no-effect', 'permanent-failure', 'uncertain', 'uncertain', 'uncertain']) {
    assert.deepEqual(await fixture.channel.deliver({ peer, text: 'Ping' }), { kind });
  }
  fixture.expectRequests();
});

for (const [mime, name, field, method] of [
  ['image/png', 'graph.png', 'photo', 'sendPhoto'],
  ['text/csv', 'table.csv', 'document', 'sendDocument'],
  ['application/pdf', 'report.pdf', 'document', 'sendDocument'],
]) {
  test(`sends ${mime} as a protected ${field}`, async () => {
    const fixture = host([[method, async form => {
      assert.deepEqual([...form.keys()], ['chat_id', 'protect_content', field]);
      assert.equal(form.get('chat_id'), '71');
      assert.equal(form.get('protect_content'), 'true');
      const file = form.get(field);
      assert.equal(file.name, name);
      assert.equal(file.type, mime);
      assert.equal(await file.text(), 'test');
      return safe({ chat: { id: 71 }, message_id: 44 });
    }]]);
    assert.deepEqual(await fixture.channel.attach({ peer, attachment: { name, mime, base64: 'dGVzdA==' } }),
      { kind: 'delivered', messageId: '44' });
    fixture.expectRequests();
  });
}

test('rejects unsafe attachment metadata and invalid base64 before requesting the provider', async () => {
  const fixture = host([]);
  const good = { name: 'note.pdf', mime: 'application/pdf', base64: 'dGVzdA==' };
  for (const changes of [{ name: '../note.pdf' }, { mime: 'text/html' }, { base64: 'A' }, { base64: 'a'.repeat(350_001) }]) {
    assert.deepEqual(await fixture.channel.attach({ peer, attachment: { ...good, ...changes } }), { kind: 'permanent-failure' });
  }
  fixture.expectRequests();
});

test('retrieves a voice note by its media identifier and encodes the downloaded bytes', async () => {
  const requests = [];
  const channel = createChannelAdapter({ credential, fetch: async (url, init) => {
    requests.push([url, init.redirect]);
    if (url === base + 'getFile') {
      assert.deepEqual(JSON.parse(init.body), { file_id: 'voice-42' });
      return safe({ file_path: 'voice/42.oga', file_size: 5 });
    }
    return new Response('audio');
  } });
  assert.deepEqual(await channel.audio({ mediaId: 'voice-42' }), { mime: 'audio/ogg', base64: 'YXVkaW8=' });
  assert.deepEqual(requests, [
    [base + 'getFile', 'error'],
    ['https://api.telegram.org/file/bot' + credential + '/voice/42.oga', 'error'],
  ]);
});

test('rejects unsafe voice metadata before acting on its download path', async () => {
  const fixture = host([
    ['getFile', () => safe({ file_path: '../untrusted.oga' })],
    ['getFile', () => safe({ file_path: 'voice/file.oga', file_size: 2 * 1024 * 1024 + 1 })],
    ['getFile', () => safe({ file_path: 'file.exe' })],
  ]);
  await assert.rejects(fixture.channel.audio({ mediaId: 'not/a/file/id' }), /Invalid voice note identifier/u);
  await assert.rejects(fixture.channel.audio({ mediaId: 'voice' }), /unsupported path/u);
  await assert.rejects(fixture.channel.audio({ mediaId: 'voice' }), /unsupported format or size/u);
  await assert.rejects(fixture.channel.audio({ mediaId: 'voice' }), /unsupported format or size/u);
  fixture.expectRequests();
});

test('limits voice data even when the download omits the content length', async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  const channel = createChannelAdapter({ credential, fetch: async url =>
    url === base + 'getFile' ? safe({ file_path: 'sample.ogg' }) : new Response(stream),
  });
  await assert.rejects(channel.audio({ mediaId: 'voice' }), /too large/u);
  assert.equal(cancelled, true);
});

test('MCP takes credentials from the host, rejects unapproved writes, and consumes approval once', async () => {
  const missing = host([], { credential: undefined });
  const missingInspect = missing.tools.find(tool => tool.name === 'channel_inspect');
  assert.equal(Object.hasOwn(missingInspect.inputSchema.properties, 'credential'), false);
  assert.deepEqual(await missingInspect.handler({ args: { credential }, ctx: {} }), {
    isError: true, content: [{ type: 'text', text: 'A host credential is required.' }],
  });
  missing.expectRequests();

  const fixture = host([['sendMessage', () => safe({ chat: { id: 71 }, message_id: 50 })]],
    { approvedTool: 'channel_deliver' });
  const input = { args: { peer, text: 'approved' }, ctx: {} };
  const send = fixture.tools.find(tool => tool.name === 'channel_deliver');
  const attach = fixture.tools.find(tool => tool.name === 'channel_attach');
  assert.equal(send.annotations.readOnlyHint, false);
  const refusal = { isError: true, content: [{ type: 'text', text: 'Host approval is required for this write.' }] };
  assert.deepEqual(await attach.handler(input), refusal);
  const [approved, replayed] = await Promise.all([send.handler(input), send.handler(input)]);
  assert.deepEqual(approved.structuredContent, { kind: 'delivered', messageId: '50' });
  assert.deepEqual(replayed, refusal);
  fixture.expectRequests();
});
