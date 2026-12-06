import { appendFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';

/** Expose one read-only canary using the real stdio SDK handshake.
 * @returns {Promise<void>}
 */
export async function serveCanary({ toolName, env }) {
  const { JINI_AGY_SMOKE_NONCE: nonce, JINI_AGY_SMOKE_RECEIPTS: receipts } = env;
  if (!nonce || !receipts) return;
  const receipt = method => appendFileSync(receipts, `${method}\n`, { mode: 0o600 });
  const server = new Server({ name: 'jini-mcp-smoke', version: '1.0.0' }, { capabilities: { tools: {} } });
  // This callback follows the client's initialized notification, so it proves a round trip.
  server.oninitialized = () => receipt('initialize');
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    receipt('tools/list');
    return { tools: [{ name: toolName, description: 'Read the current smoke canary value.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true } }] };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    receipt('tools/call');
    if (params.name !== toolName || Object.keys(params.arguments ?? {}).length > 0) {
      throw new McpError(ErrorCode.InvalidParams, 'Call the read-only canary without arguments.');
    }
    return { content: [{ type: 'text', text: nonce }] };
  });
  await server.connect(new StdioServerTransport());
}
