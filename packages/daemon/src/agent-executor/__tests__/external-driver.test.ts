import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentRuntimeBindings, createNativeAgentRuntime } from '@jini-ai/agent-runtime';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createDaemonRunServices, createInMemoryEventLog, createRunLifecycle } from '../../index.js';
import { delegatedToolExecuteRoute, type DelegatedToolsHttpDeps } from '../../http/delegated-tools.js';
import { createRouteTestErrors } from '../../http/__tests__/fakes/route-host.js';
import { runtimeFixture } from './runtime-fixture.js';

const agentId = 'external-driver';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function host(timeout = 5000, allowExternalDriver = true) {
  const dir = await mkdtemp(join(tmpdir(), 'external-turn-'));
  const env = { JINI_EXTERNAL_DRIVER: '1', JINI_DRIVER_DIR: dir };
  const native = createNativeAgentRuntime({ env }, { allowExternalDriver, externalDriverTimeoutMs: timeout });
  cleanups.push(() => rm(dir, { recursive: true, force: true }), () => native.dispose({}));
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const confirm = vi.fn(() => 'deny' as const);
  const services = createDaemonRunServices({ lifecycle }, { toolExecutorOptions: { delegate: { onConfirm: confirm } } });
  const { run } = await lifecycle.start({ contextRef: 'test' }, { agentId });
  const runId = run.id;
  const spawn = vi.fn((): never => { throw new Error('Unexpected CLI'); });
  const binding = { runtime: runtimeFixture({ spawn }), hostEnv: env, agentRuntime: createAgentRuntimeBindings({ runtime: native }) };
  const input = { runId, agentId, prompt: 'Read then save', cwd: dir };
  const events: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId, onEvent: event => events.push(event) });
  return { dir, runId, lifecycle, services, binding, input, confirm, spawn, events };
}

async function callback(deps: DelegatedToolsHttpDeps) {
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer callback-only') {
      res.writeHead(401).end('{}');
      return;
    }
    if (req.url === '/api/tools/search?q=read+document') {
      res.end(JSON.stringify({ hits: [{ id: 'read' }] }));
      return;
    }
    if (req.url === '/api/tools/read') {
      res.end(JSON.stringify({ id: 'read', description: 'Read document', inputSchema: { type: 'object' } }));
      return;
    }
    if (req.url !== '/api/delegated-tool-calls') {
      res.writeHead(404).end('{}');
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    calls.push(input.toolUseId);
    const result = await delegatedToolExecuteRoute.handle({ input, deps });
    res.writeHead(result.ok ? 200 : 403).end(JSON.stringify(result.ok ? result.value : result.error));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => { server.close(); server.closeAllConnections(); });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Missing test listener');
  return { calls, daemonUrl: 'http://127.0.0.1:' + addr.port, command: 'unused', credential: () => 'callback-only' };
}

async function connect(dir: string) {
  const file = await vi.waitFor(async () => {
    const found = (await readdir(dir)).find(name => name.endsWith('.json'));
    if (!found) throw new Error('Waiting for ticket');
    return found;
  });
  const { port, token } = JSON.parse(await readFile(join(dir, file), 'utf8'));
  return async (path: string, data?: unknown) => {
    const res = await fetch('http://127.0.0.1:' + port + path, {
      headers: { authorization: 'Bearer ' + token },
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    });
    expect(res.ok).toBe(true);
    return await res.json() as { step: string; results: unknown[]; tools: unknown[] };
  };
}

