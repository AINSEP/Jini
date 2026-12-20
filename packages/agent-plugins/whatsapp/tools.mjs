import { readCredential } from './api.mjs';
import { createChannel } from './channel.mjs';
import { webhook } from './webhook.mjs';

const string = { type: 'string' };
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const peer = object({ chatId: string, userId: string });
const attachment = object({ name: string, mime: string, base64: string });
const request = { oneOf: [
  object({ method: { const: 'GET' }, query: string }),
  object({ method: { const: 'POST' }, signature: string, body: string }),
] };

async function execute({ args, ctx, session, name, effect, run }) {
  // The caller must mint a scope-specific environment grant after approving the write.
  // A model cannot supply an approval marker in the tool input.
  if (effect === 'write' && !session.consumeApproval(name)) {
    throw new Error('The host must approve this channel write.');
  }
  let config;
  try {
    config = readCredential(session.credential);
  } catch (error) {
    // Preserve a known no-send outcome when a confirmed write lacks valid credentials.
    if (effect === 'write') return { kind: 'permanent-failure' };
    throw error;
  }
  const channel = createChannel({ config, fetch: ctx.fetchImpl });
  return run({ args, signal: ctx.signal, channel, config });
}

function tool(session, { name, description, schema, effect, run }) {
  return {
    name,
    description,
    inputSchema: schema,
    annotations: { readOnlyHint: effect === 'read', destructiveHint: false, openWorldHint: true },
    handler: async ({ args, ctx }) => {
      const value = await execute({ args, ctx, session, name, effect, run });
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
    },
  };
}

export function channelTools(env) {
  let approval = env.JINI_WHATSAPP_APPROVED_TOOL;
  const session = {
    credential: env.JINI_WHATSAPP_CREDENTIAL,
    consumeApproval(name) {
      // A scoped host grant authorizes one write, even if the transport accepts several calls.
      if (approval !== name) return false;
      approval = undefined;
      return true;
    },
  };
  return [
    tool(session, {
      name: 'channel_inspect', description: 'Verify the configured business number.\nUse when: You need to confirm the WhatsApp business number and access token are valid.\nDon\'t use when: You want to send a message or file — use channel_deliver or channel_attach instead.\nArguments: None.\nReturns: {id, label} — the phone number ID and its verified display label.\nSide effects: None — read-only; contacts the provider.\nFails when: Throws `Invalid channel credentials.` when the stored credential JSON is malformed or fails validation, or `Could not verify the business number.` when the provider rejects or cannot confirm the number.\nKeywords: verify number, whatsapp, connection, account, business phone\nExample requests: "Check that my WhatsApp number is connected.", "Is the WhatsApp integration working?"',
      schema: object({}), effect: 'read', run: ({ channel, signal }) => channel.inspect({ signal }),
    }),
    tool(session, {
      name: 'channel_webhook', description: 'Verify and normalize business-channel webhook events.\nUse when: You need to validate a webhook subscription challenge (GET) or verify a signed event delivery and normalize its private messages and receipts (POST).\nDon\'t use when: You want to send a message — use channel_deliver instead. To inspect the number, use channel_inspect instead.\nArguments: request is required and is either {method: "GET", query} for subscription verification or {method: "POST", signature, body} where body is base64-encoded raw bytes.\nReturns: a status and payload — for GET, {status, body?} with the hub challenge; for POST, {status, messages, receipts} with normalized private messages (text or voice) and delivery receipts on success.\nSide effects: None — read-only; it verifies signatures and does not acknowledge or send.\nFails when: Throws `Invalid channel credentials.` for an invalid stored credential; otherwise returns status 400, 403 or 413 for bad query, signature, malformed signed payload, or oversized input or batch.\nKeywords: webhook, verify, incoming messages, whatsapp events, receipts\nExample requests: "Verify this WhatsApp webhook challenge.", "Process the incoming WhatsApp messages."',
      schema: object({ request }), effect: 'read', run: ({ config, args }) => webhook({ config, request: args.request }),
    }),
    tool(session, {
      name: 'channel_deliver', description: 'Send approved text to a private recipient.\nUse when: The host has approved this write and you need to send a text message to a paired private recipient.\nDon\'t use when: You need to send a file or attachment — use channel_attach instead.\nArguments: peer requires chatId and userId (the same recipient ID); text is required (non-empty, at most 4096 characters); optional requestReply boolean and context string are accepted but ignored.\nReturns: {kind: "delivered", messageId, confirmation: "accepted"}, {kind: "confirmed-no-effect"}, {kind: "permanent-failure"}, or {kind: "uncertain"} when delivery cannot be confirmed.\nSide effects: Sends a WhatsApp message and consumes the single-use host approval. Reply only when kind is delivered.\nFails when: Throws `The host must approve this channel write.` without a consumed approval; with an invalid stored credential a confirmed write returns {kind: "permanent-failure"}; invalid peer or text returns {kind: "permanent-failure"}.\nKeywords: send message, whatsapp, text recipient, message peer, reply\nExample requests: "Send a WhatsApp message to the customer.", "Tell them their order shipped."',
      schema: object({ peer, text: string, requestReply: { type: 'boolean' }, context: string }, ['peer', 'text']),
      effect: 'write', run: ({ args, signal, channel }) => channel.deliver({ ...args, signal }),
    }),
    tool(session, {
      name: 'channel_attach', description: 'Send an approved attachment to a private recipient.\nUse when: The host has approved this write and you need to send a supported file (PDF, CSV or PNG) to a paired private recipient.\nDon\'t use when: You need to send text only — use channel_deliver instead.\nArguments: peer requires chatId and userId (the same recipient ID); attachment requires name, mime (application/pdf, text/csv or image/png) and base64 content.\nReturns: {kind: "delivered", messageId, confirmation: "accepted"}, {kind: "confirmed-no-effect"}, {kind: "permanent-failure"}, or {kind: "uncertain"} when delivery cannot be confirmed.\nSide effects: Uploads and sends a WhatsApp file, and consumes the single-use host approval. Reply only when kind is delivered.\nFails when: Throws `The host must approve this channel write.` without a consumed approval; with an invalid stored credential a confirmed write returns {kind: "permanent-failure"}; invalid peer or attachment returns {kind: "permanent-failure"}.\nKeywords: send file, attach, whatsapp document, upload, image\nExample requests: "Send the invoice PDF on WhatsApp.", "Attach the price list to the message."',
      schema: object({ peer, attachment }), effect: 'write',
      run: ({ args, signal, channel }) => channel.attach({ ...args, signal }),
    }),
    tool(session, {
      name: 'channel_audio', description: 'Return a bounded inbound voice note as base64.\nUse when: You have the media ID of an inbound WhatsApp voice note and need its audio content.\nDon\'t use when: You want to send audio or a file — use channel_attach instead.\nArguments: mediaId is a required voice note ID string.\nReturns: {mime, base64} for a supported audio format up to 2 MiB.\nSide effects: None — read-only; downloads from the provider CDN.\nFails when: Throws `Invalid channel credentials.` for an invalid stored credential; `Invalid voice note ID.`; `Unexpected voice note download URL.`; `Could not retrieve the voice note.`; `Invalid voice note metadata.`; `Voice note is unavailable or too large.`; `Voice note exceeds the byte limit.`; `Unsupported voice note format or size.`\nKeywords: voice note, audio, download, whatsapp recording, listen\nExample requests: "Fetch the voice note the customer sent.", "Download that WhatsApp audio message."',
      schema: object({ mediaId: string }), effect: 'read',
      run: ({ args, signal, channel }) => channel.loadAudio({ ...args, signal }),
    }),
  ];
}
