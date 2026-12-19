import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import manifest from './plugin.json' with { type: 'json' };
import { createMailboxTools } from './tools.mjs';

// Resolve the MCP runtime installed by the host, including detached plugin archives.
const { createMcpToolServer } = await import(pathToFileURL(createRequire(import.meta.url).resolve('@jini-ai/mcp')).href);

const accessToken = process.env.JINI_GMAIL_ACCESS_TOKEN;
let approvedTool = process.env.JINI_GMAIL_APPROVED_TOOL;
delete process.env.JINI_GMAIL_ACCESS_TOKEN;
delete process.env.JINI_GMAIL_APPROVED_TOOL;

const tools = createMailboxTools({
  accessToken,
  authorizeWrite(name) {
    // A scoped approval only authorizes the matching tool once in this process.
    if (name !== approvedTool) return false;
    approvedTool = undefined;
    return true;
  },
});

await createMcpToolServer({ name: manifest.name, version: manifest.version, tools,
  resolveBaseUrl: () => 'https://gmail.googleapis.com' }, { resultPaging: false }).run({});
