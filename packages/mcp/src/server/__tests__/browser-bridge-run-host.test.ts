import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { createToolRegistry, type ToolRegistry } from '@jini-ai/core';
import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import { createInMemoryServer, createTestRouteHost, fakeTimingSafeEqual } from '@jini-ai/core/contracts/server/testing';
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor, type RunLifecycle } from '@jini-ai/daemon';
import { createRunToolViews, type RunToolViews } from '@jini-ai/daemon/host';
import { delegatedToolRoutes, toolCatalogRoutes, type DaemonRouteHost, type ToolCatalogQuery } from '@jini-ai/daemon/http';
import { authorizeRunBearer, createRunScopedCredentials } from '@jini-ai/daemon/run-credentials';
import { expect, test, vi } from 'vitest';
import { defaultFederationMessages } from '../../federation/messages.js';
import type { FederatedMcpConnectionConfig, RemoteToolDescriptor } from '../../federation/ports.js';
import { assembleRunToolHost } from '../run-tool-host.js';
import { createMcpToolServer, type McpTransportLike } from '../tool-server.js';
import { bindBrowserBridgeTools } from '../tools/browser-bridge-tools.js';
import { createToolServerCapture } from './tool-server-capture.fixture.js';

const principal = { id: 'owner' };
const inspect = { name: 'inspect', description: 'Inspect a browser tab', inputSchema: { type: 'object' } };
const focus = { name: 'focus', description: 'Focus a browser tab', inputSchema: { type: 'object' } };
const inspectId = 'mcp__browser__inspect';
const focusId = 'mcp__browser__focus';
const config: FederatedMcpConnectionConfig = {
  connectionId: 'browser', label: 'Browser', allowedToolNames: [inspect.name, focus.name],
  readOnlyRemoteNames: new Set([inspect.name]), writeAllowedToolNames: [focus.name],
  connectTimeoutMs: 1000, callTimeoutMs: 1000, maxResultBytes: 4096,
};

type Scope = 'browser' | 'hidden';
function catalog({ registry }: { registry: Pick<ToolRegistry, 'list'> }): ToolCatalogQuery {
  const entries = registry.list({}).map(tool => ({ ...tool, source: 'run', description: tool.description ?? '' }));
  return {
    describe: ({ id }) => entries.find(tool => tool.id === id) ?? null,
    search: () => entries.map(({ id, description, source }) => ({ id, description, source, score: 1 })),
  };
}

function daemonTransport({ views, lifecycle, runIds }: { views: RunToolViews<Scope>; lifecycle: RunLifecycle; runIds: string[] }) {
  let next = 0;
  const credentials = createRunScopedCredentials({
    principalOfLiveRun: ({ runId }) => runIds.includes(runId) ? principal.id : undefined,
    crypto: { mintToken: () => `token-${++next}`, digest: ({ token }) => `digest:${token}` },
  });
  const { server, fetch: dispatch } = createInMemoryServer();
  const host: DaemonRouteHost = {
    context: createTestRouteHost(), timingSafeEqual: fakeTimingSafeEqual(), jsonBodyMaxBytes: 4096,
    scheduler: { every: () => null, cancel: () => {} },
    reportInternalError: ({ message }) => ({ code: 'INTERNAL_ERROR', message }),
  };
  const empty = createToolRegistry({});
  const routes = [
    ...toolCatalogRoutes({ host, deps: { catalogFor: ({ request }) => {
      const decision = authorizeRunBearer({ authorization: request.headers.get('authorization') ?? undefined, runScopedCallers: credentials });
      return (decision.allowed && views.get({ runId: decision.caller.runId })?.catalog) || catalog({ registry: empty });
    } } }),
    ...delegatedToolRoutes({ host, deps: { lifecycle, toolExecutor: views.executor, resolvePrincipal: () => principal } },
      { runScopedCallers: credentials, toolsForRun: input => views.get(input) ?? { registry: empty, executor: views.executor } }),
  ];
  for (const route of routes) server.route(route);
  const fetchImpl: typeof fetch = (input, init) => dispatch(new Request(input, init));
  return { credentials, fetchImpl };
}

async function connectHost({ runId, credential, fetchImpl }: { runId: string; credential: string; fetchImpl: typeof fetch }) {
  const host = await assembleRunToolHost({ runId, resolveBaseUrl: () => 'http://daemon.invalid' }, { credential, fetchImpl });
  const capture = createToolServerCapture();
  const transport: McpTransportLike = { close: async () => { transport.onclose?.(); } };
  const server = createMcpToolServer(host.required, { ...host.options, stdin: new EventEmitter() as Readable,
    createServer: () => capture.server, createTransport: () => transport });
  const running = server.run({});
  await capture.ready;
  return { ...capture, close: async () => { await transport.close({}); await running; } };
}

