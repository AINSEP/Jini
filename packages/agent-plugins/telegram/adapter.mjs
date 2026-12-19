import { loadAudio } from './audio.mjs';
import { deliveryFailure, requestBot } from './protocol.mjs';
import { parseUpdates, providerId } from './updates.mjs';

const outputFormats = new Map([
  ['application/pdf', 'document'], ['text/csv', 'document'], ['image/png', 'photo'],
]);
const chatIdPattern = /^[1-9]\d{0,15}$/u;
const safeFilename = /^[^/\\\x00-\x1f]{1,120}$/u;
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/u;

function attachBody(chatId, { name, mime, base64 } = {}) {
  const field = outputFormats.get(mime);
  // Restrict uploads to small, supported files with a safe provider-facing filename.
  if (!field || typeof name !== 'string' || !safeFilename.test(name)) return undefined;
  if (typeof base64 !== 'string' || base64.length > 350_000 || !base64Pattern.test(base64)) return undefined;
  const bytes = Buffer.from(base64, 'base64');
  // An invalid final base64 quantum must not silently truncate a sent file.
  if (bytes.toString('base64').replace(/=+$/u, '') !== base64.replace(/=+$/u, '')) return undefined;
  const body = new FormData();
  body.set('chat_id', chatId);
  body.set('protect_content', 'true');
  body.set(field, new Blob([bytes], { type: mime }), name);
  return { body, method: field === 'photo' ? 'sendPhoto' : 'sendDocument' };
}

function validPeer(peer) {
  // A recipient must be the same private user and chat captured during pairing.
  return typeof peer?.chatId === 'string' && chatIdPattern.test(peer.chatId) && peer.chatId === peer.userId;
}

async function sendWithReceipt(call, { input, chatId }) {
  try {
    const receipt = await call(input);
    const messageId = providerId(receipt?.message_id);
    // A response for another chat cannot be accepted as this send's receipt.
    if (!messageId || providerId(receipt?.chat?.id) !== chatId) return { kind: 'uncertain' };
    return { kind: 'delivered', messageId };
  } catch (error) {
    return deliveryFailure(error);
  }
}

async function inspect(call, signal) {
  const bot = await call({ method: 'getMe', signal });
  const id = providerId(bot?.id);
  const label = bot?.username;
  // Verify the credential identifies a real bot before polling or presenting its label.
  if (!id || bot.is_bot !== true || typeof label !== 'string' || !/^[a-z0-9_]{5,32}$/iu.test(label)) {
    throw new Error('The credential did not identify a valid bot.');
  }
  const webhook = await call({ method: 'getWebhookInfo', signal });
  // A webhook and long polling cannot receive updates for the same bot.
  if (webhook?.url !== '') throw new Error('This bot has a webhook configured. Use a dedicated polling bot.');
  return { id, label };
}

async function receive(call, { cursor, signal }) {
  // A maximum safe integer cannot be incremented into a safe next offset.
  if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0 || cursor === Number.MAX_SAFE_INTEGER)) {
    throw new Error('Invalid polling cursor.');
  }
  const result = await call({
    method: 'getUpdates', signal, timeoutMs: 13_000,
    body: { offset: cursor === undefined ? undefined : cursor + 1, timeout: 8, limit: 50, allowed_updates: ['message'] },
  });
  return { updates: parseUpdates(result, cursor) };
}

function deliver(call, { peer, text, requestReply, signal }) {
  // The upstream length limit and pairing rule must hold on direct adapter calls too.
  if (!validPeer(peer) || typeof text !== 'string' || !text.trim() || text.length > 4096) return { kind: 'permanent-failure' };
  const input = {
    method: 'sendMessage', signal,
    body: {
      chat_id: peer.chatId, text, protect_content: true,
      reply_markup: requestReply ? { force_reply: true, input_field_placeholder: 'approve or reject' } : undefined,
    },
  };
  return sendWithReceipt(call, { input, chatId: peer.chatId });
}

function attach(call, { peer, attachment, signal }) {
  // Fail before preparing a multipart body for an unpaired address.
  if (!validPeer(peer)) return { kind: 'permanent-failure' };
  const request = attachBody(peer.chatId, attachment);
  // Invalid files are a permanent input error, so callers should not retry.
  if (!request) return { kind: 'permanent-failure' };
  return sendWithReceipt(call, { input: { ...request, timeoutMs: 20_000, signal }, chatId: peer.chatId });
}

/** Bind the host-owned credential and network port for one MCP session. */
export function createChannelAdapter({ credential, fetch }) {
  const call = input => requestBot({ ...input, credential, fetch });
  return {
    inspect: ({ signal }) => inspect(call, signal),
    receive: input => receive(call, input),
    deliver: input => deliver(call, input),
    attach: input => attach(call, input),
    audio: input => loadAudio({ ...input, credential, fetch, call }),
  };
}
