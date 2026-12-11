import * as Daemon from '@jini-ai/daemon';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import { definePack, ToolInputError, type ToolRegistration } from '@jini-ai/core';
import { getRouteRegistrationInventory, installRouteRegistrationGuard } from '@jini-ai/http-kit';
import { createLocalSameOriginPolicy, type RouteHostContext } from '@jini-ai/core/contracts/server';
import { createRecordingObservability, createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createTestRouteHost } from '@jini-ai/core/contracts/server/testing';

import { composeJiniKernel, type JiniKernel } from '../compose-jini-kernel.js';
import { createBuiltInFeatures } from '../builtin-features.js';
import { defineJiniFeature } from '../feature.js';
import { egressFeatureOptions } from './fixtures/host-egress-ports.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

/**
 * Integration suite for the one composition path. Nothing is mocked: every test builds a real
 * Express app, a real kernel (sqlite or memory), and real feature packs — it simply never opens a
 * listener, which is exactly the property that distinguishes `composeJiniKernel` from
 * `createLocalNodeDaemon`.
 */

const tempDirs: string[] = [];
function makeTempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jini-compose-test-'));
  tempDirs.push(dir);
  return dir;
}

const kernels: JiniKernel[] = [];
async function compose(config: Omit<Parameters<typeof composeJiniKernel>[0], 'app' | 'adapter' | 'resolvedPortRef'> & { app?: Express; adapter?: RouteHostContext }) {
  const app = config.app ?? express();
  installRouteRegistrationGuard({ app });
  const adapter = config.adapter ?? createTestRouteHost();
  const kernel = await composeJiniKernel({ resolvedPortRef: { current: 4000 }, ...config, featureOptions: { ...egressFeatureOptions, ...config.featureOptions }, app, adapter });
  kernels.push(kernel);
  return { app, kernel };
}

afterEach(async () => {
  while (kernels.length > 0) await kernels.pop()!.close();
  while (tempDirs.length > 0) {
    try {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    } catch {
      /* best-effort temp cleanup */
    }
  }
});

function makeTool(id: string): ToolRegistration {
  return { descriptor: { id }, handler: async () => 'ok', policy: { authorize: () => 'allow' } };
}

const paths = (app: Express) => getRouteRegistrationInventory({ app }).map((r) => `${r.method} ${r.path}`);

describe('the Route-vs-Tool Gap, closed structurally', () => {
  it("a disabled feature's TOOLS are absent from the registry, not merely its routes unmounted", async () => {
    const { app, kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: { daemonStatus: { requestShutdown: () => undefined } },
      features: { terminal: false },
    });

    // The route is gone, as a route-level switch would also have achieved…
    expect(paths(app).some((p) => p.includes('/api/terminals'))).toBe(false);
    // …and so is the tool, which a route-level switch would NOT have achieved. Before `Pack.tools`,
    // `jini.terminal.create` was registered in a separate step and stayed reachable through the
    // always-mounted POST /api/delegated-tool-calls.
    expect(kernel.base.registry.has({ toolId: 'terminal.create' })).toBe(false);
    // The delegated-tool door is still open — that is the point. It just has nothing to open onto.
    expect(paths(app)).toContain('POST /api/delegated-tool-calls');
  });

  it('and with the same feature enabled, BOTH the tool and the routes appear', async () => {
    const { app, kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: { daemonStatus: { requestShutdown: () => undefined } },
    });

    expect(kernel.base.registry.has({ toolId: 'terminal.create' })).toBe(true);
    expect(paths(app)).toContain('POST /api/terminals');
  });

  it('the same holds for daemonDb: disabling it removes all three daemon.db.* tools', async () => {
    const { app, kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: { daemonStatus: { requestShutdown: () => undefined } },
      features: { daemonDb: false },
    });

    for (const id of ['daemon.db.inspect', 'daemon.db.verify', 'daemon.db.vacuum']) {
      expect(kernel.base.registry.has({ toolId: id })).toBe(false);
    }
    expect(paths(app).some((p) => p.includes('/api/daemon/db'))).toBe(false);
  });

  it('a tool removed by a capability denial is likewise absent — the coarse switch reaches tools too', async () => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: { daemonStatus: { requestShutdown: () => undefined } },
      capabilities: { 'host:exec': false },
    });

    expect(kernel.base.registry.has({ toolId: 'terminal.create' })).toBe(false);
    expect(kernel.activation.active.map((r) => r.id)).not.toContain('terminal');
    expect(kernel.activation.active.map((r) => r.id)).not.toContain('hostTools');
  });
});

