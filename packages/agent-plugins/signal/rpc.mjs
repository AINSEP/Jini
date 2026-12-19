import { createSignalConnector } from './connector.mjs';
import { readFile } from 'node:fs/promises';

const schema = (properties = {}, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});

export function signalTools({ getConnector, approvedTool }) {
  function tool(name, description, inputSchema, method) {
    const readOnly = method !== 'deliver';
    return {
      name, description, inputSchema, annotations: { readOnlyHint: readOnly },
      async handler({ args, ctx }) {
        // Only the parent host can supply this grant after matching the approved action.
        if (!readOnly && approvedTool !== name) throw new Error('Sending requires host approval.');
        const output = await getConnector()[method](args, ctx.signal);
        return { structuredContent: output, content: [{ type: 'text', text: JSON.stringify(output) }] };
      },
    };
  }
  return [
    tool('channel_inspect', 'Verify the linked private messaging account.', schema(), 'inspect'),
    tool('channel_receive', 'Read and acknowledge buffered direct messages.', schema({ cursor: { type: 'integer' } }), 'receive'),
    tool('channel_deliver', 'Send approved text to a private messaging peer.', schema({
      peer: { type: 'object', properties: { chatId: { type: 'string' }, userId: { type: 'string' } }, required: ['chatId', 'userId'] },
      text: { type: 'string' },
      requestReply: { type: 'boolean' },
      context: { type: 'string' },
    }, ['peer', 'text']), 'deliver'),
  ];
}

export async function serve() {
  const { createMcpToolServer } = await import('@jini-ai/mcp');
  const manifest = JSON.parse(await readFile(new URL('./plugin.json', import.meta.url), 'utf8'));
  let connector;
  const tools = signalTools({
    getConnector: () => connector ??= createSignalConnector({ credential: process.env.JINI_SIGNAL_CREDENTIAL }),
    approvedTool: process.env.JINI_SIGNAL_APPROVED_TOOL,
  });
  await createMcpToolServer({
    name: manifest.name, version: manifest.version, tools, resolveBaseUrl: () => 'http://localhost',
  }, { resultPaging: false }).run();
}
