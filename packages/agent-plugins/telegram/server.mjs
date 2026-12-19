import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import manifest from './plugin.json' with { type: 'json' };
import { createChannelTools } from './rpc.mjs';

// Resolve the MCP runtime installed by the host, including detached plugin archives.
const { createMcpToolServer } = await import(pathToFileURL(createRequire(import.meta.url).resolve('@jini-ai/mcp')).href);

const tools = createChannelTools({
  credential: process.env.JINI_TELEGRAM_BOT_TOKEN,
  approvedTool: process.env.JINI_TELEGRAM_APPROVED_TOOL,
  fetch: globalThis.fetch,
});
// Avoid passing this call's secrets to any later child process.
delete process.env.JINI_TELEGRAM_BOT_TOKEN;
delete process.env.JINI_TELEGRAM_APPROVED_TOOL;

await createMcpToolServer({
  name: manifest.name,
  version: manifest.version,
  tools,
  resolveBaseUrl: () => 'https://api.telegram.org',
}, { resultPaging: false }).run({});
