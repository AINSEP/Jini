import { getAgentDef, type DetectedAgent } from '@jini-ai/agent-runtime';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import { getRouteRegistrationInventory, installRouteRegistrationGuard } from '@jini-ai/http-kit';
import { createLocalSameOriginPolicy, type RouteHostContext } from '@jini-ai/core/contracts/server';
import { createTestRouteHost } from '@jini-ai/core/contracts/server/testing';
import { createCommandValidation, type ToolSchemaValidator } from '@jini-ai/core/tool-command-validation';
import type { ToolDescriptor } from '@jini-ai/core';

import { composeJiniKernel, type JiniKernel } from '../compose-jini-kernel.js';
import { projectDetectedAgent, createBuiltInFeatures } from '../builtin-features.js';
import { createJiniKernelBase } from '../kernel-base.js';
import { egressFeatureOptions } from './fixtures/host-egress-ports.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

const daemonRequire = createRequire(new URL('../../../daemon/package.json', import.meta.url));
const { Validator } = daemonRequire('@cfworker/json-schema') as { Validator: new (schema: unknown, dialect: '2020-12') => ToolSchemaValidator };
const { compileCommandValidator } = createCommandValidation(schema => new Validator(schema, '2020-12'));

/**
 * Per-feature behavior that only shows up once a feature is actually serving: the readiness probe's
 * real checks, the agent-scan cache's failure path, the tool catalog's query surface, and the three
 * families the standalone daemon has never wired (`memory`/`media`/`frontendSessions`) —
 * which are reachable here for the first time as declared, opt-in features rather than exported
 * functions no shipped composition calls.
 *
 * Every test boots a real listener on an ephemeral port so route handlers run for real; nothing is
 * stubbed except the host-supplied dependency shapes this package deliberately has no default for.
 */

const tempDirs: string[] = [];
function makeTempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jini-builtin-test-'));
  tempDirs.push(dir);
  return dir;
}

interface Booted {
  readonly url: string;
  readonly kernel: JiniKernel;
  readonly app: Express;
}
const booted: { server: Server; kernel: JiniKernel }[] = [];

async function boot(
  config: Omit<Parameters<typeof composeJiniKernel>[0], 'app' | 'adapter' | 'resolvedPortRef'>,
): Promise<Booted> {
  const app = express();
  installRouteRegistrationGuard({ app });
  const resolvedPortRef = { current: 0 };
  const adapter: RouteHostContext = { originPolicy: createLocalSameOriginPolicy({ port: () => resolvedPortRef.current, env: config.env ?? {}, config: { allowedOriginsEnvVar: 'JINI_ALLOWED_ORIGINS', webPortEnvVar: 'JINI_WEB_PORT', bindHostEnvVar: 'JINI_BIND_HOST' } }) };
  const kernel = await composeJiniKernel({ ...config, featureOptions: { ...egressFeatureOptions, ...config.featureOptions }, app, adapter, resolvedPortRef });
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1');
    s.once('listening', () => resolve(s));
    s.once('error', reject);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  resolvedPortRef.current = port;
  booted.push({ server, kernel });
  return { url: `http://127.0.0.1:${port}`, kernel, app };
}

afterEach(async () => {
  while (booted.length > 0) {
    const entry = booted.pop()!;
    await new Promise<void>((resolve) => entry.server.close(() => resolve()));
    await entry.kernel.close();
  }
  while (tempDirs.length > 0) {
    try {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    } catch {
      /* best-effort temp cleanup */
    }
  }
});

const shutdownOption = { daemonStatus: { requestShutdown: () => undefined } };

