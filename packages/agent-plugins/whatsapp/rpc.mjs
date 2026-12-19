import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { channelTools } from './tools.mjs';

// Resolve the MCP runtime installed by the host, including detached plugin archives.
const { createMcpToolServer } = await import(pathToFileURL(createRequire(import.meta.url).resolve('@jini-ai/mcp')).href);

const tools = channelTools(process.env);
// The server only needs the captured grant. Keep secrets out of later process environments.
delete process.env.JINI_WHATSAPP_CREDENTIAL;
delete process.env.JINI_WHATSAPP_APPROVED_TOOL;

await createMcpToolServer({
  name: 'whatsapp',
  version: '1.0.0',
  resolveBaseUrl: () => 'https://graph.facebook.com',
  tools,
}, { resultPaging: false }).run({});
