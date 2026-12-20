import { createChannelAdapter } from './adapter.mjs';

const string = { type: 'string', minLength: 1 };
const identifier = { ...string, pattern: '^[1-9][0-9]{0,15}$' };
const peer = {
  type: 'object', properties: { chatId: identifier, userId: identifier },
  required: ['chatId', 'userId'], additionalProperties: false,
};
const attachment = {
  type: 'object',
  properties: {
    name: { ...string, maxLength: 120 },
    mime: { type: 'string', enum: ['application/pdf', 'text/csv', 'image/png'] },
    base64: { ...string, maxLength: 350_000 },
  },
  required: ['name', 'mime', 'base64'], additionalProperties: false,
};

function schema(properties = {}, required = []) {
  return { type: 'object', properties, required, additionalProperties: false };
}

function result(value) {
  return { structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function failure(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

function tool({ name, description, inputSchema, operation, write = false }, { credential, approvedTool }) {
  let writeAvailable = approvedTool === name;
  return {
    name, description, inputSchema,
    argumentNormalization: { schemaInput: true },
    annotations: { readOnlyHint: !write },
    handler: async ({ args, ctx }) => {
      // The host resolves one credential grant per call. The input never supplies a token.
      if (!credential) return failure('A host credential is required.');
      // Only the host can approve this exact write for the child it spawns.
      if (write && !writeAvailable) return failure('Host approval is required for this write.');
      // Consume the grant before awaiting I/O so a concurrent write cannot reuse it.
      if (write) writeAvailable = false;
      try {
        return result(await operation({ ...args, signal: ctx.signal }));
      } catch {
        // A provider or transport error may include credentials or request arguments.
        return failure('The bot request did not complete.');
      }
    },
  };
}

/** Build the private bot MCP tools with credentials and write admission taken only from the host. */
export function createChannelTools({ credential, approvedTool, fetch }) {
  const channel = createChannelAdapter({ credential, fetch });
  const bind = definition => tool(definition, { credential, approvedTool });
  return [
    bind({ name: 'channel_inspect', description: 'Verify the bot account and polling availability.\nUse when: You need to confirm the host credential is a real bot and that long polling can receive updates.\nDon\'t use when: You want to fetch pending messages — use channel_receive instead.\nArguments: None.\nReturns: id and label (the bot\'s username).\nSide effects: None — read-only; contacts the bot API.\nFails when: Returns an error result `A host credential is required.` when no host credential is present, or `The bot request did not complete.` when verification fails (invalid bot, configured webhook, or transport error).\nKeywords: verify bot, account, polling, telegram, check connection\nExample requests: "Check that the Telegram bot is connected.", "Is the bot ready to receive messages?"',
      inputSchema: schema(), operation: channel.inspect }),
    bind({ name: 'channel_receive', description: 'Read private messages from the bot after the optional cursor.\nUse when: You want to poll for new private-chat messages, optionally continuing after a previous cursor.\nDon\'t use when: You want to check that the bot works — use channel_inspect instead. To send a message, use channel_deliver instead.\nArguments: Optional cursor is an integer from 0 to Number.MAX_SAFE_INTEGER - 1; updates at or before it are skipped and it is incremented by one for the API offset.\nReturns: {updates: [...]}, each parsed update with cursor, at, and optional message (peer chatId/userId, text or voice, optional replyTo), sorted by cursor.\nSide effects: Polls the bot API; receiving does not acknowledge beyond the cursor you pass next.\nFails when: Returns an error result `A host credential is required.`, `The bot request did not complete.` when polling fails (including an invalid polling cursor or malformed update batch).\nKeywords: receive messages, poll, new messages, inbox, telegram\nExample requests: "Check for new Telegram messages.", "Fetch any replies from the bot."',
      inputSchema: schema({ cursor: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 } }),
      operation: channel.receive }),
    bind({ name: 'channel_audio', description: 'Download a received voice note.\nUse when: You have the mediaId of a voice note received from the bot and need its audio content.\nDon\'t use when: You want to send a file out — use channel_attach instead.\nArguments: mediaId is a required voice-note identifier string (at most 128 characters).\nReturns: {mime, base64} with the downloaded voice note.\nSide effects: None — read-only; downloads up to the size limit.\nFails when: Returns an error result `A host credential is required.`, or `The bot request did not complete.` when the identifier is invalid, the voice note is unavailable, unsupported or too large, or transport fails.\nKeywords: voice note, audio, download, voice message, telegram\nExample requests: "Download the voice note that was sent.", "Let me hear that voice message."',
      inputSchema: schema({ mediaId: { ...string, maxLength: 128 } }, ['mediaId']), operation: channel.audio }),
    bind({ name: 'channel_deliver', description: 'Send a protected message to the paired private chat.\nUse when: The host has approved this write and you need to send text to the paired private peer.\nDon\'t use when: You need to send a file — use channel_attach instead.\nArguments: peer {chatId, userId} must be the same paired private chat; text is required (non-empty, at most 4096 characters); optional requestReply true asks for a reply prompt.\nReturns: a delivery result with kind delivered and messageId, uncertain, permanent-failure, confirmed-no-effect, or another deliveryFailure disposition.\nSide effects: Sends a protected Telegram message. Requires host approval for this write; approval is consumed on the first call, so a concurrent write cannot reuse it.\nFails when: Returns an error result `A host credential is required.`, `Host approval is required for this write.`, or `The bot request did not complete.`; invalid peer or text is reported as {kind: \'permanent-failure\'}.\nKeywords: send message, telegram, message peer, reply, text\nExample requests: "Send the user a message on Telegram.", "Tell them the task is done."',
      inputSchema: schema({ peer, text: { ...string, maxLength: 4096 }, requestReply: { type: 'boolean' } }, ['peer', 'text']),
      operation: channel.deliver, write: true }),
    bind({ name: 'channel_attach', description: 'Send a protected file to the paired private chat.\nUse when: The host has approved this write and you need to send a supported file (PDF, CSV or PNG) to the paired private peer.\nDon\'t use when: You need to send text only — use channel_deliver instead.\nArguments: peer {chatId, userId} must be the same paired private chat; attachment requires name (up to 120 characters), mime (application/pdf, text/csv or image/png), and base64 content (up to 350000 characters).\nReturns: a delivery result with kind delivered and messageId, uncertain, permanent-failure, confirmed-no-effect, or another deliveryFailure disposition.\nSide effects: Uploads and sends a protected Telegram file. Requires host approval for this write; approval is consumed on the first call.\nFails when: Returns an error result `A host credential is required.`, `Host approval is required for this write.`, or `The bot request did not complete.`; invalid peer or attachment is reported as {kind: \'permanent-failure\'}.\nKeywords: send file, attach, upload document, photo, telegram\nExample requests: "Send them the PDF report on Telegram.", "Attach the CSV to my Telegram chat."',
      inputSchema: schema({ peer, attachment }, ['peer', 'attachment']), operation: channel.attach, write: true }),
  ];
}