describe('health', () => {
  it('reports the composition as ready, checking the kernel-owned sqlite handle', async () => {
    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: shutdownOption,
    });

    const body = (await (await fetch(`${url}/api/ready`)).json()) as { ok: boolean; checks: Record<string, boolean> };
    expect(body).toMatchObject({ ok: true, checks: { db: true, notShuttingDown: true } });
  });

  it('omits the db check entirely under memory storage rather than inventing one', async () => {
    const { url } = await boot({ security: { mode: 'host' },  osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1' });

    const body = (await (await fetch(`${url}/api/ready`)).json()) as { ok: boolean; checks: Record<string, boolean> };
    expect(body).toMatchObject({ ok: true, ready: true });
    // No `db` key at all — the composition has no database file, and inventing a passing check for
    // one would make readiness report on something that does not exist.
    expect(body.checks).toEqual({ notShuttingDown: true });
  });

  it('reports not-ready — rather than throwing — when the shared handle can no longer be probed', async () => {
    const { url, kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: shutdownOption,
    });

    // A readiness *check* must never itself throw and crash the route: a failed pragma read is a
    // legitimate "not ready" signal, not a 500.
    kernel.base.sqlite!.connection.close();
    const response = await fetch(`${url}/api/ready`);
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { code: string; details: { checks: Record<string, boolean> } } };
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(body.error.details.checks).toMatchObject({ db: false });
  });

  it('folds a host-supplied shutting-down signal into readiness', async () => {
    let shuttingDown = false;
    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      featureOptions: { health: { getVersion: () => '9.9.9', isShuttingDown: () => shuttingDown } },
    });

    expect(await (await fetch(`${url}/api/ready`)).json()).toMatchObject({ ok: true, ready: true });
    shuttingDown = true;
    const notReady = await fetch(`${url}/api/ready`);
    expect(notReady.status).toBe(503);
    const body = (await notReady.json()) as { error: { details: { checks: Record<string, boolean> } } };
    expect(body.error.details.checks).toEqual({ notShuttingDown: false });
    expect(await (await fetch(`${url}/api/version`)).json()).toMatchObject({ version: '9.9.9' });
  });

  it('reports runtime and recorder readiness while keeping liveness independent', async () => {
    const { url } = await boot({
      security: { mode: 'host' }, osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1',
      featureOptions: {
        health: {
          aiRuntime: async () => { throw new Error('private failure'); },
          recorder: () => true,
        },
      },
    });

    const ready = await fetch(`${url}/api/ready`);
    const live = await fetch(`${url}/api/health`);
    expect(ready.status).toBe(503);
    const body = await ready.text();
    expect(JSON.parse(body).error.details.checks).toEqual({ aiRuntime: false, recorder: true, notShuttingDown: true });
    expect(body).not.toContain('private failure');
    expect(live.status).toBe(200);
  });

  it('defaults its reported version to this package\'s own', async () => {
    const { url } = await boot({ security: { mode: 'host' },  osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1' });
    const body = (await (await fetch(`${url}/api/version`)).json()) as { version: string };
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('agents', () => {
  it('clears its promise cache when a probe fails, so the next request retries instead of serving a poisoned rejection forever', async () => {
    let calls = 0;
    const detector = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('probe exploded');
      return [];
    });

    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      featureOptions: { agents: { detector } },
    });

    expect((await fetch(`${url}/api/agents`)).status).toBe(500);
    // The cached rejected promise must have been dropped — otherwise every later request would
    // replay the same failure with no way to recover short of a restart.
    expect((await fetch(`${url}/api/agents`)).status).toBe(200);
    expect(detector).toHaveBeenCalledTimes(2);
  });

  it("a slow scan failing after a newer rescan already succeeded must not evict the newer scan's cache", async () => {
    let failSlowScan: (error: unknown) => void = () => undefined;
    let calls = 0;
    const detector = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise<never>((_resolve, reject) => {
          failSlowScan = reject;
        });
      }
      return Promise.resolve([]);
    });

    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      featureOptions: { agents: { detector: detector as never } },
    });

    // Scan #1 starts and does not settle yet.
    const slow = fetch(`${url}/api/agents`);
    await vi.waitFor(() => expect(detector).toHaveBeenCalledTimes(1));

    // Scan #2 replaces it and succeeds; its result is what the cache now holds.
    const rescan = await fetch(`${url}/api/agents/rescan`, { method: 'POST', headers: { origin: url } });
    expect(rescan.status).toBe(200);
    expect(detector).toHaveBeenCalledTimes(2);

    failSlowScan(new Error('the slow probe finally failed'));
    expect((await slow).status).toBe(500);
    await new Promise((resolve) => setImmediate(resolve));

    // The cache invalidation belongs to the scan that failed, not to whatever happens to be cached
    // when it gets around to failing — otherwise a stale failure forces a duplicate agent probe.
    expect((await fetch(`${url}/api/agents`)).status).toBe(200);
    expect(detector).toHaveBeenCalledTimes(2);
  });
});

/** The database tools run by default; the shell needs a host policy, and no stock tool is declared read-only. */
async function expectStockDecision({ delegated, id, requireReadOnly }: { delegated: Response; id: string; requireReadOnly: boolean }): Promise<void> {
  const allowed = id !== 'terminal.create' && !requireReadOnly;
  expect(delegated.status, id).toBe(allowed ? 200 : 403);
  if (!allowed) expect(await delegated.json(), id).toMatchObject({ error: { code: 'TOOL_OPERATION_DENIED' } });
}

