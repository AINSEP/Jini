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
      name: 'channel_inspect', description: 'Verify the configured business number.',
      schema: object({}), effect: 'read', run: ({ channel, signal }) => channel.inspect({ signal }),
    }),
    tool(session, {
      name: 'channel_webhook', description: 'Verify and normalize business-channel webhook events.',
      schema: object({ request }), effect: 'read', run: ({ config, args }) => webhook({ config, request: args.request }),
    }),
    tool(session, {
      name: 'channel_deliver', description: 'Send approved text to a private recipient.',
      schema: object({ peer, text: string, requestReply: { type: 'boolean' }, context: string }, ['peer', 'text']),
      effect: 'write', run: ({ args, signal, channel }) => channel.deliver({ ...args, signal }),
    }),
    tool(session, {
      name: 'channel_attach', description: 'Send an approved attachment to a private recipient.',
      schema: object({ peer, attachment }), effect: 'write',
      run: ({ args, signal, channel }) => channel.attach({ ...args, signal }),
    }),
    tool(session, {
      name: 'channel_audio', description: 'Return a bounded inbound voice note as base64.',
      schema: object({ mediaId: string }), effect: 'read',
      run: ({ args, signal, channel }) => channel.loadAudio({ ...args, signal }),
    }),
  ];
}