it('uses the actual delegated route, principal and confirmation gate and preserves event order', async () => {
  const { services, confirm, lifecycle, input, binding, dir, runId, events, spawn } = await host();
  const { registry, toolExecutor } = services;
  const save = vi.fn(async () => 'saved');
  const read = vi.fn(async () => 'document');
  for (const [id, handler] of [['save', save], ['read', read]] as const) {
    registry.register({
      descriptor: { id, inputSchema: { type: 'object' }, requiresConfirmation: id === 'save' },
      policy: { authorize: () => 'allow' }, handler,
    });
  }
  const bridge = await callback({ lifecycle, toolExecutor, toolRegistry: registry,
    resolvePrincipal: () => ({ id: 'host-owner' }), reportInternalError: createRouteTestErrors().reportInternalError });
  const executor = services.bindAgentExecutor(binding, { mcpJsonInjection: { ...bridge, startupToolIds: () => ['read'] } });
  await executor.run(input, { systemPromptOverlay: 'Use tools' });
  const request = await connect(dir);
  const first = await request('/next');
  expect(first).toMatchObject({ runId, messages: [{ role: 'system', content: 'Use tools' }, { role: 'user', content: input.prompt }],
    tools: [{ id: 'read', inputSchema: { type: 'object' } }] });
  expect(JSON.stringify(first)).not.toContain('callback-only');
  await request('/reply', { step: first.step, text: 'Checking', runId: 'forged', principal: { id: 'forged' },
    calls: [{ name: 'read', input: {} }, { name: 'save', input: {} }] });
  const second = await request('/result/' + first.step);
  expect(second.results).toMatchObject([
    { name: 'read', content: { result: { status: 'completed', output: 'document' } } },
    { name: 'save', content: { isError: true, status: 403, error: { code: 'TOOL_OPERATION_DENIED' } } },
  ]);
  const [result] = second.results as [{ content: { result: { executionId: string } } }];
  expect(toolExecutor.getAuditRecord({ executionId: result.content.result.executionId })).toMatchObject({ runId, principalId: 'host-owner' });
  expect(read).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
  await request('/reply', { step: second.step, text: 'Save declined' });
  expect((await lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
  expect(spawn).not.toHaveBeenCalled();
  expect(bridge.calls).toHaveLength(2);
  expect(bridge.calls[0]).not.toBe(bridge.calls[1]);
  expect(events.filter(event => event.kind === 'agent').map(event => event.payload)).toMatchObject([
    { type: 'text_delta', delta: 'Checking' },
    { type: 'tool_use', name: 'read', id: bridge.calls[0] },
    { type: 'tool_result', toolUseId: bridge.calls[0], content: 'document' },
    { type: 'tool_use', name: 'save', id: bridge.calls[1] },
    { type: 'tool_result', toolUseId: bridge.calls[1], isError: true },
    { type: 'text_delta', delta: 'Save declined' },
  ]);
});

it('advertises just search_tools in discovery mode and retires the ticket on cancellation', async () => {
  const { services, binding, dir, input, lifecycle, runId } = await host();
  const bridge = await callback({ lifecycle, toolExecutor: services.toolExecutor,
    resolvePrincipal: () => ({ id: 'host-owner' }), reportInternalError: createRouteTestErrors().reportInternalError });
  await services.bindAgentExecutor(binding, { mcpJsonInjection: bridge }).run(input);
  const request = await connect(dir);
  const first = await request('/next');
  expect(first.tools).toMatchObject([{ id: 'search_tools' }]);
  await request('/reply', { step: first.step, calls: [{ name: 'search_tools', input: { query: 'read document' } }] });
  const hits = await request('/result/' + first.step);
  expect(hits.results).toEqual([{ role: 'tool', name: 'search_tools', content: { hits: [{ id: 'read' }] } }]);
  await request('/reply', { step: hits.step, calls: [{ name: 'describe_tool', input: { id: 'read' } }] });
  expect((await request('/result/' + hits.step)).results).toMatchObject([{ content: { id: 'read', inputSchema: { type: 'object' } } }]);
  expect(bridge.calls).toEqual([]);
  await lifecycle.cancel({ runId });
  expect((await lifecycle.waitForTerminal({ runId })).state).toBe('cancelled');
  expect(await readdir(dir)).toEqual([]);
});

it('fails a silent driver with a specific error and releases the listener', async () => {
  const { services, binding, dir, input, lifecycle, runId, events } = await host(100);
  await services.bindAgentExecutor(binding).run(input);
  expect((await lifecycle.waitForTerminal({ runId })).state).toBe('failed');
  expect(events.filter(event => event.kind === 'error')).toMatchObject([{ payload: { error: { code: 'EXTERNAL_DRIVER_TIMEOUT' } } }]);
  expect(await readdir(dir)).toEqual([]);
});

it('rejects a disabled run before spawn and ignores run-supplied switches', async () => {
  const { services, binding, input, lifecycle, runId, spawn } = await host(5000, false);
  await expect(services.bindAgentExecutor(binding).run(input, { env: { JINI_EXTERNAL_DRIVER: '1' } }))
    .rejects.toMatchObject({ code: 'EXTERNAL_DRIVER_DISABLED' });
  expect((await lifecycle.get({ runId }))?.state).toBe('failed');
  expect(spawn).not.toHaveBeenCalled();
});
