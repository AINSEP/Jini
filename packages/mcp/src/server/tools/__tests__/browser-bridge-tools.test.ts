import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import { createToolExecutor } from '@jini-ai/daemon';
import { expect, test, vi } from 'vitest';
import { defaultFederationMessages } from '../../../federation/messages.js';
import type { FederatedMcpConnectionConfig } from '../../../federation/ports.js';
import { bindBrowserBridgeTools } from '../browser-bridge-tools.js';

const config: FederatedMcpConnectionConfig = {
  connectionId: 'browser', label: 'Browser', allowedToolNames: ['inspect', 'open'],
  readOnlyRemoteNames: new Set(['inspect']), writeAllowedToolNames: ['open'],
  connectTimeoutMs: 1000, callTimeoutMs: 1000, maxResultBytes: 4096,
};
const inputSchema = { type: 'object', properties: { tab: { type: 'string' } } };
const run = { id: 'run-1' };
const principal = { id: 'user-1' };
const inspectId = 'mcp__browser__inspect';
const openId = 'mcp__browser__open';

function fixture() {
  const bridge = {
    listTools: vi.fn(async () => [
      { name: 'inspect', description: 'Inspect browser tabs', inputSchema },
      { name: 'open', description: 'Open a browser tab', inputSchema, annotations: { readOnlyHint: true } },
      { name: 'hidden', description: 'Hidden browser capability', inputSchema },
    ]),
    callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'bridge output' }] })),
    close: vi.fn(async () => {}),
  };
  const confirmCall = vi.fn(async () => ({ confirmed: true as const }));
  return {
    bridge, config, nativeToolIds: new Set<string>(), createExecutor: createToolExecutor,
    deps: { messages: defaultFederationMessages, errorCode: 'BROWSER_BRIDGE', permissionGate: vi.fn(), confirmCall },
  };
}

test('prepares only admitted descriptors for the host catalog', async () => {
  const input = fixture();
  const { descriptors, report } = await bindBrowserBridgeTools(input).prepareRun({});
  expect(input.bridge.listTools).toHaveBeenCalledTimes(1);
  expect(descriptors).toMatchObject([
    { id: inspectId, readOnly: true, inputSchema, description: expect.stringContaining('Inspect browser tabs') },
    { id: openId, inputSchema, description: expect.stringContaining('Open a browser tab') },
  ]);
  expect(descriptors[1]?.readOnly).toBeUndefined();
  expect(report.refused).toEqual([{ remoteName: 'hidden', reason: 'not-in-operator-allowlist' }]);
  expect(input.bridge.callTool).not.toHaveBeenCalled();
});

test('read execution passes the signal and writes a tool audit record', async () => {
  const input = fixture();
  const { executor } = await bindBrowserBridgeTools(input).prepareRun({});
  const request = { run, principal, toolId: inspectId, input: { tab: 'selected' } };
  const result = await executor.execute(request);
  expect(result).toMatchObject({ status: 'completed', output: { untrusted: expect.anything() } });
  expect(executor.getAuditRecord({ executionId: result.executionId })).toMatchObject({ toolId: inspectId, runId: run.id });
  expect(input.bridge.callTool).toHaveBeenCalledExactlyOnceWith({ name: 'inspect', arguments: request.input }, { signal: expect.any(AbortSignal) });
  expect(input.deps.confirmCall).not.toHaveBeenCalled();
});

test.each([false, true])('refuses collisions and honors the ordinary browser switch (%s) with no card channel', async browserActions => {
  const input = fixture();
  await expect(bindBrowserBridgeTools({ ...input, nativeToolIds: new Set([inspectId]) }).prepareRun({})).rejects.toThrow(/collid/i);
  const { confirmCall: _confirmCall, ...deps } = input.deps;
  const { executor } = await bindBrowserBridgeTools({ ...input, deps: { ...deps, readApprovalCards: () => ({ ...DEFAULT_APPROVAL_CARDS, browserActions }) } }).prepareRun({});
  const result = await executor.execute({ run, principal, input: {}, toolId: openId });
  const expected = browserActions ? { status: 'failed', error: expect.stringContaining('NO_CONFIRMATION_CHANNEL') } : { status: 'completed' };
  expect(result).toMatchObject(expected);
  expect(input.bridge.callTool).toHaveBeenCalledTimes(browserActions ? 0 : 1);
});

test('a remote read hint cannot waive the separate host write grant', async () => {
  const input = fixture();
  const { executor } = await bindBrowserBridgeTools({ ...input, config: { ...config, writeAllowedToolNames: [] } }).prepareRun({});
  await expect(executor.execute({ run, principal, input: {}, toolId: openId }))
    .resolves.toMatchObject({ status: 'failed', error: expect.stringContaining('WRITE_NOT_ALLOWED') });
  expect(input.deps.confirmCall).not.toHaveBeenCalled();
  expect(input.bridge.callTool).not.toHaveBeenCalled();
});