async function fixture(browserActions = false) {
  const listTools = vi.fn<() => Promise<RemoteToolDescriptor[]>>().mockResolvedValue([inspect, focus]);
  const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'bridge output' }] }));
  const confirmCall = vi.fn(async () => ({ confirmed: true as const }));
  const binding = bindBrowserBridgeTools({ bridge: { listTools, callTool, close: async () => {} }, config,
    deps: { permissionGate: vi.fn(), confirmCall, messages: defaultFederationMessages, errorCode: 'BROWSER_BRIDGE',
      readApprovalCards: () => ({ ...DEFAULT_APPROVAL_CARDS, browserActions }) },
    nativeToolIds: new Set(), createExecutor: createToolExecutor });
  const localRegistry = createToolRegistry({});
  const views = createRunToolViews<Scope>({ localRegistry, localExecutor: createToolExecutor({ registry: localRegistry }), catalog,
    prepareRun: ({ scope }, options) => scope === 'browser' ? binding.prepareRun({}, options) : undefined });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const browserRun = await lifecycle.start({ contextRef: 'browser' });
  const hiddenRun = await lifecycle.start({ contextRef: 'hidden' });
  const run = { runId: browserRun.run.id, scope: 'browser' as const, principal };
  await views.prepare(run);
  await views.prepare({ runId: hiddenRun.run.id, scope: 'hidden', principal });
  const { fetchImpl, credentials } = daemonTransport({ views, lifecycle, runIds: [run.runId, hiddenRun.run.id] });
  const client = (runId: string) => connectHost({ runId, credential: credentials.mint({ runId }), fetchImpl });
  return { binding, views, run, otherRunId: hiddenRun.run.id, client, callTool, listTools, confirmCall };
}

test.each([false, true])('stock search, describe and delegated execution share the authenticated run view (browser cards: %s)', async browserActions => {
  const f = await fixture(browserActions);
  const host = await f.client(f.run.runId);
  const hidden = await f.client(f.otherRunId);
  try {
    expect(JSON.stringify(await host.call('search_tools', { query: 'browser' }))).toContain(inspectId);
    expect(JSON.stringify(await host.call('describe_tool', { id: inspectId }))).toContain('inputSchema');
    expect((await hidden.call('describe_tool', { id: inspectId })).isError).toBe(true);
    expect((await hidden.call('execute_delegated_tool', { toolId: inspectId, input: {} })).isError).toBe(true);
    expect((await host.call('execute_readonly_delegated_tool', { toolId: focusId, input: {} })).isError).toBe(true);
    await expect(f.views.get(f.run)!.executor.execute({ principal: { id: 'other' }, run: { id: f.run.runId }, toolId: inspectId, input: {} }))
      .rejects.toThrow('not available for this run');
    expect(f.callTool).not.toHaveBeenCalled();
    expect(JSON.stringify(await host.call('execute_readonly_delegated_tool', { toolId: inspectId, input: {} }))).toContain('bridge output');
    expect(f.confirmCall).not.toHaveBeenCalled();
    expect((await host.call('execute_delegated_tool', { toolId: focusId, input: {} })).isError).toBeUndefined();
    expect(f.callTool).toHaveBeenCalledTimes(2);
    expect(f.confirmCall).toHaveBeenCalledTimes(browserActions ? 1 : 0);
    if (browserActions) expect(f.confirmCall.mock.invocationCallOrder[0]).toBeLessThan(f.callTool.mock.invocationCallOrder[1]!);
  } finally { await Promise.all([host.close(), hidden.close()]); await f.views.close({}); }
});

test('trusted switch admits the replacement before retiring the old view', async () => {
  const f = await fixture();
  const host = await f.client(f.run.runId);
  const old = f.views.get(f.run)!;
  const replacement = {
    listTools: vi.fn(async () => [{ ...focus, description: 'Focus the replacement browser' }]),
    callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'replacement output' }] })),
    close: async () => {},
  };
  try {
    expect(old.registry.has({ toolId: inspectId })).toBe(true);
    expect(JSON.stringify(await host.call('describe_tool', { id: inspectId }))).toContain('execute_readonly_delegated_tool');
    expect((await host.list()).tools.map(tool => tool.name)).not.toContain(inspectId);
    await f.binding.switchBrowser({ views: f.views, run: f.run, switchBrowser: async () => {
      expect(f.views.get(f.run)).toBe(old);
      expect(JSON.stringify(await host.call('execute_readonly_delegated_tool', { toolId: inspectId, input: {} }))).toContain('bridge output');
      expect(replacement.callTool).not.toHaveBeenCalled();
      return replacement;
    } });
    await expect(old.executor.execute({ principal, run: { id: f.run.runId }, toolId: inspectId, input: {} })).rejects.toThrow();
    expect(f.listTools).toHaveBeenCalledOnce();
    expect(replacement.listTools).toHaveBeenCalledOnce();
    expect(JSON.stringify(await host.call('search_tools', { query: 'replacement browser' }))).toContain('replacement browser');
    expect((await host.call('describe_tool', { id: inspectId })).isError).toBe(true);
    expect((await host.call('execute_delegated_tool', { toolId: inspectId, input: {} })).isError).toBe(true);
    expect(f.callTool).toHaveBeenCalledOnce();
    expect(JSON.stringify(await host.call('execute_delegated_tool', { toolId: focusId, input: {} }))).toContain('replacement output');
    expect(replacement.callTool).toHaveBeenCalledOnce();
  } finally { await host.close(); await f.views.close({}); }
});

test('a failed replacement discovery leaves the old browser view usable through the host', async () => {
  const f = await fixture();
  const host = await f.client(f.run.runId);
  const old = f.views.get(f.run);
  const failure = new Error('replacement discovery failed');
  const candidate = {
    listTools: vi.fn(async () => { throw failure; }),
    callTool: vi.fn(),
    close: async () => {},
  };
  try {
    await expect(f.binding.switchBrowser({ views: f.views, run: f.run, switchBrowser: async () => candidate })).rejects.toThrow(failure);
    expect(candidate.listTools).toHaveBeenCalledOnce();
    expect(f.views.get(f.run)).toBe(old);
    expect(JSON.stringify(await host.call('execute_readonly_delegated_tool', { toolId: inspectId, input: {} }))).toContain('bridge output');
    expect(candidate.callTool).not.toHaveBeenCalled();
  } finally { await host.close(); await f.views.close({}); }
});