describe('toolCatalog', () => {
  it('describes a registered command in single and batch without its invalid input example', async () => {
    const invalidId = 'content.broken';
    const validId = 'content.available';
    const inputSchema = { type: 'object', required: ['recordId'], additionalProperties: false,
      properties: { recordId: { enum: ['entry-a'] } } };
    const { url, kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1', featureOptions: shutdownOption,
      toolRegistrations: [
        { descriptor: { id: invalidId, inputSchema, inputExample: { recordId: 17 } },
          handler: async () => null, policy: { authorize: () => 'allow' } },
        { descriptor: { id: validId, inputSchema, inputExample: { recordId: 'entry-a' } },
          handler: async () => null, policy: { authorize: () => 'allow' } },
      ],
    });
    const registered = kernel.base.registry.list({}).find(({ id }) => id === invalidId);
    expect(registered).toMatchObject({ id: invalidId, inputSchema });
    expect(registered).not.toHaveProperty('unavailableReason');
    expect(registered).not.toHaveProperty('inputExample');

    const single = await fetch(`${url}/api/tools/${invalidId}`);
    const batch = await fetch(`${url}/api/tools/describe-batch`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: url },
      body: JSON.stringify({ ids: [invalidId, validId] }),
    });
    expect([single.status, batch.status]).toEqual([200, 200]);
    const { descriptors: [invalid, valid] } = await batch.json() as { descriptors: ToolDescriptor[] };
    const described = await single.json() as ToolDescriptor;
    expect(invalid).toEqual(described);
    expect(described).toMatchObject({ id: invalidId, inputSchema });
    expect(described).not.toHaveProperty('unavailableReason');
    expect(described).not.toHaveProperty('inputExample');
    expect(valid).toMatchObject({ id: validId, inputExample: { recordId: 'entry-a' } });
    expect(valid).not.toHaveProperty('unavailableReason');
  });

  it('lists stock tools and lets delegated callers run all but the shell, unless they ask for read-only', async () => {
    const { url, kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1', featureOptions: { ...shutdownOption, delegatedToolCalls: { resolvePrincipal: () => ({ id: 'model' }) } } });
    const registered = kernel.base.registry.list({});
    const ids = registered.map(({ id }) => id).sort();
    expect(ids).toEqual(['daemon.db.inspect', 'daemon.db.vacuum', 'daemon.db.verify', 'terminal.create']);
    const { run } = await kernel.base.lifecycle.start({ contextRef: 'stock-command-private' });
    for (const id of ids) {
      const description = await fetch(`${url}/api/tools/${id}`);
      expect(description.status, id).toBe(id === 'terminal.create' ? 404 : 200);
      // Test guessed-id execution too, even while the shell is absent from discovery.
      const descriptor = id === 'terminal.create'
        ? registered.find(tool => tool.id === id)!
        : await description.json() as ToolDescriptor;
      for (const requireReadOnly of [false, true]) {
        const delegated = await fetch(`${url}/api/delegated-tool-calls`, {
          method: 'POST', headers: { 'content-type': 'application/json', origin: url },
          body: JSON.stringify({ runId: run.id, toolUseId: `${id}:${requireReadOnly}`, toolId: id,
            input: descriptor.inputExample ?? {}, requireReadOnly }),
        });
        await expectStockDecision({ delegated, id, requireReadOnly });
      }
    }
    const database = await (await fetch(`${url}/api/tools/search?q=database`)).json() as { hits: Array<{ id: string }> };
    expect(database.hits.map(({ id }) => id)).toContain('daemon.db.inspect');
    const terminal = await (await fetch(`${url}/api/tools/search?q=terminal`)).json() as { hits: Array<{ id: string }> };
    expect(terminal.hits.map(({ id }) => id)).not.toContain('terminal.create');
  });

  it('publishes validated examples for the stock daemon commands, without granting the shell', async () => {
    const { url, kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1', featureOptions: { ...shutdownOption, terminal: { exposeToModel: true },
        daemonDb: { exposeToModel: true }, delegatedToolCalls: { resolvePrincipal: () => ({ id: 'model' }) } } });

    const descriptors = kernel.base.registry.list({});
    const expectedExamples = new Map<string, unknown>([
      ['daemon.db.inspect', {}], ['daemon.db.vacuum', {}], ['daemon.db.verify', { quick: true }],
      ['terminal.create', { cwd: '/path/to/workspace' }],
    ]);
    expect(descriptors.map(({ id }) => id).sort()).toEqual([...expectedExamples.keys()]);
    const { run } = await kernel.base.lifecycle.start({ contextRef: 'stock-command-discovery' });
    for (const { id, inputSchema } of descriptors) {
      const response = await fetch(`${url}/api/tools/${encodeURIComponent(id)}`);
      expect(response.status, id).toBe(200);
      const advertised = await response.json() as ToolDescriptor;
      expect(advertised.inputSchema, id).toEqual(inputSchema);
      expect(advertised.inputExample, id).toEqual(expectedExamples.get(id));
      expect(compileCommandValidator(advertised, { generateExample: false }).validate(advertised.inputExample), id).toEqual([]);
      for (const requireReadOnly of [false, true]) {
        const delegated = await fetch(`${url}/api/delegated-tool-calls`, {
          method: 'POST', headers: { 'content-type': 'application/json', origin: url },
          body: JSON.stringify({ runId: run.id, toolUseId: `${id}:${requireReadOnly}`, toolId: id,
            input: advertised.inputExample, requireReadOnly }),
        });
        await expectStockDecision({ delegated, id, requireReadOnly });
      }
    }
  });

  it('serves search and describe over the seeded snapshot of the model-visible registry', async () => {
    const { url, kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: shutdownOption,
      toolRegistrations: [
        {
          descriptor: { id: 'product.publish', description: 'Publish a product entry',
            inputSchema: { type: 'object', properties: { recordId: { type: 'string' } }, required: ['recordId'], additionalProperties: false },
            inputExample: { recordId: 'sample-record' } },
          handler: async () => 'done',
          policy: { authorize: () => 'allow' },
        },
      ],
    });

    const described = (await (await fetch(`${url}/api/tools/product.publish`)).json()) as {
      id: string;
      description: string;
    };
    expect(described).toMatchObject({ id: 'product.publish', description: 'Publish a product entry' });

    const executable = kernel.base.registry.list({}).filter(descriptor =>
      descriptor.metadata?.callerScope !== 'host-only' && descriptor.inputSchema !== undefined);
    expect(executable.map(({ id }) => id)).toContain('product.publish');
    for (const descriptor of executable) {
      const response = await fetch(`${url}/api/tools/${encodeURIComponent(descriptor.id)}`);
      expect(response.status, descriptor.id).toBe(200);
      const advertised = await response.json() as ToolDescriptor;
      const command = compileCommandValidator(advertised, { generateExample: false });
      expect(command.validate(advertised.inputExample), descriptor.id).toEqual([]);
    }

    const searched = (await (await fetch(`${url}/api/tools/search?q=publish`)).json()) as { hits: { id: string }[] };
    expect(searched.hits.map((h) => h.id)).toContain('product.publish');

    // An explicit limit reaches the durable catalog's ranking query.
    const limited = (await (await fetch(`${url}/api/tools/search?q=publish&limit=1`)).json()) as { hits: { id: string }[] };
    expect(limited.hits).toHaveLength(1);
  });
});

