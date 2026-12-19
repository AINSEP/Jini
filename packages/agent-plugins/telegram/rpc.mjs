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
    bind({ name: 'channel_inspect', description: 'Verify the bot account and polling availability.',
      inputSchema: schema(), operation: channel.inspect }),
    bind({ name: 'channel_receive', description: 'Read private messages from the bot after the optional cursor.',
      inputSchema: schema({ cursor: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 } }),
      operation: channel.receive }),
    bind({ name: 'channel_audio', description: 'Download a received voice note.',
      inputSchema: schema({ mediaId: { ...string, maxLength: 128 } }, ['mediaId']), operation: channel.audio }),
    bind({ name: 'channel_deliver', description: 'Send a protected message to the paired private chat.',
      inputSchema: schema({ peer, text: { ...string, maxLength: 4096 }, requestReply: { type: 'boolean' } }, ['peer', 'text']),
      operation: channel.deliver, write: true }),
    bind({ name: 'channel_attach', description: 'Send a protected file to the paired private chat.',
      inputSchema: schema({ peer, attachment }, ['peer', 'attachment']), operation: channel.attach, write: true }),
  ];
}
