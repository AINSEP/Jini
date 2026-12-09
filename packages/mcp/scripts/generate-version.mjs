import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (typeof version !== 'string' || version === '') throw new TypeError('The MCP package is missing its version.');

writeFileSync(new URL('../src/server/adapters/package-version.ts', import.meta.url),
  `// Generated from the MCP package.json by scripts/generate-version.mjs.\nexport const MCP_PACKAGE_VERSION = ${JSON.stringify(version)};\n`);
