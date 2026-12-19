import { emailCredential } from './credential.mjs';
import { readEmailInbox, validCursor, withInbox } from './inbox.mjs';
import { deliverEmail, verifyEmailSmtp } from './smtp.mjs';

function tool(name, description, properties, required, handler, readOnlyHint = true) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint, openWorldHint: true },
    argumentNormalization: { schemaInput: true },
    handler,
  };
}

function scopedCredential(env, scope) {
  // The host supplies this per-call vault grant out of band. Model arguments cannot unlock writes.
  return emailCredential(scope === 'write' ? env.EMAIL_APPROVED_SEND_CREDENTIAL : env.EMAIL_INBOX_CREDENTIAL);
}

function verifyAccount({ env, drivers }) {
  return async ({ ctx }) => {
    const config = scopedCredential(env, 'read');
    const input = { ...drivers, config, signal: ctx.signal };
    try {
      await Promise.all([withInbox(input, () => undefined), verifyEmailSmtp(input)]);
    } catch {
      // Connection errors can contain credentials or remote addresses.
      throw new Error('Could not verify the inbox and outbound mail login.');
    }
    return { id: config.address, label: config.address };
  };
}

function receiveMessages({ env, drivers, now }) {
  return async ({ args, ctx }) => {
    const config = scopedCredential(env, 'read');
    if (!validCursor(args.cursor)) throw new Error('Invalid inbox checkpoint.');
    try {
      return await withInbox({ ...drivers, config, signal: ctx.signal }, (client, deadline) =>
        readEmailInbox({ client, deadline, config, cursor: args.cursor, parseMime: drivers.parseMime, now: now() }));
    } catch {
      // Report a failed poll without advancing the caller's checkpoint.
      return { updates: [], checkpoint: args.cursor, problem: true };
    }
  };
}

function sendMessage({ env, drivers }) {
  let consumed = false;
  return async ({ args, ctx }) => {
    if (consumed) throw new Error('An approved email delivery grant can only be used once.');
    const config = scopedCredential(env, 'write');
    // Consume before crossing an async boundary, including concurrent MCP requests.
    consumed = true;
    return deliverEmail({ ...drivers, config, peer: args.peer, text: args.text, context: args.context, signal: ctx.signal });
  };
}

export function createEmailTools({ env, drivers, now = Date.now }) {
  const cursor = { type: 'string', pattern: '^\\d{1,20}:\\d{1,10}$' };
  const peer = {
    type: 'object',
    properties: { chatId: { type: 'string', maxLength: 128 }, userId: { type: 'string', maxLength: 128 } },
    required: ['chatId', 'userId'],
    additionalProperties: false,
  };
  return [
    tool('channel_inspect', 'Verify the configured inbox and outgoing mail account.', {}, [], verifyAccount({ env, drivers })),
    tool('channel_receive', 'Read recent authenticated inbox messages.', { cursor }, [], receiveMessages({ env, drivers, now })),
    tool('channel_deliver', 'Send approved text or reply within an email thread.', {
      peer, text: { type: 'string', minLength: 1, maxLength: 1800 }, context: { type: 'string', maxLength: 1024 },
      requestReply: { type: 'boolean' },
    }, ['peer', 'text'], sendMessage({ env, drivers }), false),
  ];
}

function asMcpTool(tool) {
  return {
    ...tool,
    async handler(request) {
      const value = await tool.handler(request);
      const structuredContent = JSON.parse(JSON.stringify(value));
      return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
    },
  };
}

export async function createEmailServer(required, options = {}) {
  // Only the host can select the runtime used by a detached connector archive.
  const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
  if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
  const { createMcpToolServer } = await import(moduleUrl);
  return createMcpToolServer({
    name: 'email',
    version: '1.0.0',
    resolveBaseUrl: () => 'http://localhost',
    tools: createEmailTools(required).map(asMcpTool),
  }, { ...options, resultPaging: false });
}
