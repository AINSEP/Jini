// Resolve the MCP runtime installed by the host, including detached plugin archives.
const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
const { createMcpToolServer } = await import(moduleUrl);

const identifier = { type: 'string', minLength: 1, maxLength: 128 };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

function tool(name, description, inputSchema, readOnlyHint, operation) {
  return {
    name, description, inputSchema, annotations: { readOnlyHint },
    async handler({ args, ctx }) {
      const result = await operation(args, ctx.signal);
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    },
  };
}

/** Expose a scoped adapter over MCP without publishing vault or approval inputs. */
export function serve(channel, options) {
  const tools = [
    tool('channel_inspect', 'Verify the connected bot.', object({}), true, channel.inspect),
    tool('channel_receive', 'Read messages from the connected gateway.', object({ cursor: { type: 'integer', minimum: 0 } }), true, channel.receive),
    tool('channel_deliver', 'Send approved text to a paired peer.', object({
      peer: object({ chatId: identifier, userId: identifier }, ['chatId', 'userId']),
      text: { type: 'string', minLength: 1, maxLength: 1800 },
      context: identifier,
      requestReply: { type: 'boolean' },
    }, ['peer', 'text']), false, channel.deliver),
  ];
  return createMcpToolServer({ name: 'discord', version: '1.0.0', tools, resolveBaseUrl: () => 'http://localhost' }, {
    ...options, resultPaging: false,
  });
}