describe('shared kernel resources', () => {
  it("health's readiness probe still works with daemonDb disabled — the sqlite connection belongs to the kernel, not to either feature", async () => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: { daemonStatus: { requestShutdown: () => undefined } },
      features: { daemonDb: false, toolCatalog: false },
    });

    // The regression this pins: if `daemonDb` had owned the connection, turning it off would leave
    // the readiness probe with nothing to check — and a readiness probe that stops probing still
    // answers 200, which is strictly worse than the coupling it was meant to remove.
    expect(kernel.base.sqlite).not.toBeNull();
    expect(kernel.base.sqlite!.connection.open).toBe(true);
    expect(kernel.activation.active.map((r) => r.id)).toContain('health');
  });

  it('closeBase() closes the shared connection exactly once, and is idempotent', async () => {
    const dataDir = makeTempDataDir();
    const app = express();
    installRouteRegistrationGuard({ app });
    const kernel = await composeJiniKernel({
        security: { mode: 'host' },
        app,
      adapter: createTestRouteHost(), resolvedPortRef: { current: 4000 },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir },
      profile: 'local-daemon-v1',
      featureOptions: { ...egressFeatureOptions, daemonStatus: { requestShutdown: () => undefined } },
    });

    const connection = kernel.base.sqlite!.connection;
    expect(connection.open).toBe(true);
    await kernel.closeBase();
    await kernel.closeBase();
    expect(connection.open).toBe(false);
  });

  it('memory storage opens no sqlite handle at all', async () => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1' });
    expect(kernel.base.sqlite).toBeNull();
  });

  it('a feature needing a real database file fails loudly under memory storage rather than half-mounting', async () => {
    await expect(
      compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
        profile: 'agent-core-v1',
        capabilities: { 'db:admin': true },
        features: { daemonDb: true },
      }),
    ).rejects.toThrow(/feature "daemonDb" needs sqlite storage but this composition uses memory storage/);
  });
});

describe('JINI_ALLOWED_ORIGINS validation', () => {
  // Regression guard: a malformed `JINI_ALLOWED_ORIGINS` used to go undetected at boot under the
  // explicit `security: { mode: 'host' }` (the two `configuredAllowedOrigins({ config, env })` calls that used
  // to be the only validation live inside `security.mode === 'sidecar-strict' | 'jini-local'`
  // branches only), and would instead throw on whichever request happened to be first to reach
  // `isLocalSameOrigin` — see `origin-validation.ts`'s own doc for the full failure history. This
  // pins that composition itself now fails fast, before a listener ever opens, regardless of mode.
  it('fails composition (not just a later request) on a malformed JINI_ALLOWED_ORIGINS entry', async () => {
    await expect(
      compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
        profile: 'agent-core-v1',
        env: { ...process.env, JINI_ALLOWED_ORIGINS: 'ftp://example.com' },
      }),
    ).rejects.toThrow(/JINI_ALLOWED_ORIGINS has 1 invalid entry.*ftp:\/\/example\.com/);
  });

  it('composes normally when JINI_ALLOWED_ORIGINS is unset or entirely valid', async () => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      env: { ...process.env, JINI_ALLOWED_ORIGINS: 'https://example.com' },
    });
    expect(kernel).toBeDefined();
  });
});

describe('profiles', () => {
  it('local-daemon-v1 composes exactly the historical daemon surface', async () => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() }, profile: 'local-daemon-v1', featureOptions: { daemonStatus: { requestShutdown: () => undefined } } });

    expect(kernel.activation.active.map((r) => r.id)).toEqual([
      'health',
      'runs',
      'agents',
      'hostTools',
      'modelProxy',
      'activeContext',
      'terminal',
      'daemonDb',
      'toolCatalog',
      'delegatedToolCalls',
      'connectors',
      'research',
      'daemonStatus',
    ]);
  });

  it('local-daemon-v1 leaves the never-wired families and remote injection off', async () => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() }, profile: 'local-daemon-v1', featureOptions: { daemonStatus: { requestShutdown: () => undefined } } });
    const inactive = kernel.activation.inactive.map((r) => r.id);
    expect(inactive).toEqual(expect.arrayContaining(['memory', 'media', 'frontendSessions']));
  });

  it('agent-core-v1 composes only the run-transport contract', async () => {
    const { app, kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1' });

    expect(kernel.activation.active.map((r) => r.id)).toEqual(['health', 'runs', 'agents', 'delegatedToolCalls']);
    expect(paths(app)).toContain('POST /api/runs');
    expect(paths(app)).toContain('POST /api/delegated-tool-calls');
    expect(paths(app).some((p) => p.includes('/api/terminals'))).toBe(false);
    expect(paths(app).some((p) => p.includes('/api/proxy'))).toBe(false);
    expect(kernel.base.registry.list({})).toEqual([]);
  });

  it('defaults to agent-core-v1 when no profile is named', async () => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' } });
    expect(kernel.activation.active.map((r) => r.id)).toEqual(['health', 'runs', 'agents', 'delegatedToolCalls']);
  });
});

