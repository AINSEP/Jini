import { expect, it } from 'vitest';
import { buildCodexHomeConfigToml } from '../codex/home-config.js';
import { CodexMcpIsolationError } from '../codex/isolation.js';

it('BUG J-B04: classifies unrewritable inline MCP as an isolation refusal', () => {
  expect(() => buildCodexHomeConfigToml({
    existingRaw: 'mcp_servers = { personal = { command = "helper" } }',
    entry: { command: 'host-bridge', args: [], env: { JINI_RUN_ID: 'run-a', JINI_DAEMON_URL: 'http://site' } },
    inheritUserMcp: false,
  })).toThrow(CodexMcpIsolationError);
});