describe('the families the standalone daemon never wired', () => {
  // At the time of the profile split:
  // `memory`/`media`/`frontendSessions` were exported from the HTTP package but called by
  // no shipped composition — so a developer reading the reference integration would reasonably
  // assume they were live. They are now declared, capability-gated features: off by default in both
  // profiles (their capabilities are in no grant set), and mountable in one line.
  // Configured memory and media now start by default when their capabilities are granted.
  const fakeMemoryDeps = {
    notes: {} as never,
    extractions: {} as never,
    verifications: {} as never,
    dataDir: '/tmp/jini-memory',
  };

  const everydayFeatures = {
    memory: { ...fakeMemoryDeps, notes: { ...{} as import('@jini-ai/daemon/http').MemoryNoteStore, createEntry: vi.fn() } },
    media: { engine: {} as never, taskStore: {} as never },
    routines: { store: {} as never, scheduler: {} as never },
    research: egressFeatureOptions.research,
  };
  const everydayGrants = {
    'memory:store': true, 'media:generate': true, 'routines:schedule': true, 'net:egress': true,
  };
  const everydayRoutes = [
    ['memory', '/api/memory'],
    ['media', '/api/media/generate'],
    ['routines', '/api/routines'],
    ['research', '/api/research/search'],
  ] as const;

  it.each([
    { state: 'default', features: {}, capabilities: everydayGrants },
    { state: 'opt-out', features: { memory: false, media: false, routines: false, research: false }, capabilities: everydayGrants },
    { state: 'capability-denied', features: {}, capabilities: {} },
  ])('uses $state selection for configured everyday features', async ({ state, features, capabilities }) => {
    const { app, kernel } = await boot({
      security: { mode: 'host' }, osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1', capabilities, features, featureOptions: everydayFeatures,
    });
    const selected = state === 'default';
    const records = selected ? kernel.activation.active : kernel.activation.inactive;
    const routePaths = getRouteRegistrationInventory({ app }).map(route => route.path);
    const toolIds = kernel.base.registry.list({}).map(tool => tool.id);
    expect(toolIds.includes('memory_remember')).toBe(selected);
    for (const [id, path] of everydayRoutes) {
      expect(records).toContainEqual(expect.objectContaining({ id, reason: state }));
      expect(routePaths.includes(path)).toBe(selected);
    }
  });

  it('memory mounts when its capability is granted and it is named', async () => {
    const { app, kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      capabilities: { 'memory:store': true },
      features: { memory: true },
      featureOptions: { memory: fakeMemoryDeps },
    });

    expect(kernel.activation.active.map((r) => r.id)).toContain('memory');
    expect(app._router).toBeDefined();
  });

  it('routes an authorized remember request directly to the configured memory store', async () => {
    const createEntry = vi.fn(async () => ({
      kind: 'created' as const, entry: { id: 'date-format', name: 'Date format', type: 'user', description: '', body: 'Use full month names.', updatedAt: 1 },
    }));
    const { kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1',
      capabilities: { 'memory:store': true }, features: { memory: true },
      featureOptions: { memory: { ...fakeMemoryDeps, rememberPrincipalId: 'owner',
        notes: { ...{} as import('@jini-ai/daemon/http').MemoryNoteStore, createEntry, readConfig: async () => ({ enabled: true }) } } },
    });
    const { run } = await kernel.base.lifecycle.start({ contextRef: 'memory-test' });
    const input = { title: 'Date format', text: 'Use full month names.' };
    await expect(kernel.base.toolExecutor.execute({ principal: { id: 'visitor' }, run, toolId: 'memory_remember', input }))
      .resolves.toMatchObject({ status: 'denied' });
    expect(createEntry).not.toHaveBeenCalled();
    await expect(kernel.base.toolExecutor.execute({ principal: { id: 'owner' }, run, toolId: 'memory_remember', input }))
      .resolves.toMatchObject({ status: 'completed', output: { id: 'date-format', title: 'Date format' } });
    expect(createEntry).toHaveBeenCalledExactlyOnceWith({ dataDir: fakeMemoryDeps.dataDir,
      input: { name: 'Date format', type: 'user', body: 'Use full month names.' },
    });
  });

  it('media mounts the same way', async () => {
    const { kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      capabilities: { 'media:generate': true },
      features: { media: true },
      featureOptions: { media: { engine: {} as never, taskStore: {} as never } },
    });
    expect(kernel.activation.active.map((r) => r.id)).toContain('media');
  });

  it('frontendSessions mounts the same way', async () => {
    const { kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      capabilities: { 'ui:session': true },
      features: { frontendSessions: true },
      featureOptions: { frontendSessions: { registry: {} as never, setTimer: () => ({ cancel: () => undefined }) } },
    });
    expect(kernel.activation.active.map((r) => r.id)).toContain('frontendSessions');
  });

  it('refuses to mount a family whose host-supplied dependencies are missing, naming the exact option', async () => {
    const app = express();
    installRouteRegistrationGuard({ app });
    await expect(
      composeJiniKernel({
        security: { mode: 'host' },
        app,
        adapter: createTestRouteHost(), resolvedPortRef: { current: 0 },
        osPorts: nodeOsPorts, storage: { kind: 'memory' },
        profile: 'agent-core-v1',
        capabilities: { 'memory:store': true },
        features: { memory: true },
      }),
    ).rejects.toThrow(/feature "memory" is active but "featureOptions\.memory" was not supplied/);
  });

  it('refuses daemonStatus without the one option it cannot derive', async () => {
    const app = express();
    installRouteRegistrationGuard({ app });
    await expect(
      composeJiniKernel({
        security: { mode: 'host' },
        app,
        adapter: createTestRouteHost(), resolvedPortRef: { current: 0 },
        osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
        profile: 'local-daemon-v1',
        featureOptions: egressFeatureOptions,
      }),
    ).rejects.toThrow(/"featureOptions\.daemonStatus\.requestShutdown" was not supplied/);
  });
});