describe('mounting order', () => {
  it('mounts probe routes before the body parser and api routes, and status routes last', async () => {
    const { app } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() }, profile: 'local-daemon-v1', featureOptions: { daemonStatus: { requestShutdown: () => undefined } } });
    const mounted = paths(app);

    const health = mounted.indexOf('GET /api/health');
    const runs = mounted.indexOf('POST /api/runs');
    const status = mounted.indexOf('GET /api/daemon/status');

    expect(health).toBeGreaterThanOrEqual(0);
    expect(health).toBeLessThan(runs);
    expect(runs).toBeLessThan(status);
    // The status family mounts more than one route (status + shutdown), so the assertion is that
    // NOTHING outside that family registers after it — not that its first route is literally last.
    expect(mounted.slice(status).every((p) => p.includes('/api/daemon/'))).toBe(true);
  });

  it('runs onAfterApiRoutes between the api and status phases, with the kernel base already built', async () => {
    const order: string[] = [];
    const app = express();
    installRouteRegistrationGuard({ app });
    await composeJiniKernel({
        security: { mode: 'host' },
        app,
      adapter: createTestRouteHost(), resolvedPortRef: { current: 4000 },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: { ...egressFeatureOptions, daemonStatus: { requestShutdown: () => undefined } },
      onAfterApiRoutes: (mountedApp, _daemon, base) => {
        // `base` is passed explicitly precisely because the returned kernel does not exist yet.
        order.push(base.sqlite === null ? 'no-sqlite' : 'has-sqlite');
        order.push(paths(mountedApp).includes('POST /api/runs') ? 'after-api' : 'before-api');
        order.push(paths(mountedApp).includes('GET /api/daemon/status') ? 'after-status' : 'before-status');
      },
    }).then((k) => kernels.push(k));

    expect(order).toEqual(['has-sqlite', 'after-api', 'before-status']);
  });
});

it('reports one incident per kernel and delegated execution and keeps validation a refusal', async () => {
  const ids = ['ERR-AAAA-BBBB-CCCC-0001', 'ERR-AAAA-BBBB-CCCC-0002'];
  const { reporter, reports } = createRecordingReporter({ ids, iso: '2026-01-01T00:00:00Z' });
  const { observability } = createRecordingObservability();
  const privateDetail = 'private kernel tool state';
  const bad = { ...makeTool('fixture.broken'), handler: async () => { throw new Error(privateDetail); } };
  const invalid = { ...makeTool('fixture.invalid'), handler: async () => { throw new ToolInputError({ message: 'Supply a title.' }); } };
  const { app, kernel } = await compose({
    security: { mode: 'host' }, storage: { kind: 'memory' }, osPorts: nodeOsPorts,
    toolRegistrations: [bad, invalid], adapter: { ...createTestRouteHost(), errors: { reporter, observability } },
    featureOptions: { delegatedToolCalls: { resolvePrincipal: () => ({ id: 'test-principal' }) } },
  });
  const { run } = await kernel.base.lifecycle.start({ contextRef: 'test' });
  const { toolExecutor } = kernel.base;
  const direct = await toolExecutor.execute({ principal: { id: 'test-principal' }, run, toolId: 'fixture.broken', input: {} });
  expect(direct).toMatchObject({ status: 'failed', errorId: ids[0], error: expect.stringContaining(ids[0]!) });
  expect(toolExecutor.getAuditRecord({ executionId: direct.executionId })?.events.at(-1)?.detail).toBe(direct.error);
  expect(JSON.stringify(direct)).not.toContain(privateDetail);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    const invoke = (toolId: string) => fetch(`http://127.0.0.1:${port}/api/delegated-tool-calls`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runId: run.id, toolUseId: toolId, toolId, input: {} }),
    });
    const failure = await invoke('fixture.broken');
    const body = await failure.json();
    expect(failure.status).toBe(500);
    expect(body).toMatchObject({ error: { requestId: ids[1], message: expect.stringContaining(ids[1]!) } });
    expect(JSON.stringify(body)).not.toContain(privateDetail);
    const refusal = await invoke('fixture.invalid');
    expect([refusal.status, await refusal.json()]).toEqual([400, { error: { code: 'BAD_REQUEST', message: 'Supply a title.' } }]);
    expect(reports.map(report => report.context.incidentId)).toEqual(ids);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it('reports a rejected event-log eviction once and keeps later runs available', async () => {
  const id = 'ERR-AAAA-BBBB-CCCC-0001';
  const { reporter, reports, entries } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
  const { observability } = createRecordingObservability();
  const failure = new Error('private event log path');
  const { kernel } = await compose({
    security: { mode: 'host' }, storage: { kind: 'memory' }, osPorts: nodeOsPorts,
    adapter: { ...createTestRouteHost(), errors: { reporter, observability } },
    lifecycle: { maxTerminalRuns: 0, dropEventsOnEviction: true },
  });
  const { lifecycle, eventLog } = kernel.base;
  vi.spyOn(eventLog, 'drop').mockRejectedValueOnce(failure);
  const { run } = await lifecycle.start({ contextRef: 'evicted' });
  await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
  await vi.waitFor(() => expect(reports.map(report => [report.context.incidentId, report.error])).toEqual([[id, failure]]));
  expect(entries[0]?.meta).toMatchObject({ step: 'event-log-drop' });
  expect(reports[0]?.context.attributes).toMatchObject({ runId: run.id });
  const next = await lifecycle.start({ contextRef: 'still-available' });
  expect(await lifecycle.get({ runId: next.run.id })).toMatchObject({ state: 'running' });
});

