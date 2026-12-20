import { createSlackConnector } from './connector.mjs';
import { readFile } from 'node:fs/promises';

const schema = (properties = {}, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});

export function slackTools({ getConnector, approvedTool }) {
  let pendingApproval = approvedTool;
  function tool(name, description, inputSchema, method) {
    const readOnly = method !== 'deliver';
    return {
      name, description, inputSchema, annotations: { readOnlyHint: readOnly },
      argumentNormalization: { schemaInput: true },
      async handler({ args, ctx }) {
        // Only the parent host can supply this grant after matching the approved action.
        if (!readOnly) {
          if (pendingApproval !== name) throw new Error('Sending requires host approval.');
          pendingApproval = undefined;
        }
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
  // Only the host can select the runtime used by a detached connector archive.
  const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
  if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
  const { createMcpToolServer } = await import(moduleUrl);
  const manifest = JSON.parse(await readFile(new URL('./plugin.json', import.meta.url), 'utf8'));
  const credential = process.env.JINI_SLACK_CREDENTIAL;
  const approvedTool = process.env.JINI_SLACK_APPROVED_TOOL;
  delete process.env.JINI_SLACK_CREDENTIAL;
  delete process.env.JINI_SLACK_APPROVED_TOOL;
  let connector;
  const tools = slackTools({
    getConnector: () => connector ??= createSlackConnector({ credential }),
    approvedTool,
  });
  process.stdin.once('end', () => connector?.close());
  await createMcpToolServer({
    name: manifest.name, version: manifest.version, tools, resolveBaseUrl: () => 'http://localhost',
  }, { resultPaging: false }).run({});
}
