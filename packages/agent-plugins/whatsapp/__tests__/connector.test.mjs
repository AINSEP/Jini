import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createChannel } from '../channel.mjs';
import { webhook } from '../webhook.mjs';

const config = {
  phoneNumberId: '2468',
  accessToken: 'test-access-token-seeded',
  appSecret: 'a'.repeat(32),
  verifyToken: 'b'.repeat(32),
};
const peer = { chatId: '15555550100', userId: '15555550100' };
const receipt = { kind: 'delivered', messageId: 'wamid.sent', confirmation: 'accepted' };
const accepted = () => Response.json({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.sent' }] });
const call = (responses) => {
  const seen = [];
  const channel = createChannel({ config, fetch: async (url, options) => {
    seen.push({ url: String(url), options });
    return responses.shift();
  } });
  return { channel, seen };
};

test('inspects the expected business account using a bearer without following redirects', async () => {
  const { channel, seen } = call([Response.json({ id: config.phoneNumberId, display_phone_number: '+1 555 555 0100' })]);
  assert.deepEqual(await channel.inspect(), { id: '2468', label: '+1 555 555 0100' });
  assert.equal(seen[0].url, 'https://graph.facebook.com/v27.0/2468?fields=display_phone_number');
  assert.equal(seen[0].options.headers.authorization, 'Bearer ' + config.accessToken);
  assert.equal(seen[0].options.redirect, 'error');
});

test('sends a private message with previews disabled and refuses mismatched recipients', async () => {
  const { channel, seen } = call([accepted()]);
  assert.deepEqual(await channel.deliver({ peer: { ...peer, userId: '9999' }, text: 'hello' }), { kind: 'permanent-failure' });
  assert.deepEqual(await channel.deliver({ peer, text: 'hello' }), receipt);
  assert.equal(seen.length, 1);
  assert.deepEqual(JSON.parse(seen[0].options.body), {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: peer.chatId,
    type: 'text', text: { preview_url: false, body: 'hello' },
  });
});

test('distinguishes throttling, permanent rejection, and uncertain delivery', async () => {
  const statuses = [429, 403, 500].map(status => new Response(null, { status }));
  const { channel } = call([...statuses, Response.json({ messages: [{ id: 'unexpected' }] })]);
  for (const kind of ['confirmed-no-effect', 'permanent-failure', 'uncertain', 'uncertain']) {
    assert.deepEqual(await channel.deliver({ peer, text: 'hello' }), { kind });
  }
});

test('uploads CSV as plain text and sends the uploaded ID as a document', async () => {
  const { channel, seen } = call([Response.json({ id: '3579' }), accepted()]);
  const attachment = { name: 'report.csv', mime: 'text/csv', base64: 'YSxiCg==' };
  assert.deepEqual(await channel.attach({ peer, attachment }), receipt);
  assert.equal(seen[0].url, 'https://graph.facebook.com/v27.0/2468/media');
  assert.equal(seen[0].options.body.get('type'), 'text/plain');
  assert.equal(await seen[0].options.body.get('file').text(), 'a,b\n');
  assert.deepEqual(JSON.parse(seen[1].options.body).document, { id: '3579', filename: 'report.csv' });
});

test('sends PNG as an image and refuses non-allowlisted files before upload', async () => {
  const { channel, seen } = call([Response.json({ id: '3579' }), accepted()]);
  const attachment = { name: 'sample.png', mime: 'image/png', base64: 'AQID' };
  assert.deepEqual(await channel.attach({ peer, attachment: { ...attachment, name: '../escape.png' } }), { kind: 'permanent-failure' });
  assert.deepEqual(await channel.attach({ peer, attachment }), receipt);
  assert.equal(seen.length, 2);
  assert.deepEqual(JSON.parse(seen[1].options.body).image, { id: '3579', caption: 'sample.png' });
});

test('loads voice media from the provider CDN and refuses an unexpected download URL', async () => {
  const url = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?id=3579';
  const metadata = source => Response.json({ url: source, mime_type: 'audio/ogg; codecs=opus', file_size: 3, id: '3579' });
  const { channel, seen } = call([metadata('https://other.example/file'), metadata(url), new Response(Uint8Array.of(1, 2, 3))]);
  await assert.rejects(() => channel.loadAudio({ mediaId: '3579' }), /download URL/);
  assert.equal(seen.length, 1);
  assert.deepEqual(await channel.loadAudio({ mediaId: '3579' }), { mime: 'audio/ogg', base64: 'AQID' });
  assert.equal(seen[2].url, url);
  assert.equal(seen[2].options.headers.authorization, 'Bearer ' + config.accessToken);
});

function signed(text) {
  const bytes = Buffer.from(text);
  return { method: 'POST', body: bytes.toString('base64'), signature: 'sha256=' + createHmac('sha256', config.appSecret).update(bytes).digest('hex') };
}

const inbound = { id: 'wamid.in', from: peer.chatId, timestamp: '1795000000' };
const message = { ...inbound, type: 'text', text: { body: 'hello' }, context: { id: 'wamid.sent' } };
function callback({ messages, statuses, phoneNumberId = config.phoneNumberId }) {
  return { field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: phoneNumberId }, messages, statuses } };
}
function event(changes) {
  return signed(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes }] }));
}