it.each(['succeeded', 'failed', 'cancelled'] as const)('settles one agent observation for a terminal %s run', async state => {
  const { reporter } = createRecordingReporter({ ids: [], iso: '2026-01-01T00:00:00Z' });
  const { observability } = createRecordingObservability();
  const end = vi.fn();
  const trackAgentRun = vi.fn(() => ({ run: <T>(work: () => T) => work(), end }));
  const original = Daemon.createDaemonRunServices;
  const fakeLaunch = vi.spyOn(Daemon, 'createDaemonRunServices').mockImplementation((required, optional) =>
    original(required, { ...optional, makeAgentExecutor: ({ lifecycle }) => ({
      run: async ({ runId }) => {
        const finish = { runId, status: state, code: state === 'succeeded' ? 0 : 1, signal: null, resumable: false };
        await Promise.all([lifecycle.finish(finish), lifecycle.finish(finish)]);
      },
      sendUserMessage: async () => 'not-running',
      claimUserMessages: () => [],
    }) }));
  try {
    const { kernel } = await compose({
      security: { mode: 'host' }, storage: { kind: 'memory' }, osPorts: nodeOsPorts,
      adapter: { ...createTestRouteHost(), errors: { reporter, observability: { ...observability, trackAgentRun } } },
    });
    const { run } = await kernel.base.lifecycle.start({ contextRef: 'test' });
    await kernel.base.agentExecutor.run({ runId: run.id, agentId: 'fixture-agent', prompt: 'private prompt', cwd: '.' });
    await vi.waitFor(() => expect(end.mock.calls).toEqual([[{ status: state === 'cancelled' ? 'canceled' : state }]]));
    expect(trackAgentRun.mock.calls).toEqual([[{ runId: run.id }]]);
  } finally { fakeLaunch.mockRestore(); }
});

it.each([false, true])('keeps the agent’s tracked span available while dispatch is live (supplied=%s)', async supplied => {
  const { reporter } = createRecordingReporter({ ids: [], iso: '2026-01-01T00:00:00Z' });
  const { observability } = createRecordingObservability();
  const ids = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  const unsampled = `00-${ids.traceId}-${ids.spanId}-00`;
  const activeTraceparent = () => scoped ? unsampled : undefined;
  let scoped = false;
  const trackAgentRun = () => ({
    run<T>(work: () => T): T {
      scoped = true;
      try { return work(); } finally { scoped = false; }
    },
    end() {},
  });
  const captured = vi.fn();
  const original = Daemon.createDaemonRunServices;
  const fakeLaunch = vi.spyOn(Daemon, 'createDaemonRunServices').mockImplementation((required, optional) =>
    original(required, { ...optional, makeAgentExecutor: ({ lifecycle }) => ({
      run: async ({ runId }) => {
        captured(lifecycle.activeTraceparent?.({ runId }));
        await lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: false });
      },
      sendUserMessage: async () => 'not-running',
      claimUserMessages: () => [],
    }) }));
  try {
    const { kernel } = await compose({
      security: { mode: 'host' }, storage: { kind: 'memory' }, osPorts: nodeOsPorts,
      adapter: { ...createTestRouteHost(), errors: { reporter, observability: { ...observability, trackAgentRun, activeTraceIds: () => scoped ? ids : undefined,
        ...(supplied ? { activeTraceparent } : {}),
      } } },
    });
    const { lifecycle, agentExecutor } = kernel.base;
    const { run } = await lifecycle.start({ contextRef: 'observed-run' });
    await agentExecutor.run({ runId: run.id, agentId: 'fixture-agent', prompt: 'question', cwd: '.' });
    expect(captured).toHaveBeenCalledExactlyOnceWith(supplied ? unsampled : `00-${ids.traceId}-${ids.spanId}-01`);
    expect(lifecycle.activeTraceparent?.({ runId: run.id })).toBeUndefined();
  } finally {
    fakeLaunch.mockRestore();
  }
});