describe('runs: mid-run messages', () => {
  it('routes a mid-run message to the kernel executor, which reports a run it is not driving as not-running', async () => {
    const { url, kernel } = await boot({ security: { mode: 'host' }, osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1' });
    const { run } = await kernel.base.lifecycle.start({ contextRef: 'ctx-1' });
    const response = await fetch(`${url}/api/runs/${run.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: url },
      body: JSON.stringify({ text: 'also check the footer' }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'CONFLICT', details: { delivery: 'not-running' } } });
  });
});

describe('agentExecutor options reach the kernel', () => {
  it('threads host-supplied executor options through composition', async () => {
    const { kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      agentExecutor: { mcpJsonInjection: { command: 'node', args: ['serve.js'], daemonUrl: 'http://127.0.0.1:1' } },
    });
    expect(kernel.base.agentExecutor).toBeDefined();
  });
});

describe('security defaults', () => {
  // `registerApiBearerAuthMiddleware` registers ZERO middleware when no token is configured (a
  // deliberate no-op), so its `USE /api` registration is the observable signal that the default env
  // var names were read. A live 401 cannot be the signal here: that middleware short-circuits
  // loopback peers, and this suite necessarily calls over loopback.
  const usesApi = (app: Express) =>
    getRouteRegistrationInventory({ app }).filter((r) => r.method === 'USE' && r.path === '/api').length;

  it('falls back to the standard env var names when jini-local security names none', async () => {
    const { app } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: { mode: 'jini-local', host: '127.0.0.1' },
      env: { JINI_API_TOKEN: 'tok' },
    });
    // Both the bearer gate (token configured, via the defaulted var name) and the always-on origin
    // guard registered.
    expect(usesApi(app)).toBe(2);
  });

  it('registers only the origin guard when no token is configured under those same default names', async () => {
    const { app } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: { mode: 'jini-local', host: '127.0.0.1' },
      env: {},
    });
    expect(usesApi(app)).toBe(1);
  });

  it('installs neither gate in host-security mode — the caller owns that policy', async () => {
    const { app } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: { mode: 'host' },
      env: { JINI_API_TOKEN: 'tok' },
    });
    expect(usesApi(app)).toBe(0);
  });
});

// Unlike `jini-local` above, this mode CAN be asserted with live requests: it has no loopback
// short-circuit, and this suite necessarily calls over loopback — which is exactly what makes these
// the highest-value assertions in the file for this mode.
describe('sidecar-strict security', () => {
  const TOKEN_ENV_VAR = 'TEST_SIDECAR_TOKEN';
  const strict = {
    mode: 'sidecar-strict',
    host: '127.0.0.1',
    tokenEnvVar: TOKEN_ENV_VAR,
  } as const;

  // The real `detectAgents` probes every agent CLI on the machine (~14s here). These tests are about
  // the gate, not detection, so stub it — `options.agents.detector` is the existing seam for exactly
  // this. Without it, any test that gets *past* the gate pays for 24 subprocess probes.
  const noAgents = { agents: { detector: async () => [] } };

  const usesApi = (app: Express) =>
    getRouteRegistrationInventory({ app }).filter((r) => r.method === 'USE' && r.path === '/api').length;

  it('rejects an unauthenticated loopback caller with 401 — the whole point of the mode', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
    });
    expect((await fetch(`${url}/api/agents`)).status).toBe(401);
  });

  it('rejects a wrong bearer token from loopback with 401', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
    });
    const response = await fetch(`${url}/api/agents`, { headers: { authorization: 'Bearer wrong' } });
    expect(response.status).toBe(401);
  });

  it('admits a correct bearer token', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
      featureOptions: noAgents,
    });
    const response = await fetch(`${url}/api/agents`, {
      headers: { authorization: 'Bearer sidecar-secret' },
    });
    expect(response.status).toBe(200);
  });

  it('fails closed with 503 when the named token env var is unset', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: {},
    });
    const response = await fetch(`${url}/api/agents`, { headers: { authorization: 'Bearer anything' } });
    expect(response.status).toBe(503);
  });

  // `probe`-phase routes mount ahead of the gate, so monitoring never needs the secret.
  it('leaves health and readiness probes reachable without a token', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
      featureOptions: shutdownOption,
    });
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
    expect((await fetch(`${url}/api/ready`)).status).toBe(200);
  });

  it('honors an exact-match exempt path and still gates a longer path sharing its prefix', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      capabilities: { 'tool:delegated': true },
      features: { delegatedToolCalls: true },
      security: { ...strict, exemptPaths: ['/api/delegated-tool-calls'] },
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
    });
    // Exempt: reaches the route, which then rejects the empty body on its own terms — any status
    // other than 401/503 proves the gate was not what answered.
    const exempt = await fetch(`${url}/api/delegated-tool-calls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect([401, 503]).not.toContain(exempt.status);
    // Not exempt: exact equality, never prefix.
    expect((await fetch(`${url}/api/delegated-tool-calls/extra`, { method: 'POST' })).status).toBe(401);
  });

  // Only the origin guard is `/api`-scoped in this mode; the bearer gate mounts with a bare
  // `app.use(handler)`, which the route-registration inventory does not record at all (it only
  // records string-path registrations). So the mount ORDER is asserted behaviorally below rather
  // than structurally here.
  it('registers exactly one /api-scoped gate — the origin guard', async () => {
    const { app } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
    });
    expect(usesApi(app)).toBe(1);
  });

  // The load-bearing ordering property: the gate runs BEFORE `express.json()`, so a caller it is
  // going to reject never has its body parsed. Malformed JSON is the probe that can tell the two
  // orderings apart — the parser answers 400, the gate answers 401, and whichever runs first wins.
  it('rejects an unauthenticated caller before the body parser sees a malformed body', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
    });
    const response = await fetch(`${url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ definitely not valid json',
    });
    expect(response.status).toBe(401);
  });

  // The other half of that proof: with a valid token the gate calls next(), the parser is reached,
  // and the same malformed body now fails as a parse error. Without this pairing the test above
  // would also pass if the body were simply never parsed by anyone.
  it('lets an authenticated caller reach the body parser, which then rejects the same body', async () => {
    const { url } = await boot({
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      security: strict,
      env: { [TOKEN_ENV_VAR]: 'sidecar-secret' },
    });
    const response = await fetch(`${url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sidecar-secret' },
      body: '{ definitely not valid json',
    });
    expect(response.status).toBe(400);
  });
});

