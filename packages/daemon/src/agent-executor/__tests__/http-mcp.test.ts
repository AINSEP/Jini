import { boundMcpConfigFile } from './runtime-fixture.js';
import { access } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { buildMcpBridgeDelivery } from '../mcp-bridge.js';
import { prepareHttpMcpForRun } from '../http-mcp.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';

const def: RuntimeAgentDef & { mcpHttp?: boolean } = { id: 'opencode', name: 'Fixture', bin: 'fixture', versionArgs: [], fallbackModels: [],
  streamFormat: 'json-event-stream', buildArgs: () => [], externalMcpInjection: 'opencode-env-content', mcpHttp: true };
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => { warn.mockClear(); });

async function fixture(prepareHttp: NonNullable<import('../contracts.js').McpJsonInjectionOptions['prepareHttp']>, runtime = def, httpPolicy?: 'required') {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'http' });
  const prepared = await prepareHttpMcpForRun({ ...boundMcpConfigFile(), runId: run.id, cwd: '/fixture', def: runtime, lifecycle,
    injection: { command: 'stdio-fallback', daemonUrl: 'http://daemon.invalid', prepareHttp, ...(httpPolicy ? { httpPolicy } : {}) } });
  return { prepared, lifecycle, runId: run.id };
}

it('prelaunch HTTP failure selects stdio once', async () => {
  const prepare = vi.fn(async () => { throw new Error('bind failed with secret'); });
  const f = await fixture(prepare);
  expect(f.prepared).toBeNull();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith('[agent-executor] MCP HTTP listener unavailable; using stdio');
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  await f.lifecycle.finish({ runId: f.runId, status: 'failed', code: 1, signal: null, resumable: false });
});

it('unsupported CLIs never open an HTTP endpoint', async () => {
  const prepare = vi.fn();
  const { mcpHttp: _removed, ...unsupported } = def;
  const f = await fixture(prepare, unsupported);
  expect(f.prepared).toBeNull();
  expect(prepare).not.toHaveBeenCalled();
  await f.lifecycle.finish({ runId: f.runId, status: 'succeeded', code: 0, signal: null, resumable: false });
});

it.each(['succeeded', 'failed', 'cancelled'] as const)('all exit paths close the run endpoint: %s', async status => {
  const close = vi.fn(async () => {});
  const f = await fixture(async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'listener', close }));
  expect(f.prepared?.endpoint.token).toBe('listener');
  await f.lifecycle.finish({ runId: f.runId, status, code: 0, signal: null, resumable: false });
  await f.prepared?.cleanup();
  await f.prepared?.cleanup();
  expect(close).toHaveBeenCalledTimes(1);
});

it('cancellation closes admission before the CLI exits', async () => {
  const close = vi.fn(async () => {});
  const f = await fixture(async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'listener', close }));
  await f.lifecycle.cancel({ runId: f.runId, reason: 'user' });
  expect(close).toHaveBeenCalledTimes(1);
  await f.prepared?.cleanup();
  await f.lifecycle.finish({ runId: f.runId, status: 'cancelled', code: null, signal: null, resumable: false });
});

it('terminal cleanup removes private Claude capability files even while CLI pipes remain open', async () => {
  const close = vi.fn(async () => {});
  const f = await fixture(async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'listener', close }),
    { ...def, id: 'claude', externalMcpInjection: 'claude-mcp-json', mcpHttp: true } as RuntimeAgentDef & { mcpHttp: boolean });
  const path = f.prepared!.mcpJsonPath!;
  await access(path);
  await f.lifecycle.finish({ runId: f.runId, status: 'failed', code: 1, signal: null, resumable: false });
  await vi.waitFor(() => expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' }));
  expect(close).toHaveBeenCalledTimes(1);
  await f.prepared!.cleanup();
});

it('agy keeps stdio and Aider creates no MCP host', async () => {
  for (const id of ['antigravity', 'aider']) {
    const runtime = getAgentDef({ id })!;
    const prepare = vi.fn();
    const f = await fixture(prepare, runtime);
    expect(f.prepared).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    const delivery = buildMcpBridgeDelivery({ cwd: '/fixture', runId: f.runId, mechanism: id === 'antigravity' ? 'env-passthrough' : undefined,
      options: { command: 'stdio', daemonUrl: 'http://daemon.invalid' }, credential: 'run-callback' });
    expect(delivery?.kind ?? null).toBe(id === 'antigravity' ? 'env-passthrough' : null);
    await f.lifecycle.finish({ runId: f.runId, status: 'succeeded', code: 0, signal: null, resumable: false });
  }
});


it.each(['missing preparation', 'unsupported runtime', 'listener failure'])('required HTTP refuses stdio fallback: %s', async scenario => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'required-http' });
  const prepare = vi.fn(async () => { throw new Error('private listener details'); });
  await expect(prepareHttpMcpForRun({ ...boundMcpConfigFile(), runId: run.id, cwd: '/fixture', def: scenario === 'unsupported runtime' ? { ...def, mcpHttp: false } : def,
    lifecycle, injection: { command: 'stdio', daemonUrl: 'http://daemon.invalid', httpPolicy: 'required',
      ...(scenario === 'missing preparation' ? {} : { prepareHttp: prepare }) } })).rejects.toThrow(/HTTP.*required/i);
  expect(warn.mock.calls.flat().join(' ')).not.toContain('private');
  expect(prepare).toHaveBeenCalledTimes(scenario === 'listener failure' ? 1 : 0);
  await lifecycle.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });
});