describe('tools', () => {
  it('registers feature tools first, then host tools — so a collision names the host id', async () => {
    await expect(
      compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
        profile: 'local-daemon-v1',
      featureOptions: { daemonStatus: { requestShutdown: () => undefined } },
        toolRegistrations: [makeTool('terminal.create')],
      }),
    ).rejects.toThrow(/"terminal\.create" is already registered/);
  });

  it.each([false, true])('seeds the model catalog from the completed registry with stock tool opt-in=%s', async exposeToModel => {
    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: {
        daemonStatus: { requestShutdown: () => undefined },
        ...(exposeToModel ? { terminal: { exposeToModel: true }, daemonDb: { exposeToModel: true } } : {}),
      },
      toolRegistrations: [makeTool('product.publish')],
    });

    // `afterTools` runs once every source has registered; a catalog seeded during the catalog
    // feature's own `tools` would have missed everything registered after it.
    const rows = kernel.base.sqlite!.connection.prepare('SELECT id FROM tool_catalog').all() as { id: string }[];
    const ids = rows.map((r) => r.id);
    expect(ids).toContain('product.publish');
    expect(kernel.base.registry.has({ toolId: 'product.publish' })).toBe(true);
    // Hiding a command from model discovery must not remove its trusted registration or its policy.
    for (const toolId of ['terminal.create', 'daemon.db.inspect', 'daemon.db.verify', 'daemon.db.vacuum']) {
      expect(kernel.base.registry.has({ toolId }), toolId).toBe(true);
      expect(ids.includes(toolId), toolId).toBe(exposeToModel);
    }
  });

  it('a caller pack contributes its tools through the same registry (Pack.tools reaches third-party packs)', async () => {
    const productPack = definePack({
      name: 'product',
      deps: [],
      services: () => ({}),
      }, {
      tools: () => [makeTool('product.fromPack')],
    });

    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      packs: [productPack],
    });

    expect(kernel.base.registry.has({ toolId: 'product.fromPack' })).toBe(true);
  });
});

describe('product features use the same gate', () => {
  const productFeature = defineJiniFeature({
    id: 'product.reports',
    provides: ['net:egress'],
    compose: () => ({
      pack: definePack({
        name: 'product.reports',
        deps: [],
        services: () => ({}),
        }, {
        tools: () => [makeTool('product.report')],
        http: ({ app }) => (app as Express).get('/api/product/reports', (_req, res) => res.json({ ok: true })),
      }),
    }),
  });

  it('is inert until its capability is granted AND it is named', async () => {
    const { app, kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      extraFeatures: [productFeature],
    });

    expect(kernel.base.registry.has({ toolId: 'product.report' })).toBe(false);
    expect(paths(app)).not.toContain('GET /api/product/reports');
  });

  it('mounts atomically once both are satisfied', async () => {
    const { app, kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      extraFeatures: [productFeature],
      capabilities: { 'net:egress': true },
      features: { 'product.reports': true },
    });

    expect(kernel.base.registry.has({ toolId: 'product.report' })).toBe(true);
    expect(paths(app)).toContain('GET /api/product/reports');
  });

  it('is refused by the same capability rule as a built-in', async () => {
    await expect(
      compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
        profile: 'agent-core-v1',
        extraFeatures: [productFeature],
        features: { 'product.reports': true },
      }),
    ).rejects.toThrow(/feature "product\.reports" was explicitly enabled but requires denied capability \[net:egress\]/);
  });
});

