import { createHmac, timingSafeEqual } from 'node:crypto';
import { accountId, messageId, recipientId } from './api.mjs';

const maxBodyBytes = 32 * 1024;
const deliveryStates = new Set(['sent', 'delivered', 'read', 'failed']);
const isStringMatching = (value, pattern) => typeof value === 'string' && pattern.test(value);
const asItems = value => Array.isArray(value) ? value : [];
const timestampMs = value => isStringMatching(value, /^\d{10}$/u) ? Number(value) * 1000 : 0;

function constantTimeEqual(actual, expected) {
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function verifySubscription({ query, verifyToken }) {
  // Bound the provider's query before URL parsing and timing-safe comparison.
  if (typeof query !== 'string' || query.length > 1024) return { status: 400 };
  const params = new URLSearchParams(query);
  const challenge = params.get('hub.challenge');
  const token = Buffer.from(params.get('hub.verify_token') ?? '');
  if (params.get('hub.mode') !== 'subscribe' || !isStringMatching(challenge, /^\d{1,64}$/u)
      || !constantTimeEqual(token, Buffer.from(verifyToken))) return { status: 403 };
  return { status: 200, body: challenge };
}

function isPrivate({ context, group }) {
  return !group && !context?.group_id && !context?.forwarded && !context?.frequently_forwarded;
}

function acceptsMessage(message) {
  const { id, from, timestamp, context, group_id: group } = message ?? {};
  return isStringMatching(id, messageId) && isStringMatching(from, recipientId)
    && timestampMs(timestamp) !== 0 && isPrivate({ context, group });
}

function readText({ message, account }) {
  const text = message.text?.body;
  if (message.type !== 'text' || typeof text !== 'string' || text.length > 512 || !text.trim()) return undefined;
  const repliedId = message.context?.id;
  const replyTo = isStringMatching(repliedId, messageId) ? { messageId: repliedId, userId: account } : undefined;
  return { text, replyTo };
}

function normalizeMessage(message, account) {
  // Group, forwarded and malformed messages cannot act as private-chat replies.
  if (!acceptsMessage(message)) return undefined;
  const at = timestampMs(message.timestamp);
  const peer = { id: message.id, at, chatId: message.from, userId: message.from };
  if (message.type === 'audio' && isStringMatching(message.audio?.id, accountId)) {
    return { ...peer, text: '', voice: { id: message.audio.id, at } };
  }
  // Ignore all other media and invalid text instead of emitting empty chat messages.
  const text = readText({ message, account });
  return text ? { ...peer, ...text } : undefined;
}

function normalizeReceipt(raw) {
  const { id, status, recipient_id: recipient, timestamp } = raw ?? {};
  const at = timestampMs(timestamp);
  // Status entries can be unrelated or incomplete. Accept only recognized receipt vocabulary.
  if (!isStringMatching(id, messageId) || !isStringMatching(recipient, recipientId) || !deliveryStates.has(status) || !at) {
    return undefined;
  }
  return { messageId: id, chatId: recipient, state: status, at };
}

function selectedChanges(payload, account) {
  // Ignore other subscription objects and events addressed to a different account.
  if (payload?.object !== 'whatsapp_business_account') return [];
  return asItems(payload.entry)
    .flatMap(entry => asItems(entry?.changes))
    .filter(change => change?.field === 'messages'
      && change.value?.messaging_product === 'whatsapp'
      && change.value.metadata?.phone_number_id === account)
    .map(change => change.value);
}

function normalizedEvents(payload, account) {
  const changes = selectedChanges(payload, account);
  const messages = changes.flatMap(value => asItems(value.messages))
    .map(message => normalizeMessage(message, account)).filter(Boolean);
  const receipts = changes.flatMap(value => asItems(value.statuses)).map(normalizeReceipt).filter(Boolean);
  // Reject the total batch instead of truncating signed events silently.
  if (messages.length > 50 || receipts.length > 100) return { status: 413 };
  return { status: 200, messages, receipts };
}

function processEvent({ request, config }) {
  const { signature, body } = request;
  if (!isStringMatching(signature, /^sha256=[a-f\d]{64}$/u)) return { status: 403 };
  if (typeof body !== 'string') return { status: 400 };
  // Check encoded and decoded sizes because the endpoint accepts raw bytes over MCP.
  if (body.length > Math.ceil(maxBodyBytes / 3) * 4) return { status: 413 };
  const bytes = Buffer.from(body, 'base64');
  if (bytes.length > maxBodyBytes) return { status: 413 };
  const digest = createHmac('sha256', config.appSecret).update(bytes).digest();
  if (!constantTimeEqual(digest, Buffer.from(signature.slice(7), 'hex'))) return { status: 403 };
  let payload;
  try {
    payload = JSON.parse(bytes.toString('utf8'));
  } catch {
    // An authentic request may still have a malformed payload.
    return { status: 400 };
  }
  return normalizedEvents(payload, config.phoneNumberId);
}

export function webhook({ config, request }) {
  switch (request?.method) {
    case 'GET': return verifySubscription({ query: request.query, verifyToken: config.verifyToken });
    case 'POST': return processEvent({ request, config });
    default: return { status: 403 };
  }
}
