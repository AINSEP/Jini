import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createRecordingObservability, createRecordingReporter } from '@jini-ai/core/errors/testing';
import { ok, type RouteErrorPorts } from '@jini-ai/core/contracts/server';
import type { ProxyProviderRegistration, ProxyRunContext } from '@jini-ai/core/contracts/agents/proxy-provider';
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { applyRequestTracking, getRouteRegistrationInventory, installRouteRegistrationGuard } from '@jini-ai/http-kit';
import { type RouteHostContext } from '@jini-ai/core/contracts/server';
import { createTestRouteHost } from '@jini-ai/core/contracts/server/testing';
import type { DetectedAgent } from '@jini-ai/agent-runtime';
import { composeJiniKernel, type JiniKernel } from '../compose-jini-kernel.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';
import { LOCAL_DAEMON_PRINCIPAL, projectDetectedAgent } from '../builtin-features.js';

/** L9 §4 builtin-features: the egress families actually REGISTER their routes when activated (a
 *  feature whose `http` hook silently registered nothing used to pass), principals are pinned,
 *  and the agent projection omits absent optional fields. */
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/** Host-bound ports the egress features require; the preset ships no implementation of its own. */
const egressPorts = {
  modelProxy: { toolTurns: { anthropic: vi.fn(), openai: vi.fn(), azure: vi.fn(), google: vi.fn(), ollama: vi.fn() }, providers: [] },
  research: { baseUrlGuard: { validate: vi.fn(() => null) } },
};

async function routesFor(features: Record<string, true>, storage: 'memory' | 'sqlite' = 'memory', featureOptions: object = egressPorts): Promise<string[]> {
  const app = express();
  installRouteRegistrationGuard({ app });
  const adapter: RouteHostContext = createTestRouteHost();
  const resolvedPortRef = { current: 0 };
  let dataDir: string | undefined;
  if (storage === 'sqlite') { dataDir = mkdtempSync(join(tmpdir(), 'jini-mounts-')); cleanups.push(() => rmSync(dataDir!, { recursive: true, force: true })); }
  const kernel: JiniKernel = await composeJiniKernel({ app, adapter, resolvedPortRef, security: { mode: 'host' }, profile: 'agent-core-v1', osPorts: nodeOsPorts,
    storage: storage === 'memory' ? { kind: 'memory' } : { kind: 'sqlite', open: (file: string) => new Database(file) as never, dataDir: dataDir! },
    capabilities: { 'net:egress': true }, features, featureOptions } as never);
  cleanups.push(() => kernel.close());
  expect(kernel.activation.active.map(r => r.id)).toEqual(expect.arrayContaining(Object.keys(features)));
  return getRouteRegistrationInventory({ app }).map(r => `${r.method.toUpperCase()} ${r.path}`);
}