test('authenticates subscription verification, rejecting a mismatched secret', () => {
  const query = '?hub.mode=subscribe&hub.challenge=42&hub.verify_token=';
  assert.deepEqual(webhook({ config, request: { method: 'GET', query: query + config.verifyToken } }), { status: 200, body: '42' });
  assert.deepEqual(webhook({ config, request: { method: 'GET', query: query + 'x'.repeat(32) } }), { status: 403 });
});

test('normalizes signed replies, voice notes and delivery receipts for the configured number only', () => {
  const voice = { ...inbound, id: 'wamid.voice', type: 'audio', audio: { id: '3579' } };
  const forwarded = { ...message, context: { forwarded: true } };
  const grouped = { ...message, group_id: 'group' };
  const status = { id: 'wamid.sent', recipient_id: peer.chatId, status: 'read', timestamp: '1795000001' };
  const request = event([
    callback({ messages: [message], phoneNumberId: '9999' }),
    callback({ messages: [message, voice, forwarded, grouped], statuses: [status, { ...status, status: 'other' }] }),
  ]);
  const at = 1_795_000_000_000;
  assert.deepEqual(webhook({ config, request }), {
    status: 200,
    messages: [
      { ...peer, at, id: 'wamid.in', text: 'hello', replyTo: { messageId: 'wamid.sent', userId: '2468' } },
      { ...peer, at, id: 'wamid.voice', text: '', voice: { id: '3579', at } },
    ],
    receipts: [{ messageId: 'wamid.sent', chatId: peer.chatId, state: 'read', at: at + 1000 }],
  });
});

test('rejects tampering, signed malformed JSON, and oversized message batches', () => {
  const request = event([callback({ messages: [message] })]);
  assert.deepEqual(webhook({ config, request: { ...request, body: Buffer.from('{}').toString('base64') } }), { status: 403 });
  assert.deepEqual(webhook({ config, request: signed('{') }), { status: 400 });
  assert.deepEqual(webhook({ config, request: event([callback({ messages: Array(51).fill(message) })]) }), { status: 413 });
});

test('tool descriptors hide credentials and require a matching host grant for writes', async () => {
  const { channelTools } = await import('../tools.mjs');
  const env = { JINI_WHATSAPP_CREDENTIAL: JSON.stringify(config), JINI_WHATSAPP_APPROVED_TOOL: 'channel_attach' };
  let sends = 0;
  const ctx = { fetchImpl: async () => { sends += 1; return accepted(); } };
  const deliver = channelTools(env).find(tool => tool.name === 'channel_deliver');
  assert.equal(deliver.annotations.readOnlyHint, false);
  assert.deepEqual(Object.keys(deliver.inputSchema.properties), ['peer', 'text', 'requestReply', 'context']);
  const args = { peer, text: 'hello' };
  await assert.rejects(() => deliver.handler({ args, ctx }), /host must approve/);
  assert.equal(sends, 0);
  const approved = channelTools({ ...env, JINI_WHATSAPP_APPROVED_TOOL: 'channel_deliver' })
    .find(tool => tool.name === 'channel_deliver');
  const result = await approved.handler({ args, ctx });
  await assert.rejects(() => approved.handler({ args, ctx }), /host must approve/);
  assert.equal(sends, 1);
  assert.deepEqual(result.structuredContent, receipt);
  assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(receipt) }]);
});

test('counts streamed voice bytes even when the CDN omits the size', async () => {
  const url = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/';
  const metadata = Response.json({ url, mime_type: 'audio/ogg', file_size: 3, id: '3579' });
  let canceled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
    cancel() { canceled = true; },
  });
  const { channel, seen } = call([metadata, new Response(stream)]);
  await assert.rejects(() => channel.loadAudio({ mediaId: '3579' }), /exceeds the byte limit/);
  assert.equal(canceled, true);
  assert.equal(seen.length, 2);
});

test('rejects an oversized signed HTTP body before parsing it', () => {
  const request = signed(' '.repeat(32 * 1024 + 1));
  assert.deepEqual(webhook({ config, request }), { status: 413 });
});

test('omits provider response contents from malformed voice metadata errors', async () => {
  const { channel } = call([new Response('url=https://lookaside.fbsbx.com/whatsapp_business/attachments/?token=test-secret')]);
  await assert.rejects(() => channel.loadAudio({ mediaId: '3579' }), { message: 'Invalid voice note metadata.' });
});

test('reports a transport error class without exposing exception text', async () => {
  const channel = createChannel({ config, fetch: async () => { throw new DOMException('request failed', 'TimeoutError'); } });
  assert.deepEqual(await channel.deliver({ peer, text: 'hello' }), { kind: 'uncertain', errorClass: 'TimeoutError' });
});

test('reports the class of a send failure without its text', async () => {
  const channel = createChannel({ config, fetch: async () => { throw new TypeError('connection reset'); } });
  assert.deepEqual(await channel.deliver({ peer, text: 'hello' }), { kind: 'uncertain', errorClass: 'TypeError' });
});
