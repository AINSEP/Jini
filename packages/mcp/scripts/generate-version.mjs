import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (typeof version !== 'string' || version === '') throw new TypeError('The MCP package is missing its version.');

writeFileSync(new URL('../src/server/adapters/package-version.ts', import.meta.url),
  `// Generated from the MCP package.json by scripts/generate-version.mjs.\nexport const MCP_PACKAGE_VERSION = ${JSON.stringify(version)};\n`);

// MCP and daemon are sibling L4 packages. Ship the daemon's dependency-neutral
// Node leaf with the standalone MCP CLI without pulling in a daemon runtime.
const mailbox = readFileSync(new URL('../../daemon/src/agent-executor/live-chat/mailbox.ts', import.meta.url), 'utf8');
writeFileSync(new URL('../src/server/adapters/mailbox-store.ts', import.meta.url),
  '// Generated from the daemon live-chat Node entry. Edit the daemon source.\n' + mailbox);