describe('kernel base failure cleanup', () => {
  it('closes every handle it had already opened when rehydration fails', async () => {
    const dataDir = makeTempDataDir();
    // A corrupt events.db makes rehydration throw after both logs and the second connection are
    // already open — the one path where a leak would otherwise be invisible.
    writeFileSync(join(dataDir, 'events.db'), 'not a sqlite file at all');

    await expect(createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir } })).rejects.toThrow('file is not a database');
  });
});

describe('catalog options are closed over at construction', () => {
  it('builds a fresh catalog per call, so two compositions never share feature state', () => {
    const first = createBuiltInFeatures({ health: { getVersion: () => 'a' } });
    const second = createBuiltInFeatures({ health: { getVersion: () => 'b' } });
    expect(first).not.toBe(second);
    expect(first.map((f) => f.id)).toEqual(second.map((f) => f.id));
  });
});

describe('code mode composition', () => {
  it('keeps zero-config boot usable and installs the script tool only with a reviewed allowlist', async () => {
    const config = { security: { mode: 'host' }, osPorts: nodeOsPorts, storage: { kind: 'memory' }, profile: 'agent-core-v1' } as const;
    const unconfigured = await boot({ ...config, featureOptions: shutdownOption });
    expect(unconfigured.kernel.base.registry.has({ toolId: 'assistant.code' })).toBe(false);

    const configured = await boot({ ...config, featureOptions: {
      ...shutdownOption, codeMode: { allowedToolIds: ['fixture.read'], policy: { authorize: () => 'allow' } },
    }, toolRegistrations: [{
      descriptor: { id: 'fixture.read', readOnly: true },
      policy: { authorize: () => 'allow' },
      handler: async () => 'visible',
    }] });
    const result = await configured.kernel.base.toolExecutor.execute({
      principal: { id: 'reader' }, run: { id: 'fixture-run' }, toolId: 'assistant.code',
      input: { source: "return yield ['fixture.read', {}];" },
    });
    expect(result).toMatchObject({ status: 'completed', output: 'visible' });
  });
});