it('required HTTP launches with its endpoint and retains terminal cleanup', async () => {
  const close = vi.fn(async () => {});
  const f = await fixture(async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'capability', close }), def, 'required');
  expect(f.prepared?.endpoint.url).toBe('http://127.0.0.1:1234/mcp');
  await f.lifecycle.finish({ runId: f.runId, status: 'succeeded', code: 0, signal: null, resumable: false });
  await f.prepared?.cleanup();
  expect(close).toHaveBeenCalledOnce();
});

it('a failed terminal endpoint close is reported once without publishing the listener error', async () => {
  const failure = new Error('bad listener close with private URL');
  const close = vi.fn(async (_input: Record<string, never>) => { throw failure; });
  const f = await fixture(async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'listener', close }));
  if (!f.prepared) throw new Error('fixture must open an HTTP listener');
  await f.lifecycle.cancel({ runId: f.runId, reason: 'user' });
  await expect(f.prepared.cleanup()).rejects.toBe(failure);
  expect(close.mock.calls).toEqual([[{}]]);
  expect(warn.mock.calls).toEqual([['[agent-executor] MCP HTTP cleanup failed']]);
  await f.lifecycle.finish({ runId: f.runId, status: 'cancelled', code: null, signal: null, resumable: false });
});

it('a cancellation requested before the endpoint is watched closes it at once, exactly once', async () => {
  const close = vi.fn(async () => {});
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'http-precancelled' });
  await lifecycle.cancel({ runId: run.id, reason: 'user' });
  const subscribe = lifecycle.onCancelRequested.bind(lifecycle);
  const unsubscribe = vi.fn();
  vi.spyOn(lifecycle, 'onCancelRequested').mockImplementation((args) => { const real = subscribe(args); unsubscribe.mockImplementation(real); return unsubscribe; });
  const prepared = await prepareHttpMcpForRun({ ...boundMcpConfigFile(), runId: run.id, cwd: '/fixture', def, lifecycle,
    injection: { command: 'stdio-fallback', daemonUrl: 'http://daemon.invalid', prepareHttp: async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'listener', close }) } });
  expect(close).toHaveBeenCalledTimes(1);
  // The replayed cancellation ran before the handle existed, so the handle is dropped right after.
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  await lifecycle.cancel({ runId: run.id, reason: 'user' });
  await lifecycle.finish({ runId: run.id, status: 'cancelled', code: null, signal: null, resumable: false });
  await prepared?.cleanup();
  expect(close).toHaveBeenCalledTimes(1);
});

it('snapshots host-selected startup and diagnostic tool ids into the HTTP launch options', async () => {
  const prepareHttp = vi.fn(async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'listener', close: async () => {} }));
  const startupToolIds = vi.fn(() => ['site_read']);
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'http-tool-ids' });
  const prepared = await prepareHttpMcpForRun({ ...boundMcpConfigFile(), runId: run.id, cwd: '/fixture', def, lifecycle,
    injection: { command: 'stdio-fallback', daemonUrl: 'http://daemon.invalid', prepareHttp, startupToolIds, diagnosticToolIds: () => ['diagnose'], messageRelay: true } });
  expect(startupToolIds.mock.calls).toEqual([[{ runId: run.id }]]);
  expect(prepareHttp.mock.calls).toEqual([[{ runId: run.id }, { messageRelayNonce: expect.stringMatching(/^[0-9a-f]{48}$/), startupToolIds: ['site_read'], diagnosticToolIds: ['diagnose'] }]]);
  await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
  await prepared?.cleanup();
});

it.each([false, true])('passes helper availability through the existing HTTP preparation port (%s)', async available => {
  const prepareHttp = vi.fn(async () => ({ url: 'http://127.0.0.1:1234/mcp', token: 'listener', close: async () => {} }));
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'http-components' });
  const prepared = await prepareHttpMcpForRun({ ...boundMcpConfigFile(), runId: run.id, cwd: '/fixture', def, lifecycle,
    injection: { command: 'bridge', daemonUrl: 'http://daemon.invalid', prepareHttp, componentCatalog: available,
      activeContext: available, runManagement: available, agentList: available, messageRelay: available } });
  try {
    expect(prepareHttp.mock.calls).toEqual([[{ runId: run.id }, {
      ...(available ? { messageRelayNonce: expect.stringMatching(/^[0-9a-f]{48}$/) } : {}),
      componentCatalog: available, activeContext: available, runManagement: available, agentList: available,
    }]]);
  } finally {
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
    await prepared?.cleanup();
  }
});

it.each([false, true])('reports HTTP to stdio fallback only when selected (required %s)', async required => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'http' });
  const cause = new Error('bind failed');
  const reportError = vi.fn(() => { throw new Error('unavailable'); });
  const prepared = prepareHttpMcpForRun({ runId: run.id, cwd: '.', def, lifecycle, observability: { reportError },
    injection: { command: 'stdio', daemonUrl: 'http://daemon.invalid', prepareHttp: async () => { throw cause; },
      ...(required ? { httpPolicy: 'required' as const } : {}) } });
  if (required) {
    await expect(prepared).rejects.toHaveProperty('cause', cause);
    expect(reportError).not.toHaveBeenCalled();
  } else {
    await expect(prepared).resolves.toBeNull();
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ error: cause, context: expect.objectContaining({
      attributes: { wanted: 'mcp-http', used: 'mcp-stdio', reasonCode: 'LISTENER_UNAVAILABLE' },
    }) }));
  }
  await lifecycle.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });
});