/**
 * The one block in this file that opens a socket, and only because it has to: `sidecar-strict`'s
 * two gates are request-time middleware, so neither the 401/503 refusals nor the origin guard's
 * resolved-port lookup exists until a real request runs through the assembled app. This mode had no
 * end-to-end coverage at all before 2026-07-29 — the gap the package's own function-coverage gate
 * was already reporting on `main`.
 */
describe('security: sidecar-strict', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop()!;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  async function bootStrict(env: NodeJS.ProcessEnv, exemptPaths?: readonly string[]) {
    const app = express();
    installRouteRegistrationGuard({ app });
    const resolvedPortRef = { current: 0 };
    const kernel = await composeJiniKernel({
        app,
      adapter: { originPolicy: createLocalSameOriginPolicy({ port: () => resolvedPortRef.current, env, config: { allowedOriginsEnvVar: 'JINI_ALLOWED_ORIGINS', webPortEnvVar: 'JINI_WEB_PORT', bindHostEnvVar: 'JINI_BIND_HOST' } }) },
      resolvedPortRef,
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      env,
      security: {
        mode: 'sidecar-strict',
        host: '127.0.0.1',
        tokenEnvVar: 'SIDECAR_TOKEN',
        ...(exemptPaths === undefined ? {} : { exemptPaths }),
      },
    });
    kernels.push(kernel);
    const server = await new Promise<Server>((resolve, reject) => {
      const s = app.listen(0, '127.0.0.1');
      s.once('listening', () => resolve(s));
      s.once('error', reject);
    });
    servers.push(server);
    const address = server.address() as { port: number };
    resolvedPortRef.current = address.port;
    return `http://127.0.0.1:${address.port}`;
  }

  it('refuses a loopback caller that presents no token — a co-resident process is the threat model', async () => {
    const url = await bootStrict({ SIDECAR_TOKEN: 'sidecar-secret' });
    const res = await fetch(`${url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contextRef: 'x' }),
    });
    expect(res.status).toBe(401);
  });

  it('admits the same caller once it presents the token, and the origin guard then reads the resolved port', async () => {
    const url = await bootStrict({ SIDECAR_TOKEN: 'sidecar-secret' });
    const res = await fetch(`${url}/api/runs`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer sidecar-secret',
        origin: url,
      },
      body: JSON.stringify({ contextRef: 'x' }),
    });
    expect(res.status).toBe(201);
  });

  it('still rejects a cross-origin caller holding a valid token — the two gates are independent', async () => {
    const url = await bootStrict({ SIDECAR_TOKEN: 'sidecar-secret' });
    const res = await fetch(`${url}/api/runs`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer sidecar-secret',
        origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ contextRef: 'x' }),
    });
    expect(res.status).toBe(403);
  });

  it('fails closed with 503 when the token env var is unset, rather than serving unauthenticated callers', async () => {
    const url = await bootStrict({});
    const res = await fetch(`${url}/api/runs`, { method: 'POST' });
    expect(res.status).toBe(503);
  });

  it('leaves probe-phase routes reachable with no token at all — monitoring never needs a secret', async () => {
    const url = await bootStrict({ SIDECAR_TOKEN: 'sidecar-secret' });
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
  });

  it('honors an explicit exemptPaths hole in the gate', async () => {
    const url = await bootStrict({ SIDECAR_TOKEN: 'sidecar-secret' }, ['/api/runs/exempt-probe']);
    // Past the bearer gate (not 401), into route dispatch, which has no such route.
    expect((await fetch(`${url}/api/runs/exempt-probe`, { method: 'POST' })).status).toBe(404);
  });
});

describe('teardown', () => {
  it('disposeFeatures runs each active pack\'s dispose, in reverse order, exactly once', async () => {
    const order: string[] = [];
    const makeDisposable = (id: string) =>
      defineJiniFeature({
        id,
        provides: [],
        compose: () => ({
          pack: definePack({
            name: `test.${id}`,
            deps: [],
            services: () => ({}),
            }, {
            dispose: () => {
              order.push(id);
            },
          }),
        }),
      });

    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      extraFeatures: [makeDisposable('first'), makeDisposable('second')],
    });

    await kernel.disposeFeatures();
    await kernel.disposeFeatures();
    expect(order).toEqual(['second', 'first']);
  });

  it("close() disposes the CALLER's packs too — the kernel built their services, so the kernel releases them", async () => {
    const disposedCaller = vi.fn();
    const callerPack = definePack({
      name: 'caller.holdsAHandle',
      deps: [],
      // Stands in for the socket/timer/db handle a real caller pack opens here.
      services: () => ({ handle: { open: true } }),
      }, {
      dispose: disposedCaller,
    });

    const { kernel } = await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      packs: [callerPack],
    });

    await kernel.close();
    await kernel.close();
    expect(disposedCaller).toHaveBeenCalledTimes(1);
  });

  it("a failed composition disposes the caller's packs, whose services were already built", async () => {
    const disposedCaller = vi.fn();
    const callerPack = definePack({
      name: 'caller.holdsAHandle',
      deps: [],
      services: () => ({ handle: { open: true } }),
      }, {
      dispose: disposedCaller,
    });
    const exploding = defineJiniFeature({
      id: 'explodes',
      provides: [],
      compose: () => ({
        pack: definePack({
          name: 'test.explodes',
          deps: [],
          services: () => ({}),
          }, {
          http: () => {
            throw new Error('route mounting blew up');
          },
        }),
      }),
    });

    const app = express();
    installRouteRegistrationGuard({ app });
    await expect(
      composeJiniKernel({
        security: { mode: 'host' },
        app,
        adapter: createTestRouteHost(), resolvedPortRef: { current: 4000 },
        osPorts: nodeOsPorts, storage: { kind: 'memory' },
        profile: 'agent-core-v1',
        packs: [callerPack],
        extraFeatures: [exploding],
      }),
    ).rejects.toThrow('route mounting blew up');

    // `createDaemon` builds every caller pack's services before a single feature composes, so a
    // failure anywhere after that leaves them open unless this path releases them too.
    expect(disposedCaller).toHaveBeenCalledTimes(1);
  });

  it('a failed composition disposes what it built and closes the kernel base — no leaked handle', async () => {
    const dataDir = makeTempDataDir();
    const disposed = vi.fn();
    const exploding = defineJiniFeature({
      id: 'explodes',
      provides: [],
      compose: () => ({
        pack: definePack({
          name: 'test.explodes',
          deps: [],
          services: () => ({}),
          }, {
          http: () => {
            throw new Error('route mounting blew up');
          },
          dispose: disposed,
        }),
      }),
    });

    const app = express();
    installRouteRegistrationGuard({ app });
    await expect(
      composeJiniKernel({
        security: { mode: 'host' },
        app,
        adapter: createTestRouteHost(), resolvedPortRef: { current: 4000 },
        osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir },
        profile: 'local-daemon-v1',
      featureOptions: { ...egressFeatureOptions, daemonStatus: { requestShutdown: () => undefined } },
        extraFeatures: [exploding],
      }),
    ).rejects.toThrow('route mounting blew up');

    expect(disposed).toHaveBeenCalledTimes(1);
    // Proven by reopening: a leaked handle would keep the file locked in this process.
    const reopened = new (await import('better-sqlite3')).default(join(dataDir, 'events.db'));
    expect(reopened.open).toBe(true);
    reopened.close();
  });

  it('an invalid selection fails before ANY resource is opened', async () => {
    const openSpy = vi.spyOn(await import('@jini-ai/daemon/store/event-log/sqlite'), 'openSqliteEventLog');
    try {
      await expect(
        compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
          profile: 'local-daemon-v1',
      featureOptions: { daemonStatus: { requestShutdown: () => undefined } },
          features: { nonexistent: true },
        }),
      ).rejects.toThrow(/unknown feature "nonexistent"/);
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });
});

describe('the built-in catalog', () => {
  it('declares every family exactly once, with a capability each', () => {
    const features = createBuiltInFeatures();
    const ids = features.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    // `health` is the deliberate exception: a liveness probe grants no authority.
    for (const feature of features) {
      if (feature.id === 'health') expect(feature.provides).toEqual([]);
      else expect(feature.provides.length).toBeGreaterThan(0);
    }
  });

  it('pairs every tool-bearing family with the delegated-tool route it is reachable through', () => {
    const features = createBuiltInFeatures();
    expect(features.find((f) => f.id === 'terminal')!.requires).toBeUndefined();
    expect(features.find((f) => f.id === 'delegatedToolCalls')!.requires).toEqual(['runs']);
  });
});

/** Every durable fixture uses the external host's installed SQLite driver. */
function openSqlite(file: string, settings: Database.Options = {}) { return new Database(file, settings); }

it('health keeps its kernel-owned handle when daemonDb and toolCatalog are independently toggled',async()=>{
 for(const features of [{daemonDb:false},{toolCatalog:false},{daemonDb:false,toolCatalog:false}]){
  const {kernel}=await compose({
      security: { mode: 'host' },
      osPorts: nodeOsPorts, storage:{kind:'sqlite',dataDir:makeTempDataDir(),open:openSqlite},profile:'local-daemon-v1',featureOptions:{daemonStatus:{requestShutdown:()=>undefined}},features});
  expect(kernel.activation.active.map(feature=>feature.id)).toContain('health');
  expect(kernel.base.sqlite!.connection.open).toBe(true);
  expect(kernel.base.sqlite!.connection.pragma('quick_check')).toEqual([{quick_check:'ok'}]);
 }
});

// REGRESSION: fails if composeJiniKernel restores config.security ?? { mode: 'host' }.
it('rejects omitted security before any storage resource is read', async () => {
  const app = express();
  const config = {
    app,
    adapter: createTestRouteHost(), resolvedPortRef: { current: 0 },
    get storage(): { kind: 'memory' } { throw new Error('storage was opened'); },
  };
  // @ts-expect-error Security is deliberately omitted to exercise untyped callers at runtime.
  await expect(composeJiniKernel(config)).rejects.toThrow('an explicit supported security mode is required');
});

// REGRESSION: fails if the supported-mode validation at composition entry is removed.
it('rejects unknown security modes before any storage resource is read', async () => {
  const app = express();
  const config = {
    app,
    adapter: createTestRouteHost(), resolvedPortRef: { current: 0 },
    security: { mode: 'unknown' },
    get storage(): { kind: 'memory' } { throw new Error('storage was opened'); },
  };
  // @ts-expect-error An unknown wire value is deliberately supplied to exercise runtime validation.
  await expect(composeJiniKernel(config)).rejects.toThrow('an explicit supported security mode is required');
});

describe('L039a composition phase pins', () => {
  it.each(['host', 'jini-local', 'sidecar-strict'] as const)(
    'registers tools, afterTools, probe, api, caller hook and status in order (%s)', async (mode) => {
      const events: string[] = [];
      const extraFeatures = (['probe', 'api', 'status'] as const).map((phase) => defineJiniFeature({
        id: `pin-${phase}`, phase, provides: [],
        compose: ({ kernel }) => ({
          pack: definePack({ name: `pin-${phase}`, deps: [], services: () => ({}), }, {
            tools: () => { events.push(`tools:${phase}`); return [makeTool(`pin.${phase}`)]; },
            http: () => { events.push(`http:${phase}`); },
          }),
          afterTools: () => {
            expect(kernel.registry.list({}).map(({ id }) => id)).toEqual(['pin.probe', 'pin.api', 'pin.status', 'pin.host', 'pin.caller']);
            events.push(`after:${phase}`);
          },
        }),
      }));
      const pack = definePack({ name: 'pin-caller', deps: [], services: () => ({}) }, {
        tools: () => [makeTool('pin.caller')],
      });
      await compose({ osPorts: nodeOsPorts, storage: { kind: 'memory' }, env: { PIN_TOKEN: 'secret' },
        security: mode === 'sidecar-strict' ? { mode, host: '127.0.0.1', tokenEnvVar: 'PIN_TOKEN', exemptPaths: ['/api/callback'] }
          : mode === 'jini-local' ? { mode, host: '127.0.0.1', apiToken: { tokenEnvVar: 'PIN_TOKEN', disableEnvVar: 'PIN_DISABLE' } } : { mode },
        features: { runs: false, agents: false, delegatedToolCalls: false },
        extraFeatures, packs: [pack], toolRegistrations: [makeTool('pin.host')],
        onAfterApiRoutes: () => { events.push('caller'); },
      });
      expect(events).toEqual(['tools:probe', 'tools:api', 'tools:status', 'after:probe', 'after:api',
        'after:status', 'http:probe', 'http:api', 'caller', 'http:status']);
    },
  );
  it.each([true, false])('respects the host body-parser choice (%s)', async (installJsonBodyParser) => {
    const app = express();
    const use = vi.spyOn(app, 'use');
    await compose({ app, osPorts: nodeOsPorts, storage: { kind: 'memory' }, security: { mode: 'host' }, installJsonBodyParser,
      features: { runs: false, agents: false, delegatedToolCalls: false, health: false } });
    expect(use.mock.calls.length).toBe(installJsonBodyParser ? 1 : 0);
  });
  it('rejects an unsupported security mode before invalid origin or activation config', async () => {
    const config = { osPorts: nodeOsPorts, storage: { kind: 'memory' as const }, features: { typo: true },
      env: { JINI_ALLOWED_ORIGINS: 'ftp://invalid' }, security: { mode: 'unknown' } };
    await expect(compose(config as unknown as Parameters<typeof compose>[0]))
      .rejects.toThrow('an explicit supported security mode is required');
  });
});