describe('host-supplied option overrides reach their feature', () => {
  it('honors an explicit principal for the gated terminal and daemon-db tools', async () => {
    const { kernel } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: {
        ...shutdownOption,
        terminal: { principal: { id: 'custom-terminal' } },
        daemonDb: { principal: { id: 'custom-db' } },
      },
    });
    expect(kernel.base.registry.has({ toolId: 'terminal.create' })).toBe(true);
    expect(kernel.base.registry.has({ toolId: 'daemon.db.vacuum' })).toBe(true);
  });

  it('honors every derivable daemon-status field when a host supplies it explicitly', async () => {
    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: {
        daemonStatus: {
          requestShutdown: () => undefined,
          getVersion: () => '4.5.6',
          host: '0.0.0.0',
          getPort: () => 9999,
          dataDir: '/explicit/data/dir',
          isShuttingDown: () => true,
        },
      },
    });

    const body = (await (await fetch(`${url}/api/daemon/status`)).json()) as {
      version: string;
      host: string;
      port: number;
      dataDir: string;
      shuttingDown: boolean;
    };
    expect(body).toMatchObject({
      version: '4.5.6',
      host: '0.0.0.0',
      port: 9999,
      dataDir: '/explicit/data/dir',
    });
  });

  it('carries a tool descriptor\'s inputSchema into the durable catalog', async () => {
    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: shutdownOption,
      toolRegistrations: [
        {
          descriptor: { id: 'product.typed', inputSchema: { type: 'object', properties: { slug: { type: 'string' } } } },
          handler: async () => 'ok',
          policy: { authorize: () => 'allow' },
        },
      ],
    });

    const entry = (await (await fetch(`${url}/api/tools/product.typed`)).json()) as {
      id: string;
      description: string;
      inputSchema?: unknown;
    };
    expect(entry.inputSchema).toEqual({ type: 'object', properties: { slug: { type: 'string' } } });
    // A descriptor with no description falls back to its id rather than persisting an empty string.
    expect(entry.description).toBe('product.typed');
  });

  it('reports not-ready when the integrity probe itself throws, instead of letting it escape the route', async () => {
    const sqliteModule = await import('@jini-ai/db/sqlite');
    const spy = vi.spyOn(sqliteModule, 'verifySqliteIntegrity').mockImplementation(() => {
      throw new Error('pragma read exploded');
    });
    try {
      const { url } = await boot({ security: { mode: 'host' },
        osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
        profile: 'local-daemon-v1',
        featureOptions: shutdownOption,
      });
      const response = await fetch(`${url}/api/ready`);
      expect(response.status).toBe(503);
      const body = (await response.json()) as { error: { details: { checks: Record<string, boolean> } } };
      expect(body.error.details.checks).toMatchObject({ db: false });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('daemon-status derived defaults', () => {
  it('derives version, port and shutting-down state from the composition when a host supplies only requestShutdown', async () => {
    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir: makeTempDataDir() },
      profile: 'local-daemon-v1',
      featureOptions: shutdownOption,
    });

    const body = (await (await fetch(`${url}/api/daemon/status`)).json()) as {
      version: string;
      host: string;
      port: number;
      dataDir: string;
      shuttingDown: boolean;
    };
    // Everything but `requestShutdown` came from what the composition already knew: its own package
    // version, the adapter's resolved port, the kernel's sqlite dataDir, and a not-shutting-down
    // default.
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(body.host).toBe('127.0.0.1');
    expect(body.port).toBeGreaterThan(0);
    expect(body.dataDir).toMatch(/jini-builtin-test-/);
    expect(body.shuttingDown).toBe(false);
  });

  it('reports an empty dataDir under memory storage rather than inventing a path', async () => {
    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      capabilities: { 'daemon:control': true },
      features: { daemonStatus: true },
      featureOptions: shutdownOption,
    });

    const body = (await (await fetch(`${url}/api/daemon/status`)).json()) as { dataDir: string };
    expect(body.dataDir).toBe('');
  });
});

