import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import manifest from './plugin.json' with { type: 'json' };
import { remoteCalendarTools } from './providers/remote/tools.mjs';

// Resolve the MCP runtime installed by the host, including detached plugin archives.
const { createMcpToolServer } = await import(pathToFileURL(createRequire(import.meta.url).resolve('@jini-ai/mcp')).href);

const token = process.env.JINI_CALENDAR_ACCESS_TOKEN;
let approvedTool = process.env.JINI_CALENDAR_APPROVED_TOOL;
delete process.env.JINI_CALENDAR_ACCESS_TOKEN;
delete process.env.JINI_CALENDAR_APPROVED_TOOL;

const tools = remoteCalendarTools({
  readCredential: () => token,
  writeAllowed: name => {
    // Bind approval to one tool call even if an alternate host keeps the child open.
    if (approvedTool !== name) return false;
    approvedTool = undefined;
    return true;
  },
});

await createMcpToolServer({
  name: 'remote-calendar',
  version: manifest.version,
  resolveBaseUrl: () => 'https://www.googleapis.com',
  tools,
}, { resultPaging: false }).run({});
