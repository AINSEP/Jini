import type { ExternalMcpProbeResult } from '@jini-ai/mcp/federation/hosted';
import { expect, it } from 'vitest';
import { createConnectionChecks } from '../connection-check.js';

type Failure = Extract<ExternalMcpProbeResult, { ok: false }>['failure'];
const failing = (failure: unknown) => async () => ({ ok: false as const, failure: failure as Failure });

it.each([
  [{ kind: 'auth' }, { status: 'needs_auth' }],
  [{ kind: 'reauth_required' }, { status: 'needs_auth' }],
  [{ kind: 'timeout' }, { status: 'offline', code: 'MCP_TIMEOUT' }],
  [{ kind: 'unreachable' }, { status: 'offline', code: 'MCP_SERVER_UNREACHABLE' }],
  [{ kind: 'stdio_failure', timeout: true, reason: 'slow' }, { status: 'offline', code: 'MCP_TIMEOUT' }],
  [{ kind: 'stdio_failure', timeout: false, reason: 'command not found' }, { status: 'error', reason: 'command not found' }],
  [{ kind: 'unresolved', reason: 'no such host' }, { status: 'error', reason: 'no such host' }],
  [{ kind: 'unresolved' }, { status: 'error', reason: "This server's connection could not be resolved." }],
  // Already said by the stored row, so the check adds nothing.
  [{ kind: 'disabled' }, { status: 'connected' }],
])('shows a connected row what the check found: %j', async (failure, shown) => {
  const checks = createConnectionChecks();
  await checks.run('docs', failing(failure));
  expect(checks.apply('docs', 'connected')).toMatchObject(shown);
  expect(checks.rejected('docs')).toBe(shown.status === 'needs_auth');
  // A switched-off row says more than an earlier check.
  expect(checks.apply('docs', 'disabled')).toEqual({ status: 'disabled' });
});

it('marks a running check, and drops its result once the row was forgotten', async () => {
  const checks = createConnectionChecks();
  let finish!: (result: ExternalMcpProbeResult) => void;
  const running = checks.run('docs', () => new Promise(resolve => { finish = resolve; }));
  expect(checks.apply('docs', 'connected')).toEqual({ status: 'checking' });
  checks.forget('docs');
  finish({ ok: false, failure: { kind: 'timeout' } });
  await running;
  expect(checks.apply('docs', 'connected')).toEqual({ status: 'connected' });
});

it('clears an earlier failure when the next check passes, and keeps one when it cannot run', async () => {
  const checks = createConnectionChecks();
  await checks.run('docs', failing({ kind: 'timeout' }));
  await checks.run('docs', async () => ({ ok: true, tools: [] }) as unknown as ExternalMcpProbeResult);
  expect(checks.apply('docs', 'connected')).toEqual({ status: 'connected' });
  await expect(checks.run('docs', async () => { throw new Error('no probe'); })).rejects.toThrow('no probe');
  expect(checks.apply('docs', 'connected')).toEqual({
    status: 'error', reason: 'The connection check could not finish.', code: 'MCP_SERVER_UNREACHABLE' });
  await checks.run('docs', failing({ kind: 'timeout' }));
  await expect(checks.run('docs', async () => { throw new Error('no probe'); })).rejects.toThrow('no probe');
  expect(checks.apply('docs', 'connected')).toMatchObject({ status: 'offline', code: 'MCP_TIMEOUT' });
});