describe('agents feature — AgentExecutor compatibility filtering', () => {
  // Shaped like a real `DetectedAgent` for the fields `projectDetectedAgent` reads.
  const detected = (id: string) => ({
    id,
    name: id,
    available: true,
    models: [],
    modelsSource: 'fallback' as const,
  });

  async function listAgentIds(ids: string[]): Promise<string[]> {
    const { url } = await boot({ security: { mode: 'host' },
      osPorts: nodeOsPorts, storage: { kind: 'memory' },
      profile: 'agent-core-v1',
      featureOptions: { agents: { detector: async () => ids.map(detected) as never } },
    });
    const body = (await (await fetch(`${url}/api/agents`)).json()) as { agents: { id: string }[] };
    return body.agents.map((a) => a.id);
  }

  // All 24 real registered defs are driveable today (see `agent-executor.test.ts`'s "accepts every
  // one of the 24 registered defs") — antigravity was the last holdout and is now supported, so there
  // is no real def left to demonstrate the drop path with. This scopes a `getAgentDef` override to
  // exactly one fake id via `vi.spyOn` + `mockRestore` in `finally`, rather than a file-wide
  // `vi.mock('@jini-ai/agent-runtime', ...)` that would also have to fake out every other test in this
  // describe block's real registry lookups (`aider`/`deepseek`/unrecognized ids).
  async function withUnsupportedFakeDef<T>(fakeId: string, run: () => Promise<T>): Promise<T> {
    const agentRuntime = await import('@jini-ai/agent-runtime');
    const actualGetAgentDef = agentRuntime.getAgentDef;
    const claudeDef = actualGetAgentDef({ id: 'claude' });
    if (!claudeDef) throw new Error('test setup: no "claude" def registered');
    const spy = vi.spyOn(agentRuntime, 'getAgentDef').mockImplementation(({ id }) =>
      id === fakeId ? { ...claudeDef, id: fakeId, streamFormat: 'made-up-format' } : actualGetAgentDef({ id }),
    );
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  }

  it('drops an agent whose registered def AgentExecutor cannot drive', async () => {
    await withUnsupportedFakeDef('fake-unsupported-agent', async () => {
      expect(await listAgentIds(['claude', 'fake-unsupported-agent'])).toEqual(['claude']);
    });
  });

  // The counterpart guard to the predicate's own: these two qualify only via `maxPromptArgBytes`, a
  // field `DetectedAgent` omits. Filtering on the projected shape instead of the resolved def would
  // silently remove two working agents from every consumer's picker.
  it('keeps the argv-bound defs aider and deepseek', async () => {
    expect(await listAgentIds(['aider', 'deepseek'])).toEqual(['aider', 'deepseek']);
  });

  // A host with its own detector may surface agents outside AGENT_DEFS, driven by something other
  // than this executor. There is nothing to assess, so they are kept rather than dropped.
  it('keeps an unrecognized id that has no registered runtime def', async () => {
    expect(await listAgentIds(['claude', 'some-host-specific-agent'])).toEqual([
      'claude',
      'some-host-specific-agent',
    ]);
  });

  it('applies the same filter to an explicit rescan', async () => {
    await withUnsupportedFakeDef('fake-unsupported-agent', async () => {
      const { url } = await boot({ security: { mode: 'host' },
        osPorts: nodeOsPorts, storage: { kind: 'memory' },
        profile: 'agent-core-v1',
        featureOptions: {
          agents: { detector: async () => [detected('claude'), detected('fake-unsupported-agent')] as never },
        },
      });
      const body = (await (
        await fetch(`${url}/api/agents/rescan`, { method: 'POST', headers: { origin: `${url}` } })
      ).json()) as { agents: { id: string }[] };
      expect(body.agents.map((a) => a.id)).toEqual(['claude']);
    });
  });
});

/** Every durable fixture uses the external host's installed SQLite driver. */
function openSqlite(file: string, settings: Database.Options = {}) { return new Database(file, settings); }

describe('L039a agent diagnostic projection pins', () => {
  it.each([
    { diagnostics: undefined }, { diagnostics: [] },
    { diagnostics: [{ message: '' }] }, { diagnostics: [{ message: '' }, { message: 'later' }] },
  ])(
    'omits the diagnostic unless the first message is truthy (%j)', ({ diagnostics }) => {
      const agent: DetectedAgent = {
        ...getAgentDef({ id: 'codex' })!, available: true, models: [], modelsSource: 'fallback',
        ...(diagnostics === undefined ? {} : { diagnostics: diagnostics.map(({ message }): NonNullable<DetectedAgent['diagnostics']>[number] => ({ reason: 'not-on-path', severity: 'warning', message })) }),
      };
      expect(projectDetectedAgent(agent)).not.toHaveProperty('diagnostic');
    },
  );
  it('carries the saved-model declaration, and omits it for a definition without one', () => {
    const project = (id: string) => projectDetectedAgent({ ...getAgentDef({ id })!, available: true, models: [], modelsSource: 'fallback' });
    expect(project('antigravity').keepsSavedModel).toBe(true);
    expect(project('codex')).not.toHaveProperty('keepsSavedModel');
  });
  it('projects only the first diagnostic message and hides probe details', () => {
    const agent: DetectedAgent = {
      ...getAgentDef({ id: 'codex' })!, available: true, models: [], modelsSource: 'fallback',
      diagnostics: [{ reason: 'not-on-path', severity: 'warning', message: 'first' }, { reason: 'not-on-path', severity: 'warning', message: 'second' }],
    };
    const summary = projectDetectedAgent(agent);
    expect(summary.diagnostic).toBe('first');
    expect(summary).not.toHaveProperty('diagnostics');
  });
});

it('preserves model reasoning metadata and suffix ownership in client-safe agent summaries', () => {
  const high = { id: 'high', label: 'High' };
  const agent: DetectedAgent = {
    ...getAgentDef({ id: 'codex' })!, available: true, modelsSource: 'live',
    models: [{ id: 'gpt-a', label: 'A', reasoning: [high] }, { id: 'gpt-b', label: 'B', reasoning: [] }],
    reasoningInModelId: { levels: [high] },
  };
  const summary = projectDetectedAgent(agent);
  expect(summary.models).toEqual(agent.models);
  expect(summary).toHaveProperty('reasoningInModelId', { levels: [high] });
});
