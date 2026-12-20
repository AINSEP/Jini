import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readLimits } from './limits.js';
import { invoke, tools } from './tools.js';

const limits = readLimits();
const server = new Server({ name: 'tables-arquero', version: '0.1.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const result = await invoke(params.name, params.arguments ?? {}, params._meta?.['jini.ai/chatAttachment'], limits);
  const value = result.ok ? result.value : { error: { code: result.code, message: result.message } };
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError: !result.ok };
});

server.connect(new StdioServerTransport()).catch(error => {
  console.error('Table analysis MCP startup failed:', error);
  process.exitCode = 1;
});