async function proxyListener(
  { provider, errors }: { provider: ProxyProviderRegistration; errors: RouteErrorPorts },
  { before }: { before?: express.RequestHandler } = {},
): Promise<(path: string, body?: object) => Promise<Response>> {
  const app = express();
  const trackRequest = errors.observability.trackRequest;
  if (trackRequest) applyRequestTracking({ app, observability: { trackRequest } });
  if (before) app.use(before);
  const kernel = await composeJiniKernel({
    app, adapter: { ...createTestRouteHost(), errors }, resolvedPortRef: { current: 0 },
    security: { mode: 'host' }, profile: 'agent-core-v1', storage: { kind: 'memory' }, osPorts: nodeOsPorts,
    capabilities: { 'net:egress': true }, features: { modelProxy: true },
    featureOptions: { modelProxy: { ...egressPorts.modelProxy, providers: [provider] } },
  });
  cleanups.push(() => kernel.close());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const { port } = server.address() as { port: number };
  return (path, body = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

const receiptId = 'ERR-AAAA-BBBB-CCCC-0001';
const proxyDelta = { type: 'text_delta' as const, delta: 'fixture provider bytes' };
const proxyEnd = { type: 'end' as const, reason: 'stop' as const };
function frame(cursor: string, data: typeof proxyDelta | typeof proxyEnd): string {
  return `id: ${cursor}\nevent: ${data.type}\ndata: ${JSON.stringify({ opaqueCursor: cursor, kind: data.type, data })}\n\n`;
}

it('serves fixed and parameterized proxy paths over the real built-in listener with matching incident references', async () => {
  const { reporter, reports } = createRecordingReporter({ ids: [receiptId], iso: '2026-01-01T00:00:00Z' });
  const { observability } = createRecordingObservability();
  const end = vi.fn();
  const provider: ProxyProviderRegistration = {
    id: 'fixture', parse: input => {
      if (typeof input === 'object' && input !== null && 'fail' in input) throw new Error('private provider parser');
      return ok({ value: input });
    },
    run: vi.fn(async (_input: unknown, ctx: ProxyRunContext) => { ctx.onEvent(proxyDelta); ctx.onEvent(proxyEnd); }),
  };
  const post = await proxyListener({ provider, errors: { reporter, observability: { ...observability, trackRequest: () => ({ end }) } } });
  for (const path of ['/api/proxy/fixture/stream', '/api/proxy/%66ixture/stream']) {
    const response = await post(path);
    expect([response.status, await response.text()]).toEqual([200, frame('0', proxyDelta) + frame('1', proxyEnd)]);
  }
  expect(provider.run).toHaveBeenCalledTimes(2);
  const failure = await post('/api/proxy/%66ixture/stream', { fail: true });
  const body = await failure.json();
  expect(failure.status).toBe(500);
  expect(body).toMatchObject({ error: { code: 'INTERNAL_ERROR', requestId: receiptId, message: expect.any(String) } });
  expect(JSON.stringify(body)).not.toContain('private provider parser');
  expect(reports.map(report => report.context.incidentId)).toEqual([receiptId]);
  expect(end.mock.calls).toEqual([
    [{ statusCode: 200, routePattern: '/api/proxy/fixture/stream' }],
    [{ statusCode: 200, routePattern: '/api/proxy/:provider/stream' }],
    [{ statusCode: 500, routePattern: '/api/proxy/:provider/stream' }],
  ]);
});

it('uses the injected reporter when the built-in proxy socket fails after its first frame', async () => {
  const { reporter, entries, reports } = createRecordingReporter({ ids: [receiptId], iso: '2026-01-01T00:00:00Z' });
  const { observability } = createRecordingObservability();
  let release!: () => void;
  const sendSecond = new Promise<void>(resolve => { release = resolve; });
  const fault = new Error('fixture write failed');
  const post = await proxyListener({ errors: { reporter, observability }, provider: {
    id: 'fixture', parse: value => ok({ value }),
    run: async (_input, ctx) => { ctx.onEvent(proxyDelta); await sendSecond; ctx.onEvent(proxyEnd); },
  } }, { before: (_req, res, next) => {
    const write = res.write.bind(res);
    vi.spyOn(res, 'write').mockImplementationOnce((...args) => write(...args)).mockImplementationOnce(() => { throw fault; });
    next();
  } });
  try {
    const response = await post('/api/proxy/fixture/stream');
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(frame('0', proxyDelta));
    release();
    await expect(reader.read()).rejects.toMatchObject({ name: 'TypeError', cause: { code: 'UND_ERR_SOCKET' } });
    expect(entries.map(entry => entry.meta?.step)).toEqual(['Write response']);
    expect(reports.map(report => [report.context.incidentId, report.error])).toEqual([[receiptId, fault]]);
  } finally { release(); }
});

describe('egress feature mounts', () => {
  it('connectors registers its auth and storage routes', async () => {
    const routes = await routesFor({ connectors: true });
    expect(routes).toEqual(expect.arrayContaining(['POST /api/connectors/auth/signin', 'GET /api/connectors/storage/:key']));
  });
  it('research registers its search route', async () => {
    expect(await routesFor({ research: true })).toContain('POST /api/research/search');
  });
  // REGRESSION: the preset must not fall back to its own provider/guard implementations.
  it.each([['modelProxy', 'featureOptions.modelProxy'], ['research', 'featureOptions.research']])(
    '%s refuses to activate without its host-bound port', async (feature, optionPath) => {
      await expect(routesFor({ [feature]: true }, 'memory', {})).rejects.toThrow(`"${optionPath}" was not supplied`);
    });
});

describe('principals and agent projection', () => {
  it('pins the built-in tool principal', () => {
    expect(LOCAL_DAEMON_PRINCIPAL).toEqual({ id: 'local-daemon' });
  });
  it('omits absent optional fields and keeps present ones (including false)', () => {
    const minimal = { id: 'x', name: 'X', available: true, models: [{ id: 'm', label: 'M' }], modelsSource: 'static' } as unknown as DetectedAgent;
    expect(projectDetectedAgent(minimal)).toStrictEqual({ id: 'x', name: 'X', available: true, models: [{ id: 'm', label: 'M' }], modelsSource: 'static' });
    const full = { ...minimal, version: '1.2', authStatus: 'ok', supportsConcreteModelSelection: false, supportsCustomModel: false,
      models: [{ id: 'm', label: 'M', identityKind: 'alias', resolvedId: 'm-1', defaultReasoning: 'xhigh', extra: 'dropped' }], modelCatalog: { a: 1 }, defaultModelResolution: { b: 2 },
      reasoningOptions: [{ id: 'r', label: 'R', hidden: true }], defaultReasoning: 'medium', diagnostics: [{ message: 'needs login' }] } as unknown as DetectedAgent;
    expect(projectDetectedAgent(full)).toStrictEqual({ id: 'x', name: 'X', available: true, version: '1.2', authStatus: 'ok',
      models: [{ id: 'm', label: 'M', identityKind: 'alias', resolvedId: 'm-1', defaultReasoning: 'xhigh' }], modelCatalog: { a: 1 }, defaultModelResolution: { b: 2 },
      supportsConcreteModelSelection: false, reasoningOptions: [{ id: 'r', label: 'R' }], defaultReasoning: 'medium', modelsSource: 'static', supportsCustomModel: false, diagnostic: 'needs login' });
  });
});
