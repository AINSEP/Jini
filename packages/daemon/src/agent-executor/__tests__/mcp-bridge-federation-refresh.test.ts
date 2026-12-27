import { expect, it } from 'vitest';
import { buildMcpJsonServerEntry } from '../mcp-bridge.js';

const env = (options: { federationRefresh?: boolean; env?: Record<string, string> }) =>
  buildMcpJsonServerEntry({ runId: 'run', options: { command: 'jini-mcp', daemonUrl: 'http://127.0.0.1:1', ...options } }).env;

it('tells the child about the refresh route only when the launch option says so, never from host env', () => {
  expect(env({ federationRefresh: true }).JINI_FEDERATION_REFRESH).toBe('1');
  expect(env({ federationRefresh: false }).JINI_FEDERATION_REFRESH).toBe('0');
  expect(env({ env: { JINI_FEDERATION_REFRESH: '1' } })).not.toHaveProperty('JINI_FEDERATION_REFRESH');
});
