import * as KernelCompositionModule from '../compose-jini-kernel.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import net from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectedAgent } from '@jini-ai/agent-runtime';
import { definePack } from '@jini-ai/core';
import { createRecordingObservability, createRecordingReporter } from '@jini-ai/core/errors/testing';
import { httpFallbackCopy, internalErrorMessage, type ServerApiError, type ServerRoute } from '@jini-ai/core/contracts/server';
import { AgentExecutorToken } from '@jini-ai/daemon';
import { componentCatalogRoutes, type DaemonStatusResponse, type RunStartContext, type RunStartHandler } from '@jini-ai/daemon/http';
import { readLiveDaemonRegistryRecord, resolveDaemonRegistryPath } from '@jini-ai/sidecar';
import * as SidecarModule from '@jini-ai/sidecar';
import * as SqliteModule from '@jini-ai/daemon/store/event-log/sqlite';
import Database from 'better-sqlite3';
import { assembleRunToolHost, startMcpHttpToolServer } from '@jini-ai/mcp';
import {
  buildDaemonDbOperations,
  classifyRunFailureForRetry,
  createLocalNodeDaemon,
  resolveBoundPort,
  resolveReportHost,
  type LocalNodeDaemon,
} from '../create-local-node-daemon.js';
import * as HostBootstrapModule from '../host-bootstrap.js';
import { mountRoutes } from '../mount-routes.js';
import { hostEgressPorts } from './fixtures/host-egress-ports.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

/**
 * Real-socket integration suite for `createLocalNodeDaemon` — mirrors the established pattern in
 * `packages/platform/src/__tests__/index.test.ts` (`createServer(...).listen(0)` + `fetch()`, no
 * `supertest`). Every test here boots an actual daemon on an OS-assigned ephemeral port against a
 * real (tmp-dir) sqlite file; nothing about `@jini-ai/core`/`@jini-ai/daemon`/`@jini-ai/db`/`@jini-ai/http-kit`
 * is mocked. `createSqliteEventLog` is the one exception — spied on (not replaced) in a handful of
 * tests specifically to observe that `stop()` really calls the returned `EventLog`'s `close()`,
 * since reopening the same sqlite file afterward succeeds regardless of whether the original
 * handle was closed (verified empirically: `better-sqlite3` in WAL mode permits two concurrently
 * open handles on one file within a single process) and would not, on its own, prove anything.
 */

const ENV_KEYS = ['JINI_API_TOKEN', 'JINI_DISABLE_API_AUTH', 'JINI_ALLOWED_ORIGINS', 'JINI_WEB_PORT', 'JINI_BIND_HOST'] as const;
let savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>>;
let ipv6Probe: Promise<string | undefined> | undefined;

/** Probe IPv6 loopback once; close the probe socket before returning an environment skip reason.
 * Unexpected listen/close errors reject the test. @complexity O(1). */
function ipv6LoopbackUnavailable(): Promise<string | undefined> {
  return ipv6Probe ??= new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT', 'EACCES', 'EPERM'].includes(error.code ?? '')) { reject(error); return; }
      resolve(`IPv6 loopback unavailable: this platform cannot bind ::1 (${error.code}).`);
    });
    server.listen({ host: '::1', port: 0 }, () => {
      server.close(error => { if (error) reject(error); else resolve(undefined); });
    });
  });
}

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) savedEnv[key] = value;
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

const tempDirs: string[] = [];
function makeTempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jini-node-host-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const daemonsToStop: LocalNodeDaemon[] = [];
afterEach(async () => {
  while (daemonsToStop.length > 0) {
    const daemon = daemonsToStop.pop();
    if (daemon) await daemon.stop().catch(() => {});
  }
});

/** Validate the existing token's literal id so the binding gate can check the real kernel contract. */
function isKernelExecutorToken(required: { token: typeof AgentExecutorToken }): required is {
  token: typeof AgentExecutorToken & { readonly id: 'jini.agentExecutor' };
} {
  return required.token.id === 'jini.agentExecutor';
}

function makePingPack() {
  return definePack({
    name: 'ping',
    deps: [],
    services: () => ({}),
  }, {
    http: ({ app }) => {
      (app as { get: (path: string, handler: (req: unknown, res: { json: (b: unknown) => void }) => void) => void }).get(
        '/api/ping',
        (_req, res) => res.json({ ok: true }),
      );
    },
  });
}

function parseSseEvents(body: string): Array<{ id: string; event: string; data: Record<string, unknown> }> {
  return body
    .trim()
    .split('\n\n')
    .filter((frame) => frame.length > 0)
    .map((frame) => {
      const fields = Object.fromEntries(
        frame
          .split('\n')
          .map((line) => {
            const separator = line.indexOf(': ');
            return separator < 0 ? [line, ''] : [line.slice(0, separator), line.slice(separator + 2)];
          }),
      );
      return { id: fields.id!, event: fields.event!, data: JSON.parse(fields.data!) as Record<string, unknown> };
    });
}

/** The first routable, non-loopback IPv4 address this machine has, or `null` if none — used only
 * by the bearer-auth 401 test below, whose loopback-exemption design makes it untestable via a
 * loopback-bound fetch (see that test's own comment). */
function findExternalIPv4Address(): string | null {
  const ifaces = networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const iface of entries ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return null;
}

describe('resolveBoundPort', () => {
  it('returns the port from a real AddressInfo-shaped address', () => {
    expect(resolveBoundPort({ address: { port: 7456 } })).toBe(7456);
  });

  it('returns null for a null address (not yet listening)', () => {
    expect(resolveBoundPort({ address: null })).toBeNull();
  });

  it('returns null for a string address (a Unix domain socket path)', () => {
    expect(resolveBoundPort({ address: '/tmp/some.sock' })).toBeNull();
  });

  it('returns null for a non-positive port', () => {
    expect(resolveBoundPort({ address: { port: 0 } })).toBeNull();
  });
});

describe('resolveReportHost', () => {
  it('substitutes 127.0.0.1 for an all-interfaces IPv4 bind host', () => {
    expect(resolveReportHost({ bindHost: '0.0.0.0' })).toBe('127.0.0.1');
  });

  it('substitutes 127.0.0.1 for an all-interfaces IPv6 bind host', () => {
    expect(resolveReportHost({ bindHost: '::' })).toBe('127.0.0.1');
  });

  it('echoes back any other IPv4 host unchanged', () => {
    expect(resolveReportHost({ bindHost: '192.168.1.10' })).toBe('192.168.1.10');
    expect(resolveReportHost({ bindHost: '127.0.0.1' })).toBe('127.0.0.1');
  });

  it('brackets an IPv6 literal, because an unbracketed one produces a URL that will not parse', () => {
    // `http://::1:5000` is not a URL — `new URL()` throws on it, and so does anything that hands
    // the reported base URL to `fetch`. The authority form needs brackets.
    expect(resolveReportHost({ bindHost: '::1' })).toBe('[::1]');
    expect(resolveReportHost({ bindHost: 'fd00::1' })).toBe('[fd00::1]');
  });

  it('leaves an already-bracketed IPv6 literal alone rather than double-bracketing it', () => {
    expect(resolveReportHost({ bindHost: '[::1]' })).toBe('[::1]');
  });

  it('still maps the all-interfaces IPv6 bind host to IPv4 loopback, unbracketed', () => {
    expect(resolveReportHost({ bindHost: '::' })).toBe('127.0.0.1');
  });

  it('leaves a hostname containing no colon alone', () => {
    expect(resolveReportHost({ bindHost: 'localhost' })).toBe('localhost');
  });
});

describe('buildDaemonDbOperations', () => {
  function makeDb(): { db: Database.Database; file: string } {
    const dir = makeTempDataDir();
    const file = join(dir, 'test.db');
    const db = new Database(file);
    db.exec('CREATE TABLE widgets (id INTEGER PRIMARY KEY, name TEXT)');
    db.prepare('INSERT INTO widgets (name) VALUES (?)').run('a');
    db.prepare('INSERT INTO widgets (name) VALUES (?)').run('b');
    return { db, file };
  }

  it('inspect() reports the real schema/table/row-count inventory', async () => {
    const { db, file } = makeDb();
    try {
      const operations = buildDaemonDbOperations({ db, file });
      const report = await operations.inspect();
      expect(report.kind).toBe('sqlite');
      expect(report.location).toBe(file);
      expect(report.tables).toContainEqual({ name: 'widgets', rowCount: 2 });
      expect(report.sizeBytes).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it('verify() reports ok:true against a healthy database', async () => {
    const { db, file } = makeDb();
    try {
      const operations = buildDaemonDbOperations({ db, file });
      const report = await operations.verify({ quick: false });
      expect(report.ok).toBe(true);
      expect(report.issues).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('vacuum() really shrinks/rewrites the file and reports real before/after sizes', async () => {
    const { db, file } = makeDb();
    try {
      const operations = buildDaemonDbOperations({ db, file });
      const result = await operations.vacuum();
      expect(result.ok).toBe(true);
      expect(result.beforeBytes).toBeGreaterThan(0);
      expect(result.afterBytes).toBeGreaterThan(0);
      expect(result.reclaimedBytes).toBeGreaterThanOrEqual(0);
      expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
      // The table survives VACUUM — proves this really ran against the same live database, not a copy.
      expect(db.prepare('SELECT COUNT(*) as c FROM widgets').get()).toEqual({ c: 2 });
    } finally {
      db.close();
    }
  });
});

describe('classifyRunFailureForRetry', () => {
  // Extracted for direct unit testing (see this function's own doc): a real spawned-process
  // failure through createLocalNodeDaemon's full run flow would need a real, predictably-failing
  // agent CLI, which the wiring-site doc explicitly rejects as fragile/non-deterministic. Delegates
  // entirely to `@jini-ai/daemon`'s `resumableFromProcessExit` — this proves the wiring itself, not a
  // reimplementation of that function's own policy (already covered by daemon's own test suite).
  it('delegates to resumableFromProcessExit — a signal-terminated run is presumptively retryable', () => {
    expect(classifyRunFailureForRetry({ code: null, signal: 'SIGKILL' })).toBe(true);
  });

  it('a plain nonzero exit is not retryable', () => {
    expect(classifyRunFailureForRetry({ code: 1, signal: null })).toBe(false);
  });

  it('forwards observed side effects: a killed run that already showed output or called a tool is not replayed', () => {
    expect(classifyRunFailureForRetry({ code: null, signal: 'SIGKILL', sideEffects: { userVisibleOutputSeen: false, toolCallSeen: false } })).toBe(true);
    expect(classifyRunFailureForRetry({ code: null, signal: 'SIGKILL', sideEffects: { userVisibleOutputSeen: true, toolCallSeen: false } })).toBe(false);
    expect(classifyRunFailureForRetry({ code: null, signal: 'SIGKILL', sideEffects: { userVisibleOutputSeen: false, toolCallSeen: true } })).toBe(false);
  });
});

describe('createLocalNodeDaemon', () => {
  it.each([undefined, false])('starts and drains terminal retention with scheduledDryRun=%s', async (scheduledDryRun) => {
    let unpause!: () => void;
    const pending = new Promise<void>(resolve => { unpause = resolve; });
    const purgeTerminal = vi.fn(async () => { await pending; return 0; });
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [makePingPack()],
      queueRetention: { stores: { notifications: { purgeTerminal } }, ...(scheduledDryRun === undefined ? {} : { scheduledDryRun }) },
    });
    daemonsToStop.push(daemon);
    try {
      await vi.waitFor(() => expect(purgeTerminal).toHaveBeenCalledOnce());
      expect(purgeTerminal).toHaveBeenCalledWith(scheduledDryRun === false
        ? { before: expect.any(Number) } : { before: expect.any(Number), dryRun: true });
      const closed = vi.fn();
      const stopped = daemon.stop().then(closed);
      await vi.waitFor(() => expect(daemon.server.listening).toBe(false));
      expect(closed).not.toHaveBeenCalled();
      unpause();
      await stopped;
      expect(closed).toHaveBeenCalledOnce();
    } finally {
      unpause();
    }
  });

  it('boots on an ephemeral port and reports a URL reflecting the real bound port', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    expect(daemon.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const port = Number(new URL(daemon.url).port);
    expect(port).toBeGreaterThan(0);
    const address = daemon.server.address();
    expect(address && typeof address === 'object' ? address.port : null).toBe(port);
    const response = await fetch(`${daemon.url}/api/ping`);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-powered-by')).toBeNull();
  });

  it('refuses malformed JSON and reports a raw extension fault with one matching reference', async () => {
    const id = 'ERR-AAAA-BBBB-CCCC-0001';
    const { reporter, entries, reports } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
    const { observability } = createRecordingObservability();
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(),
      packs: [], errors: { reporter, observability },
      httpExtensions: [app => { app.get('/api/raw-fault', () => { throw new Error('private-raw-extension'); }); }],
    });
    daemonsToStop.push(daemon);
    const malformed = await fetch(daemon.url + '/api/raw-fault', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: daemon.url }, body: '{private',
    });
    expect([malformed.status, await malformed.json()]).toEqual([400, {
      error: { code: 'BAD_REQUEST', message: 'Send a valid JSON request body.' },
    }]);
    expect(entries).toEqual([]);
    expect(reports).toEqual([]);

    const failed = await fetch(daemon.url + '/api/raw-fault');
    expect([failed.status, await failed.json()]).toEqual([500, { error: {
      code: 'INTERNAL_ERROR', message: `${internalErrorMessage({ method: 'GET' })} (error ${id})`, requestId: id,
    } }]);
    expect(entries.map(entry => entry.meta?.errorId)).toEqual([id]);
    expect(reports.map(report => report.context.incidentId)).toEqual([id]);
  });

  it('uses the default reporter for typed routes and keeps exception text private', async () => {
    const localLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const daemon = await createLocalNodeDaemon({
        ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [],
        agentDetector: async () => { throw new Error('private default-reporter fixture'); },
      });
      daemonsToStop.push(daemon);
      const response = await fetch(daemon.url + '/api/agents');
      const { error } = await response.json() as { error: ServerApiError };
      expect(response.status).toBe(500);
      const { message, action } = httpFallbackCopy({ method: 'GET' });
      expect(error).toEqual({
        code: 'INTERNAL_ERROR', message: `${message} ${action} (error ${error.requestId})`,
        requestId: expect.stringMatching(/^ERR-/),
      });
      expect(localLog).toHaveBeenCalledTimes(1);
      expect(localLog.mock.calls[0]).toContainEqual(expect.objectContaining({
        errorId: error.requestId, step: 'Handle GET /api/agents',
      }));
    } finally { localLog.mockRestore(); }
  });

  it('tracks probe, parser, origin and unmatched replies and keeps typed route operations separate', async () => {
    const { reporter, reports } = createRecordingReporter({ ids: [], iso: '2026-01-01T00:00:00Z' });
    const { observability } = createRecordingObservability();
    const end = vi.fn();
    const run = vi.fn(observability.trackOperation);
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [],
      errors: { reporter, observability: { trackRequest: () => ({ end }), trackOperation: run } },
    });
    daemonsToStop.push(daemon);
    const cases = [
      ['/health', {}, 200], ['/api/runs', { method: 'POST', headers: { 'content-type': 'application/json', origin: daemon.url }, body: '{' }, 400],
      ['/api/runs', { method: 'POST', headers: { origin: 'https://foreign.invalid' } }, 403],
      ['/unrecognized', {}, 404], ['/api/daemon/status', {}, 200],
    ] as const;
    for (const [path, init, status] of cases) {
      const response = await fetch(daemon.url + path, init);
      await response.text();
      expect(response.status).toBe(status);
    }
    expect(end.mock.calls).toEqual([
      [{ statusCode: 200, routePattern: '/health' }], [{ statusCode: 400, routePattern: 'unmatched' }],
      [{ statusCode: 403, routePattern: 'unmatched' }], [{ statusCode: 404, routePattern: 'unmatched' }],
      [{ statusCode: 200, routePattern: '/api/daemon/status' }],
    ]);
    expect(run.mock.calls.map(([input]) => input.attributes?.['http.route'])).toContain('/api/daemon/status');
    expect(reports).toEqual([]);
  });

  describe('toolRegistrations', () => {
    const noopHandler = async (): Promise<string> => 'ok';
    const allowAll = { authorize: (): 'allow' => 'allow' };

    it('boots with host-contributed tool registrations', async () => {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir,
        packs: [makePingPack()],
        toolRegistrations: [
          { descriptor: { id: 'page.click' }, handler: noopHandler, policy: allowAll },
          { descriptor: { id: 'page.fill' }, handler: noopHandler, policy: allowAll },
        ],
      });
      daemonsToStop.push(daemon);

      const res = await fetch(`${daemon.url}/api/ping`);
      expect(res.status).toBe(200);
    });

    it('rejects when two host registrations share a descriptor id', async () => {
      const dataDir = makeTempDataDir();
      await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir,
        packs: [makePingPack()],
        toolRegistrations: [
          { descriptor: { id: 'page.click' }, handler: noopHandler, policy: allowAll },
          { descriptor: { id: 'page.click' }, handler: noopHandler, policy: allowAll },
        ],
      })).rejects.toThrow('tool "page.click" is already registered');
    });

    // The point of the shared registry: a host tool and the preset's own tools go through ONE
    // ToolExecutor, so they necessarily share an id space. A collision proves they landed in the
    // same registry rather than in a parallel one.
    it('rejects when a host registration collides with one of the preset\'s own tools', async () => {
      const dataDir = makeTempDataDir();
      await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir,
        packs: [makePingPack()],
        toolRegistrations: [
          { descriptor: { id: 'daemon.db.inspect' }, handler: noopHandler, policy: allowAll },
        ],
      })).rejects.toThrow('tool "daemon.db.inspect" is already registered');
    });

    it('releases the sqlite handles it had already opened when a registration collides', async () => {
      const dataDir = makeTempDataDir();
      await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir,
        packs: [makePingPack()],
        toolRegistrations: [
          { descriptor: { id: 'terminal.create' }, handler: noopHandler, policy: allowAll },
        ],
      })).rejects.toThrow(/already registered/);

      // A leaked handle would keep the file locked; a fresh daemon on the same dataDir proves it
      // was released.
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
      daemonsToStop.push(daemon);
      expect((await fetch(`${daemon.url}/api/ping`)).status).toBe(200);
    });
  });

  // The route that makes `toolRegistrations` reachable by an agent. Without it the registry is
  // complete and correct and nothing can call it, which is the state this preset shipped in.
  describe('delegated tool calls', () => {
    const allowAll = { authorize: (): 'allow' => 'allow' };

    /** Starts a run through the real route so the delegated call has an existing run to target. */
    async function startRun(url: string): Promise<string> {
      const response = await fetch(`${url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contextRef: 'delegated-context', agentId: 'complete' }),
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { run: { id: string } }).run.id;
    }

    async function callDelegatedTool(
      url: string,
      body: Record<string, unknown>,
    ): Promise<{ status: number; json: unknown }> {
      const response = await fetch(`${url}/api/delegated-tool-calls`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: await response.json() };
    }

    it('executes a host registration through the shared ToolExecutor', async () => {
      const seen: unknown[] = [];
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, resolveDelegatedPrincipal: () => ({ id: 'test-host' }),
        dataDir: makeTempDataDir(),
        packs: [makePingPack()],
        toolRegistrations: [{
          descriptor: { id: 'page.click',
            inputSchema: { type: 'object', required: ['element'], additionalProperties: false,
              properties: { element: { type: 'string' } } },
            inputExample: { element: 'save' } },
          handler: async (ctx) => {
            seen.push(ctx.input);
            return { clicked: true };
          },
          policy: allowAll,
        }],
      });
      daemonsToStop.push(daemon);
      const runId = await startRun(daemon.url);

      const { status, json } = await callDelegatedTool(daemon.url, {
        runId, toolUseId: 'use-1', toolId: 'page.click', input: { element: 'save' },
      });

      expect(status).toBe(200);
      expect(json).toMatchObject({ result: { status: 'completed', output: { clicked: true } } });
      expect(seen).toEqual([{ element: 'save' }]);
    });

    // Inertness must come from the policy, not from the route being absent — an unreachable route
    // is indistinguishable from a broken build, which is why this preset mounts it regardless.
    it('is reachable but refused when the tool keeps a deny-by-default policy', async () => {
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, resolveDelegatedPrincipal: () => ({ id: 'test-host' }),
        dataDir: makeTempDataDir(),
        packs: [makePingPack()],
        toolRegistrations: [{
          descriptor: { id: 'page.click' },
          handler: async () => 'never runs',
          policy: { authorize: (): 'deny' => 'deny' },
        }],
      });
      daemonsToStop.push(daemon);
      const runId = await startRun(daemon.url);

      const { status, json } = await callDelegatedTool(daemon.url, {
        runId, toolUseId: 'use-1', toolId: 'page.click', input: {},
      });

      expect(status).toBe(403);
      expect(json).toMatchObject({ error: { code: 'TOOL_OPERATION_DENIED' } });
    });

    it('refuses tool execution when the host supplies no principal resolver', async () => {
      const principals: string[] = [];
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir: makeTempDataDir(),
        packs: [makePingPack()],
        toolRegistrations: [{
          descriptor: { id: 'page.click' },
          handler: async () => 'ok',
          policy: {
            authorize: (ctx): 'allow' => {
              principals.push(ctx.principal.id);
              return 'allow';
            },
          },
        }],
      });
      daemonsToStop.push(daemon);
      const runId = await startRun(daemon.url);

      const response = await callDelegatedTool(daemon.url, { runId, toolUseId: 'u', toolId: 'page.click', input: {} });

      expect(response.status).toBe(500);
      expect(principals).toEqual([]);
    });

    it('runs as the host-resolved principal, and passes it the request', async () => {
      const principals: Array<{ id: string; roles?: readonly string[] }> = [];
      const requests: unknown[] = [];
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir: makeTempDataDir(),
        packs: [makePingPack()],
        resolveDelegatedPrincipal: (request) => {
          requests.push({ toolId: request.toolId, toolUseId: request.toolUseId });
          return { id: 'editor-7', roles: ['editor'] };
        },
        toolRegistrations: [{
          descriptor: { id: 'page.click' },
          handler: async () => 'ok',
          policy: {
            authorize: (ctx): 'allow' => {
              principals.push(ctx.principal);
              return 'allow';
            },
          },
        }],
      });
      daemonsToStop.push(daemon);
      const runId = await startRun(daemon.url);

      await callDelegatedTool(daemon.url, { runId, toolUseId: 'u-9', toolId: 'page.click', input: {} });

      expect(principals).toEqual([{ id: 'editor-7', roles: ['editor'] }]);
      expect(requests).toEqual([{ toolId: 'page.click', toolUseId: 'u-9' }]);
    });

    /**
     * The Route-vs-Tool Gap, proven closed end-to-end over real HTTP — the failure this whole
     * refactor exists to make unrepresentable.
     *
     * Before `Pack.tools`, `terminal.create` was registered into the shared registry in one step
     * and `registerTerminalRoutes` mounted in another, so a route-level switch would have removed
     * `POST /api/terminals` while leaving the pty tool live behind the always-mounted delegated
     * route. This test asserts both halves at once against a running daemon: no terminal route AND
     * no reachable terminal tool.
     */
    it('a disabled feature is unreachable through the delegated-tool route too, not just missing its own routes', async () => {
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, resolveDelegatedPrincipal: () => ({ id: 'test-host' }),
        dataDir: makeTempDataDir(),
        packs: [makePingPack()],
        features: { terminal: false },
      });
      daemonsToStop.push(daemon);
      const runId = await startRun(daemon.url);

      expect(daemon.activeFeatures).not.toContain('terminal');
      // The feature's own route is gone.
      expect((await fetch(`${daemon.url}/api/terminals`)).status).toBe(404);
      // And so is the tool: the delegated door is still mounted (that is deliberate — an absent
      // route is indistinguishable from a broken build), but nothing answers behind it.
      const { status, json } = await callDelegatedTool(daemon.url, {
        runId, toolUseId: 'use-1', toolId: 'terminal.create', input: { cwd: '/tmp' },
      });
      expect(status).toBe(404);
      expect(json).toEqual({ error: { code: 'UNKNOWN_TOOL', message: 'There is no tool named "terminal.create". Find tools with search_tools.' } });
    });

    it('mounts the default terminal routes and enforces authorization at dispatch', async () => {
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, resolveDelegatedPrincipal: () => ({ id: 'test-host' }), dataDir: makeTempDataDir(), packs: [makePingPack()] });
      daemonsToStop.push(daemon);
      const runId = await startRun(daemon.url);

      expect(daemon.activeFeatures).toContain('terminal');
      const { status, json } = await callDelegatedTool(daemon.url, {
        runId, toolUseId: 'use-1', toolId: 'terminal.create', input: { cwd: '/tmp' },
      });
      expect((await fetch(`${daemon.url}/api/terminals`)).status).toBe(200);
      expect(status).toBe(403);
      expect(json).toMatchObject({ error: { code: 'TOOL_OPERATION_DENIED' } });
    });

    it('reports an unknown run rather than executing anything', async () => {
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir: makeTempDataDir(),
        packs: [makePingPack()],
      });
      daemonsToStop.push(daemon);

      const { status } = await callDelegatedTool(daemon.url, {
        runId: 'no-such-run', toolUseId: 'u', toolId: 'page.click', input: {},
      });

      expect(status).toBe(404);
    });
  });

  it('honors a capability denial from the preset config, removing the feature and its tools together', async () => {
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir: makeTempDataDir(),
      packs: [makePingPack()],
      capabilities: { 'host:exec': false },
    });
    daemonsToStop.push(daemon);

    // The coarse switch reaches both halves at once: two route families gone, and the pty tool
    // absent from the shared registry rather than merely unrouted.
    expect(daemon.activeFeatures).not.toContain('terminal');
    expect(daemon.activeFeatures).not.toContain('hostTools');
    expect((await fetch(`${daemon.url}/api/terminals`)).status).toBe(404);
    expect((await fetch(`${daemon.url}/api/editors`)).status).toBe(404);
  });

  it('serves the readiness probe with the real kernel-owned sqlite handle and its own version', async () => {
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const body = (await (await fetch(`${daemon.url}/api/ready`)).json()) as {
      ok: boolean;
      version: string;
      checks: Record<string, boolean>;
    };
    expect(body).toMatchObject({ ok: true, checks: { db: true, notShuttingDown: true } });
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('reports every composed feature, so "is X actually on?" is answerable without reading source', async () => {
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    expect(daemon.activeFeatures).toEqual([
      'health', 'runs', 'agents', 'hostTools', 'modelProxy', 'activeContext', 'terminal',
      'daemonDb', 'toolCatalog', 'delegatedToolCalls', 'connectors', 'research', 'daemonStatus',
    ]);
  });

  it('substitutes 127.0.0.1 into the reported URL when bound to 0.0.0.0', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], host: '0.0.0.0' });
    daemonsToStop.push(daemon);

    expect(daemon.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await fetch(`${daemon.url}/api/ping`);
    expect(res.status).toBe(200);
  });

  it('serves GET /api/daemon/status', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/daemon/status`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DaemonStatusResponse;
    expect(body).toMatchObject({ ok: true, host: '127.0.0.1', dataDir, shuttingDown: false });
    expect(typeof body.version).toBe('string');
    expect(body.port).toBe(Number(new URL(daemon.url).port));
    expect(typeof body.pid).toBe('number');
  });

  // The only test in this file that runs the REAL `detectAgents()` probe (its neighbour below
  // injects a fake detector). That probe spawns a version/auth check for all 24 registered agent
  // CLIs concurrently and costs ~4.7s on the machine this was last measured on — over vitest's
  // 5000ms default before the daemon boot and HTTP round trip are even counted, so the default
  // makes this test's outcome a property of the developer's PATH rather than of the code. Timing
  // out here has never meant a regression; it means the machine has more agent CLIs installed.
  it('serves GET /api/agents, projecting the real @jini-ai/agent-runtime registry with zero config', { timeout: 60_000 }, async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/agents`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      agents: Array<{
        id: string;
        name: string;
        available: boolean;
        models: Array<{ id: string; label: string }>;
        reasoningOptions?: Array<{ id: string; label: string }>;
        modelsSource: 'live' | 'fallback';
      }>;
    };
    expect(body.agents.length).toBeGreaterThan(0);
    expect(body.agents.find((a) => a.id === 'claude')).toMatchObject({
      id: 'claude',
      name: expect.any(String),
      available: expect.any(Boolean),
      models: expect.any(Array),
      modelsSource: expect.stringMatching(/^(live|fallback)$/),
    });
    // Discovery data crosses HTTP; spawn-only RuntimeAgentDef details still do not.
    for (const agent of body.agents) {
      expect(agent).not.toHaveProperty('bin');
      expect(agent).not.toHaveProperty('path');
      expect(agent).not.toHaveProperty('buildArgs');
      expect(agent).not.toHaveProperty('env');
    }
  });

  it('caches daemon-owned agent detection and reruns it only through POST /api/agents/rescan', async () => {
    const dataDir = makeTempDataDir();
    const detected = {
      id: 'test-agent',
      name: 'Test Agent',
      available: true,
      models: [{ id: 'test-model', label: 'Test Model' }],
      reasoningOptions: [{ id: 'high', label: 'High' }],
      modelsSource: 'live',
      streamFormat: 'jsonl',
      bin: 'not-exposed',
      versionArgs: ['--version'],
    } as DetectedAgent;
    const agentDetector = vi.fn(async () => [detected]);
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      agentDetector,
    });
    daemonsToStop.push(daemon);

    const first = await fetch(`${daemon.url}/api/agents`);
    const second = await fetch(`${daemon.url}/api/agents`);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(agentDetector).toHaveBeenCalledTimes(1);

    const rescanned = await fetch(`${daemon.url}/api/agents/rescan`, {
      method: 'POST',
      headers: { Origin: daemon.url, Host: new URL(daemon.url).host },
    });
    expect(rescanned.status).toBe(200);
    expect(agentDetector).toHaveBeenCalledTimes(2);
    await expect(rescanned.json()).resolves.toEqual({
      agents: [{
        id: 'test-agent',
        name: 'Test Agent',
        available: true,
        models: [{ id: 'test-model', label: 'Test Model' }],
        reasoningOptions: [{ id: 'high', label: 'High' }],
        modelsSource: 'live',
      }],
    });
  });

  it('serves POST /api/resources/:resourceRef/open-in, denying every call by default (denyAllWorkspaceRoots) with no resolveWorkspaceRoot configured', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/resources/some-resource/open-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ editorId: 'vscode' }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('serves POST /api/resources/:resourceRef/open-in for real once resolveWorkspaceRoot is configured (still 409 CONFLICT when the editor is not installed, proving the resolver actually ran)', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      resolveWorkspaceRoot: ({ request }) => (request.resourceRef === 'known-resource' ? dataDir : null),
    });
    daemonsToStop.push(daemon);

    const denied = await fetch(`${daemon.url}/api/resources/unknown-resource/open-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ editorId: 'vscode' }),
    });
    expect(denied.status).toBe(404);

    const allowed = await fetch(`${daemon.url}/api/resources/known-resource/open-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ editorId: 'vscode' }),
    });
    // Not 404: the resolver ran and returned a real directory. Whether vscode is actually
    // installed on this test machine is unknowable and irrelevant to what this test proves — only
    // that the resolver wiring, not the launch outcome, is what's under test.
    expect(allowed.status).not.toBe(404);
    expect([200, 409, 400]).toContain(allowed.status);
  });

  it('mounts product-owned HTTP extensions without making the host depend on their packages', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      httpExtensions: [
        (app) => {
          app.get('/api/extension-probe', (_req, res) => {
            res.status(200).json({ ok: true });
          });
        },
      ],
    });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/extension-probe`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("hands an http extension the daemon's route host, so a route list it mounts answers by the daemon's origin policy", async () => {
    const dataDir = makeTempDataDir();
    const catalog = { search: () => [], describe: () => null };
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      httpExtensions: [
        (app, { routeHost }) => { mountRoutes({ app, routes: componentCatalogRoutes({ deps: { catalog }, host: routeHost }) }); },
      ],
    });
    daemonsToStop.push(daemon);

    const sameOrigin = await fetch(`${daemon.url}/api/components/search?q=table`, { headers: { origin: daemon.url } });
    expect([sameOrigin.status, await sameOrigin.json()]).toEqual([200, { hits: [] }]);
    const foreign = await fetch(`${daemon.url}/api/components/search?q=table`, { headers: { origin: 'http://evil.example.com' } });
    expect(foreign.status).toBe(403);
  });

  it('forwards errors to the route context every extension mount receives, keeping its origin policy', async () => {
    const { reporter } = createRecordingReporter({ ids: ['ERR-0000-0000-0000-0001'], iso: '2026-01-01T00:00:00.000Z' });
    const { observability } = createRecordingObservability();
    const errors = { reporter, observability };
    const seen: { adapter: unknown; context: unknown }[] = [];
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir: makeTempDataDir(),
      packs: [makePingPack()],
      errors,
      httpExtensions: [(_app, { adapter, routeHost }) => { seen.push({ adapter, context: routeHost.context }); }],
    });
    daemonsToStop.push(daemon);
    expect(seen).toHaveLength(1);
    expect((seen[0]!.adapter as { errors?: unknown }).errors).toBe(errors);
    expect(seen[0]!.context).toBe(seen[0]!.adapter);
    expect(typeof (seen[0]!.adapter as { originPolicy?: unknown }).originPolicy).toBe('object');
  });

  it('lets a host mount an extra ServerRoute[] through httpExtensions and release the listener that list owns from onShutdown', async () => {
    const dataDir = makeTempDataDir();
    // Stands in for any host-owned resource a mounted route list holds open (a loopback callback listener, a socket).
    const hostListener = { open: false, closeCalls: 0 };
    const hostRoutes: ServerRoute[] = [
      {
        method: 'POST',
        path: '/api/host-mounted/open',
        handler: () => {
          hostListener.open = true;
          return Response.json({ ok: true });
        },
      },
    ];
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      httpExtensions: [(app) => { mountRoutes({ app, routes: hostRoutes }); }],
      onShutdown: () => {
        hostListener.closeCalls += 1;
        hostListener.open = false;
      },
    });

    const res = await fetch(`${daemon.url}/api/host-mounted/open`, { method: 'POST', headers: { origin: daemon.url } });
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
    expect(hostListener).toEqual({ open: true, closeCalls: 0 });

    await daemon.stop();
    expect(hostListener).toEqual({ open: false, closeCalls: 1 });
  });

  it('serves POST /api/proxy/<id>/stream for a host-injected provider (no server-side credentials needed to reach the route)', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    // The injected stub accepts any body: proves the route the host's registration names is mounted and reachable (not a 404).
    const res = await fetch(`${daemon.url}/api/proxy/fixture/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).not.toBe(404);
  });

  it('serves GET and POST /api/active zero-config, always resolving an unknown resource (denyAllWorkspaceRoots-shaped honest default)', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const setRes = await fetch(`${daemon.url}/api/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceRef: 'some-resource' }),
    });
    expect(setRes.status).toBe(200);

    const getRes = await fetch(`${daemon.url}/api/active`);
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as { resourceRef: string | null; resourceName: string | null };
    expect(body.resourceRef).toBe('some-resource');
    expect(body.resourceName).toBeNull();
  });

  it('serves POST /api/terminals zero-config, denying every call by default (no resolveWorkspaceRoot configured — the same denyAllWorkspaceRoots default host-tools already uses)', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/terminals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceRef: 'some-resource' }),
    });
    expect(res.status).toBe(404);
  });

  it('serves POST /api/terminals with resolveWorkspaceRoot configured, but still denies terminal.create by policy (denyAllTerminalCreatePolicy — a real PTY spawn needs an explicit host opt-in)', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      resolveWorkspaceRoot: ({ request }) => (request.resourceRef === 'known-resource' ? dataDir : null),
    });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/terminals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceRef: 'known-resource' }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('TOOL_OPERATION_DENIED');
  });

  it('serves GET /api/daemon/db zero-config, denying every call by default (denyAllDaemonDbPolicy)', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/daemon/db`);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('TOOL_OPERATION_DENIED');
  });

  it('leaves incubating memory/media routes to the product composition root', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    expect((await fetch(`${daemon.url}/api/memory`)).status).toBe(404);
    expect((await fetch(`${daemon.url}/api/media/tasks/unknown`)).status).toBe(404);
  });

  it('serves the complete HTTP run vertical slice: create, SSE replay/reconnect, cancel, and durable replay after restart', async () => {
    const dataDir = makeTempDataDir();
    let completedRunId = '';
    const activeRunLifecycles = new Map<string, RunStartContext['lifecycle']>();
    const onRunStarted = async ({ request, run, lifecycle }: RunStartContext) => {
      if (request.agentId === 'complete') {
        await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'hello from driver' } } });
        await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
        return;
      }
      activeRunLifecycles.set(run.id, lifecycle);
      lifecycle.onCancelRequested({ runId: run.id, listener: () => {
        void lifecycle.finish({ runId: run.id, status: 'cancelled', code: null, signal: 'SIGTERM', resumable: false });
      } });
    };

    const first = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [], onRunStarted });
    try {
      const createdResponse = await fetch(`${first.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contextRef: 'http-restart-context', idempotencyKey: 'completed-request', agentId: 'complete' }),
      });
      expect(createdResponse.status).toBe(201);
      const created = (await createdResponse.json()) as { run: { id: string; state: string }; started: boolean };
      expect(created).toMatchObject({ started: true, run: { state: 'succeeded' } });
      completedRunId = created.run.id;

      const eventResponse = await fetch(`${first.url}/api/runs/${created.run.id}/events`);
      expect(eventResponse.headers.get('content-type')).toContain('text/event-stream');
      const events = parseSseEvents(await eventResponse.text());
      expect(events.map((event) => event.event)).toEqual(['start', 'agent', 'end']);
      expect(events[1]?.data.payload).toMatchObject({ type: 'text_delta', delta: 'hello from driver' });

      const reconnect = await fetch(`${first.url}/api/runs/${created.run.id}/events`, {
        headers: { 'Last-Event-ID': events[events.length - 1]!.id },
      });
      const reconnectEvents = parseSseEvents(await reconnect.text());
      expect(reconnectEvents.map((event) => event.event)).toEqual(['end']);

      const duplicateResponse = await fetch(`${first.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contextRef: 'http-restart-context', idempotencyKey: 'completed-request', agentId: 'complete' }),
      });
      expect(await duplicateResponse.json()).toMatchObject({ started: false, run: { id: created.run.id } });

      const cancellableResponse = await fetch(`${first.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contextRef: 'http-cancel-context', agentId: 'wait' }),
      });
      const cancellable = (await cancellableResponse.json()) as { run: { id: string } };
      // This request stays open until the driver emits/finishes below. It
      // verifies that the HTTP route is not merely replaying terminal history:
      // a client which was already subscribed receives a live event.
      const liveEventResponse = await fetch(`${first.url}/api/runs/${cancellable.run.id}/events`);
      expect(liveEventResponse.headers.get('content-type')).toContain('text/event-stream');
      await activeRunLifecycles.get(cancellable.run.id)!.emit({ runId: cancellable.run.id, input: {
        event: 'agent',
        data: { type: 'status', label: 'waiting for cancellation' },
      } });
      const cancelled = await fetch(`${first.url}/api/runs/${cancellable.run.id}/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'test cancellation' }),
      });
      expect(cancelled.status).toBe(200);
      const liveEvents = parseSseEvents(await liveEventResponse.text());
      expect(liveEvents.map((event) => event.event)).toEqual(['start', 'agent', 'end']);
      expect(liveEvents[1]?.data.payload).toMatchObject({ type: 'status', label: 'waiting for cancellation' });
      expect(await (await fetch(`${first.url}/api/runs/${cancellable.run.id}`)).json()).toMatchObject({ run: { state: 'cancelled' } });
    } finally {
      await first.stop();
    }

    const restarted = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [] });
    daemonsToStop.push(restarted);
    expect(await (await fetch(`${restarted.url}/api/runs/${completedRunId}`)).json()).toMatchObject({ run: { id: completedRunId, state: 'succeeded' } });
    const replayed = parseSseEvents(await (await fetch(`${restarted.url}/api/runs/${completedRunId}/events`)).text());
    expect(replayed.map((event) => event.event)).toEqual(['start', 'agent', 'end']);
  });

  it('resolveRunInput, when supplied with no onRunStarted, builds a default RunStartHandler that drives the real zero-config AgentExecutor', async () => {
    const dataDir = makeTempDataDir();
    const resolveRunInputCalls: unknown[] = [];
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [],
      resolveRunInput: (ctx) => {
        resolveRunInputCalls.push(ctx);
        // No agent named this is registered anywhere — proves the resolved input really reached
        // the real zero-config AgentExecutor (AGENT_NOT_FOUND is that executor's own rejection),
        // without needing to spawn a real subprocess for a happy-path assertion.
        return { agentId: 'no-such-agent', prompt: 'hi', cwd: dataDir };
      },
    });
    daemonsToStop.push(daemon);

    const response = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contextRef: 'resolve-run-input-context', agentId: 'whatever-the-request-says' }),
    });

    expect(resolveRunInputCalls).toEqual([{ runId: expect.any(String), contextRef: 'resolve-run-input-context', agentId: 'whatever-the-request-says' }]);
    // runStartRoute.handle() catches the rejecting onStarted, finishes the run failed, and
    // returns a generic internal-error response rather than the raw AgentExecutorError.
    expect(response.status).toBe(500);
    const runId = (resolveRunInputCalls[0] as { runId: string }).runId;
    expect(await (await fetch(`${daemon.url}/api/runs/${runId}`)).json()).toMatchObject({ run: { state: 'failed' } });
  });

  it('runs a free OpenCode model fixture through the scoped MCP bridge to terminal success', async () => {
    const dataDir = makeTempDataDir();
    const executable = join(dataDir, 'opencode');
    writeFileSync(executable, readFileSync(new URL('./fixtures/opencode-cli.cjs', import.meta.url)), { mode: 0o700 });
    const env = { PATH: process.env.PATH ?? '', HOME: dataDir, OPENCODE_BIN: executable, OPENCODE_PID: 'parent' };
    const calls: { runId: string; principal: string; input: unknown }[] = [];
    const recordFinished = vi.fn();
    const { reporter } = createRecordingReporter({ ids: [], iso: '2026-01-01T00:00:00Z' });
    const { observability } = createRecordingObservability();
    let daemonUrl = '';
    const prepareHttp = async ({ runId }: { runId: string }) => {
      const host = await assembleRunToolHost({ runId, resolveBaseUrl: () => daemonUrl });
      return startMcpHttpToolServer(host.required, { ...host.options, sessionMode: true });
    };
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [], env,
      errors: { reporter, observability: { ...observability, recordFinished } },
      resolveDelegatedPrincipal: () => ({ id: 'fixture-owner' }),
      resolveRunInput: () => ({
        agentId: 'opencode', prompt: 'Run the scoped fixture lookup', cwd: dataDir,
        model: 'opencode/fixture-free', permissionMode: 'restricted', env,
      }),
      agentExecutor: { hostEnv: env, mcpJsonInjection: {
        command: 'unused-stdio-fixture', daemonUrl: 'http://unused.invalid', httpPolicy: 'required', prepareHttp,
      } },
      toolRegistrations: [{
        descriptor: { id: 'fixture.lookup', readOnly: true, inputSchema: {
          type: 'object', required: ['key'], additionalProperties: false, properties: { key: { type: 'string' } },
        } },
        policy: { authorize: ({ principal }) => principal.id === 'fixture-owner' ? 'allow' : 'deny' },
        handler: async ({ run, principal, input }) => {
          calls.push({ runId: run.id, principal: principal.id, input });
          return { value: 'scoped fixture value' };
        },
      }],
    });
    daemonsToStop.push(daemon);
    daemonUrl = daemon.url;

    const response = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contextRef: 'opencode-free-fixture', agentId: 'opencode' }),
    });
    expect(response.status).toBe(201);
    const { run } = await response.json() as { run: { id: string } };
    const stream = await fetch(`${daemon.url}/api/runs/${run.id}/events`, { signal: AbortSignal.timeout(10_000) });
    const events = parseSseEvents(await stream.text());
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ event: 'end', data: { payload: { status: 'succeeded', code: 0 } } });
    expect(calls).toEqual([{ runId: run.id, principal: 'fixture-owner', input: { key: 'free' } }]);
    expect(recordFinished).toHaveBeenCalledWith(expect.objectContaining({ traceId: run.id, kind: 'startup', name: 'process.spawn' }));
    expect(recordFinished).toHaveBeenCalledWith(expect.objectContaining({ traceId: run.id, kind: 'startup', name: 'stream.provider-wait' }));
    expect(events).toContainEqual(expect.objectContaining({ event: 'agent', data: expect.objectContaining({
      payload: { type: 'text_delta', delta: 'OpenCode fixture completed.' },
    }) }));
  });

  it('stop() ends a run the built-in executor is still driving, and its event stream hears it', async () => {
    const dataDir = makeTempDataDir();
    const executable = join(dataDir, 'opencode');
    writeFileSync(executable, readFileSync(new URL('./fixtures/opencode-cli.cjs', import.meta.url)), { mode: 0o700 });
    const env = { PATH: process.env.PATH ?? '', HOME: dataDir, OPENCODE_BIN: executable };
    let daemonUrl = '';
    const prepareHttp = async ({ runId }: { runId: string }) => {
      const host = await assembleRunToolHost({ runId, resolveBaseUrl: () => daemonUrl });
      return startMcpHttpToolServer(host.required, { ...host.options, sessionMode: true });
    };
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [], env,
      resolveRunInput: () => ({
        agentId: 'opencode', prompt: 'Wait for shutdown', cwd: dataDir,
        model: 'opencode/fixture-free', permissionMode: 'restricted', env,
      }),
      agentExecutor: { hostEnv: env, mcpJsonInjection: {
        command: 'unused-stdio-fixture', daemonUrl: 'http://unused.invalid', httpPolicy: 'required', prepareHttp,
      } },
    });
    daemonsToStop.push(daemon);
    daemonUrl = daemon.url;

    const response = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contextRef: 'shutdown-fixture', agentId: 'opencode' }),
    });
    const { run } = await response.json() as { run: { id: string; state: string } };
    expect(run.state).toBe('running');
    const stream = await fetch(`${daemon.url}/api/runs/${run.id}/events`, { signal: AbortSignal.timeout(10_000) });
    const body = stream.text();

    await daemon.stop();

    expect(parseSseEvents(await body).at(-1)).toMatchObject({ event: 'end', data: { payload: { status: 'failed', resumable: true } } });
  });

  it('onRunStarted takes precedence over resolveRunInput when both are supplied', async () => {
    const dataDir = makeTempDataDir();
    const resolveRunInputCalls: unknown[] = [];
    const onRunStarted = async ({ run, lifecycle }: RunStartContext) => {
      await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
    };
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [],
      onRunStarted,
      resolveRunInput: (ctx) => {
        resolveRunInputCalls.push(ctx);
        return { agentId: 'unused', prompt: 'unused', cwd: dataDir };
      },
    });
    daemonsToStop.push(daemon);

    const response = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contextRef: 'precedence-context' }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(resolveRunInputCalls).toEqual([]);
  });

  it("mounts a caller pack's own route (proves mountPackHttp ordering)", async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/ping`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('composes a pack whose deps are satisfied via the bindings customizer', async () => {
    const dataDir = makeTempDataDir();
    interface Greeter {
      greeting: string;
    }
    const { token } = await import('@jini-ai/core');
    const GreeterToken = token<Greeter, 'test.greeter'>({ id: 'test.greeter' });
    const greetPack = definePack({
      name: 'greet',
      deps: [GreeterToken],
      services: (c) => ({ say: () => c.get({ token: GreeterToken }).greeting }),
    }, {
      http: ({ app, services }) => {
        (app as { get: (path: string, handler: (req: unknown, res: { json: (b: unknown) => void }) => void) => void }).get(
          '/api/greet',
          (_req, res) => res.json({ greeting: services.say() }),
        );
      },
    });

    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [greetPack],
      bindings: (b) => b.bind({ token: GreeterToken, impl: { greeting: 'hi' } }),
    });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/greet`);
    expect(await res.json()).toEqual({ greeting: 'hi' });
  });

  it('auto-binds AgentExecutorToken alongside EventLogToken/RunLifecycleToken with zero caller config', async () => {
    const dataDir = makeTempDataDir();
    const kernelToken = { token: AgentExecutorToken };
    if (!isKernelExecutorToken(kernelToken)) throw new Error('unexpected kernel executor token id');
    const agentExecutorPack = definePack({
      name: 'agent-executor-probe',
      deps: [kernelToken.token],
      services: (c) => ({ hasRun: () => typeof c.get({ token: AgentExecutorToken }).run === 'function' }),
    }, {
      http: ({ app, services }) => {
        (app as { get: (path: string, handler: (req: unknown, res: { json: (b: unknown) => void }) => void) => void }).get(
          '/api/agent-executor-probe',
          (_req, res) => res.json({ hasRun: services.hasRun() }),
        );
      },
    });

    // No `bindings` customizer supplied — proves AgentExecutorToken resolves
    // from createLocalNodeDaemon's own automatic kernel bindings alone, the
    // same zero-config guarantee EventLogToken/RunLifecycleToken already
    // have (see this module's KernelBoundIds doc).
    //
    // A checked token-id guard replaces the former narrowed function cast:
    // `createLocalNodeDaemon`'s own overloaded signature uses `MissingTokenIds`
    // (see @jini-ai/core/composition) to compute a pack's required token ids from
    // `token.id`'s inferred literal type, but every kernel token exported
    // from a *compiled* `@jini-ai/daemon` — not just AgentExecutorToken added
    // by this task, EventLogToken/RunLifecycleToken have the identical
    // shape — round-trips through that package's emitted `.d.ts` as
    // `Token<T, string>` (widened, not the literal `'jini.agentExecutor'`).
    // Before this guard, a pack depending solely on such a dist-imported token had not been
    // exercised through this exact zero-bindings-customizer call shape
    // (the typecheck.ts proof uses a token declared inline in the same compilation unit;
    // its explicit literal id type preserves the compile-time binding gate).
    // This remains a pre-existing `@jini-ai/core`/`@jini-ai/daemon`
    // type-emission gap, out of this task's scope to fix. The guard validates
    // the actual exported id and narrows that existing token without replacing it.
    // This call proves the *runtime* wiring with no bindings customizer and no unsafe cast;
    // removing the kernel's automatic binding must fail the same HTTP assertion below.
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [agentExecutorPack] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/agent-executor-probe`);
    expect(await res.json()).toEqual({ hasRun: true });
  });

  it('C64: the composed env carries the resolved bind host; process.env is never mutated', async () => {
    const composeSpy = vi.spyOn(KernelCompositionModule, 'composeJiniKernel');
    try {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], host: '127.0.0.1' });
      daemonsToStop.push(daemon);

      expect(composeSpy.mock.calls[0]![0].env!.JINI_BIND_HOST).toBe('127.0.0.1');
      expect(process.env.JINI_BIND_HOST).toBeUndefined();
    } finally { composeSpy.mockRestore(); }
  });

  it('allows an unauthenticated request when no apiToken is configured (default)', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/ping`);
    expect(res.status).toBe(200);
  });

  it('allows a loopback caller with a correct bearer token when apiToken is configured', async () => {
    process.env.JINI_API_TOKEN = 'integration-secret';
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/ping`, { headers: { Authorization: 'Bearer integration-secret' } });
    expect(res.status).toBe(200);
  });

  it('honors a custom apiToken env var name', async () => {
    process.env['CUSTOM_TOKEN'] = 'custom-secret';
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      apiToken: { tokenEnvVar: 'CUSTOM_TOKEN' },
    });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/ping`, { headers: { Authorization: 'Bearer custom-secret' } });
    expect(res.status).toBe(200);
    delete process.env['CUSTOM_TOKEN'];
  });

  const lanAddress = findExternalIPv4Address();
  // The bearer-auth middleware unconditionally exempts loopback peers (by design — see
  // packages/http/src/api-security-middleware.ts's own doc), so the 401 branch can only be
  // observed via a real, non-loopback TCP connection. Requires a routable non-loopback IPv4
  // interface on the machine running this suite; skips gracefully (rather than failing) in a
  // fully loopback-only sandbox. The loopback-vs-non-loopback branch itself already has 100%
  // coverage at the unit level in packages/http/src/__tests__/api-security-middleware.test.ts —
  // this test's job is only to prove the real, assembled pipeline rejects too, not to re-derive
  // that unit coverage.
  it.skipIf(lanAddress == null)(
    'rejects a non-loopback caller with 401 when apiToken is configured and no bearer token is sent',
    async () => {
      process.env.JINI_API_TOKEN = 'integration-secret';
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], host: '0.0.0.0' });
      daemonsToStop.push(daemon);

      const port = Number(new URL(daemon.url).port);
      const res = await fetch(`http://${lanAddress}:${port}/api/ping`);
      expect(res.status).toBe(401);
    },
  );

  // `security` forwards straight into `composeJiniKernel`'s own `sidecar-strict` mode — see that
  // module's `security: sidecar-strict` describe block (and builtin-features.test.ts's own) for the
  // mode's full behavior matrix. These two only prove THIS preset's wiring: that passing `security`
  // here actually reaches the kernel instead of being silently dropped in favor of the hardcoded
  // `jini-local` default.
  it('rejects even a loopback caller with 401 when security selects sidecar-strict — the whole point of the mode', async () => {
    process.env['STRICT_TOKEN'] = 'strict-secret';
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      security: { mode: 'sidecar-strict', tokenEnvVar: 'STRICT_TOKEN' },
    });
    daemonsToStop.push(daemon);

    // `jini-local` (this preset's default) exempts loopback callers from the token check
    // entirely — a bare loopback fetch getting 401 here is what proves `sidecar-strict`, not
    // `jini-local`, is actually the mode running.
    const res = await fetch(`${daemon.url}/api/ping`);
    expect(res.status).toBe(401);
    delete process.env['STRICT_TOKEN'];
  });

  it('allows a loopback caller that presents the sidecar-strict bearer token', async () => {
    process.env['STRICT_TOKEN'] = 'strict-secret';
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      security: { mode: 'sidecar-strict', tokenEnvVar: 'STRICT_TOKEN' },
    });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/ping`, { headers: { Authorization: 'Bearer strict-secret' } });
    expect(res.status).toBe(200);
    delete process.env['STRICT_TOKEN'];
  });

  it('allows a same-origin-shaped GET request through the origin guard', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/ping`, {
      headers: { Origin: daemon.url, Host: new URL(daemon.url).host },
    });
    expect(res.status).toBe(200);
  });

  it('rejects a disallowed cross-origin POST with 403', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/ping`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(res.status).toBe(403);
  });

  it('honors JINI_ALLOWED_ORIGINS as an extra allow-listed cross-origin source', async () => {
    process.env.JINI_ALLOWED_ORIGINS = 'https://trusted.example.com';
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
    daemonsToStop.push(daemon);

    // POST (not GET) so the portless-loopback GET fallback can't coincidentally let this through
    // for an unrelated reason — a 403 here would mean the origin guard rejected it; the ping pack
    // has no POST handler, so a 404 (route dispatch proceeding past the guard, finding no match)
    // is the correct signal that JINI_ALLOWED_ORIGINS actually admitted this origin.
    const res = await fetch(`${daemon.url}/api/ping`, {
      method: 'POST',
      headers: { Origin: 'https://trusted.example.com' },
    });
    expect(res.status).not.toBe(403);
    expect(res.status).toBe(404);
  });

  it('stop() closes the listener: a post-stop fetch rejects', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });

    await daemon.stop();
    await expect(fetch(`${daemon.url}/api/ping`)).rejects.toThrow('fetch failed');
  });

  it('stop() releases the sqlite file handle: reopening the same path afterward does not throw', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });

    await daemon.stop();

    const reopened = SqliteModule.openSqliteEventLog({ file: join(dataDir, 'events.db'), open: openSqlite, clock: { nowMs: () => Date.now() } });
    await expect(reopened.append({ runId: 'probe', event: 'probe', data: {} })).resolves.toBeDefined();
    await reopened.close({});
  });

  it("stop() actually calls the durable EventLog's close(), and is idempotent under concurrent + repeated calls", async () => {
    const original = SqliteModule.openSqliteEventLog;
    const spy = vi
      .spyOn(SqliteModule, 'openSqliteEventLog')
      .mockImplementation((...args: Parameters<typeof original>) => {
        const real = original(...args);
        return { ...real, close: vi.fn(real.close) };
      });
    try {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
      const created = spy.mock.results[0]?.value as ReturnType<typeof original>;
      // Gap 1's byte-journal (`journal.db`) is the second `createSqliteEventLog` call this
      // function makes — `stop()` must close it too, not just the main `events.db` log (a
      // resource leak fixed 2026-07-22; see create-local-node-daemon.ts's `stop()` doc).
      const createdJournal = spy.mock.results[1]?.value as ReturnType<typeof original>;
      expect(created).toBeDefined();
      expect(createdJournal).toBeDefined();

      await Promise.all([daemon.stop(), daemon.stop()]);
      await daemon.stop();

      expect(created.close).toHaveBeenCalledTimes(1);
      expect(createdJournal.close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('runs the onShutdown hook during stop()', async () => {
    const dataDir = makeTempDataDir();
    let called = false;
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      onShutdown: () => {
        called = true;
      },
    });
    await daemon.stop();
    expect(called).toBe(true);
  });

  it('awaits an async onShutdown hook before stop() resolves', async () => {
    const dataDir = makeTempDataDir();
    let resolved = false;
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      onShutdown: async () => {
        await new Promise((r) => setTimeout(r, 5));
        resolved = true;
      },
    });
    await daemon.stop();
    expect(resolved).toBe(true);
  });

  it('still closes the EventLog (and propagates the error) when onShutdown rejects', async () => {
    const original = SqliteModule.openSqliteEventLog;
    const spy = vi
      .spyOn(SqliteModule, 'openSqliteEventLog')
      .mockImplementation((...args: Parameters<typeof original>) => {
        const real = original(...args);
        return { ...real, close: vi.fn(real.close) };
      });
    try {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
        dataDir,
        packs: [makePingPack()],
        onShutdown: () => {
          throw new Error('onShutdown failed');
        },
      });
      const created = spy.mock.results[0]?.value as ReturnType<typeof original>;
      const createdJournal = spy.mock.results[1]?.value as ReturnType<typeof original>;

      await expect(daemon.stop()).rejects.toThrow('onShutdown failed');
      expect(created.close).toHaveBeenCalledTimes(1);
      expect(createdJournal.close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('the POST /api/daemon/shutdown route triggers the same graceful stop(), reflected in isShuttingDown', async () => {
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });

    const statusBefore = (await (await fetch(`${daemon.url}/api/daemon/status`)).json()) as DaemonStatusResponse;
    expect(statusBefore.shuttingDown).toBe(false);

    const shutdownRes = await fetch(`${daemon.url}/api/daemon/shutdown`, { method: 'POST' });
    expect(shutdownRes.status).toBe(200);
    expect(await shutdownRes.json()).toEqual({ ok: true, scheduled: true });

    // requestShutdown is deferred via setImmediate (daemon-status.ts's own documented ordering,
    // preserved here) — poll until the listener has actually closed.
    await vi.waitFor(
      async () => {
        await expect(fetch(`${daemon.url}/api/ping`)).rejects.toThrow('fetch failed');
      },
      { timeout: 2000 },
    );
  });

  it('completes the whole teardown — features, discovery record, onShutdown, sqlite — even when closing the listener rejects', async () => {
    const originalCreate = SqliteModule.openSqliteEventLog;
    const sqliteSpy = vi
      .spyOn(SqliteModule, 'openSqliteEventLog')
      .mockImplementation((...args: Parameters<typeof originalCreate>) => {
        const real = originalCreate(...args);
        return { ...real, close: vi.fn(real.close) };
      });
    const closeSpy = vi
      .spyOn(HostBootstrapModule, 'closeHttpServer')
      .mockRejectedValue(new Error('listener refused to close'));
    let openServer: Server | null = null;
    try {
      const dataDir = makeTempDataDir();
      const onShutdown = vi.fn();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], onShutdown });
      openServer = daemon.server;
      const created = sqliteSpy.mock.results[0]?.value as ReturnType<typeof originalCreate>;
      const createdJournal = sqliteSpy.mock.results[1]?.value as ReturnType<typeof originalCreate>;
      const registryPath = resolveDaemonRegistryPath({ dataDir: dataDir });
      expect(existsSync(registryPath)).toBe(true);

      // The listener failing to close is a reason to report, never a reason to abandon every other
      // resource this daemon holds — a half-torn-down daemon leaks sqlite handles and leaves a
      // discovery record pointing at a process that is on its way out.
      await expect(daemon.stop()).rejects.toThrow('listener refused to close');

      expect(onShutdown).toHaveBeenCalledTimes(1);
      expect(existsSync(registryPath)).toBe(false);
      expect(created.close).toHaveBeenCalledTimes(1);
      expect(createdJournal.close).toHaveBeenCalledTimes(1);
    } finally {
      closeSpy.mockRestore();
      sqliteSpy.mockRestore();
      if (openServer) await new Promise<void>((resolve) => openServer!.close(() => resolve()));
    }
  });

  it('records a requested shutdown failure once, preserving the direct stop rejection and closing storage', async () => {
    const id = 'ERR-AAAA-BBBB-CCCC-0001';
    const failure = new Error('private shutdown detail');
    const { reporter, reports } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
    const { observability } = createRecordingObservability();
    const handles: Database.Database[] = [];
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, dataDir: makeTempDataDir(), packs: [],
      open: (file, options) => { const db = openSqlite(file, options); handles.push(db); return db; },
      errors: { reporter, observability }, onShutdown: async () => { throw failure; },
    });
    daemonsToStop.push(daemon);
    const response = await fetch(daemon.url + '/api/daemon/shutdown', { method: 'POST' });
    expect([response.status, await response.json()]).toEqual([200, { ok: true, scheduled: true }]);
    await expect(daemon.stop()).rejects.toBe(failure);
    await vi.waitFor(() => expect(reports.map(report => [report.context.incidentId, report.error])).toEqual([[id, failure]]));
    expect(handles.length).toBeGreaterThan(0);
    expect(handles.every(handle => !handle.open)).toBe(true);
  });

  it('reports a post-listening server error once and releases the runtime error listener on shutdown', async () => {
    const id = 'ERR-AAAA-BBBB-CCCC-0001';
    const failure = new Error('private listener detail');
    const { reporter, reports } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
    const { observability } = createRecordingObservability();
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [],
      errors: { reporter, observability },
    });
    daemonsToStop.push(daemon);
    daemon.server.emit('error', failure);
    expect(reports.map(report => [report.context.incidentId, report.error])).toEqual([[id, failure]]);
    await daemon.stop();
    expect(daemon.server.listenerCount('error')).toBe(0);
    expect(reports).toHaveLength(1);
  });

  it('binds an IPv6 loopback host to a URL that actually parses and answers', async ({ skip }) => {
    const unavailable = await ipv6LoopbackUnavailable();
    if (unavailable) { console.warn(unavailable); skip(); return; }
    const dataDir = makeTempDataDir();
    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], host: '::1' });
    daemonsToStop.push(daemon);

    expect(daemon.url).toMatch(/^http:\/\/\[::1\]:\d+$/);
    expect(() => new URL(daemon.url)).not.toThrow();
    expect((await fetch(`${daemon.url}/api/ping`)).status).toBe(200);
  });

  it("uses the caller's injected env for the per-route same-origin guard, not the real process env", async () => {
    // `config.env` is a documented injection point, and `composeJiniKernel` already threads it into
    // the origin-guard MIDDLEWARE. The per-route `requireSameOrigin` guard reached `process.env`
    // directly, so the two halves of the same decision could disagree: the middleware admits an
    // origin the host configured, and the route then rejects it.
    const dataDir = makeTempDataDir();
    const injectedEnv: NodeJS.ProcessEnv = { JINI_ALLOWED_ORIGINS: 'https://trusted.example.com' };
    expect(process.env.JINI_ALLOWED_ORIGINS).toBeUndefined();

    const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite,
      dataDir,
      packs: [makePingPack()],
      env: injectedEnv,
      agentDetector: async () => [],
    });
    daemonsToStop.push(daemon);

    const res = await fetch(`${daemon.url}/api/agents/rescan`, {
      method: 'POST',
      headers: { Origin: 'https://trusted.example.com' },
    });
    expect(res.status).toBe(200);

    // …and an origin the injected env does NOT allow is still refused, so this is not a blanket
    // opening of the guard.
    const refused = await fetch(`${daemon.url}/api/agents/rescan`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(refused.status).toBe(403);
  });

  it('rejects rather than hanging when a second instance boots on a port already in use (EADDRINUSE)', async () => {
    const dataDirA = makeTempDataDir();
    const daemonA = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: dataDirA, packs: [makePingPack()] });
    daemonsToStop.push(daemonA);
    const fixedPort = Number(new URL(daemonA.url).port);

    const dataDirB = makeTempDataDir();
    await expect(
      createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: dataDirB, packs: [makePingPack()], port: fixedPort }),
    ).rejects.toThrow(`listen EADDRINUSE: address already in use 127.0.0.1:${fixedPort}`);
  });

  it('closes the durable EventLog and propagates the error when rehydrate() fails on a corrupt/unreadable durable history', async () => {
    // Rehydration happens before the HTTP server exists at all, so it has
    // its own dedicated cleanup path (create-local-node-daemon.ts's own
    // comment) distinct from the later bind-failure `failToBind` path
    // exercised by the tests below. `listRunIdsToRestore()` is rehydrate()'s
    // very first call into the EventLog, so failing it deterministically forces
    // that path without needing an actually-corrupt sqlite file on disk.
    const original = SqliteModule.openSqliteEventLog;
    const spy = vi
      .spyOn(SqliteModule, 'openSqliteEventLog')
      .mockImplementation((...args: Parameters<typeof original>) => {
        const real = original(...args);
        return {
          ...real,
          listRunIdsToRestore: vi.fn(async () => {
            throw new Error('corrupt durable history');
          }),
          close: vi.fn(real.close),
        };
      });
    try {
      const dataDir = makeTempDataDir();
      await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] })).rejects.toThrow('corrupt durable history');

      const created = spy.mock.results[0]?.value as ReturnType<typeof original>;
      // The journal is constructed before `rehydrate()` runs, so it's already open and must be
      // closed on this failure path too.
      const createdJournal = spy.mock.results[1]?.value as ReturnType<typeof original>;
      expect(created.close).toHaveBeenCalledTimes(1);
      expect(createdJournal.close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('propagates a synchronous throw from app.listen() (e.g. an out-of-range port) as a rejection', async () => {
    const dataDir = makeTempDataDir();
    // http.Server#listen validates the port range synchronously and throws before ever emitting
    // 'error' — a real, deterministic way to exercise the `try { app.listen(...) } catch` branch
    // (as opposed to EADDRINUSE, which this Node/OS combination reports via the async 'error'
    // event instead, per the other rejection test below).
    await expect(
      createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], port: 70_000 }),
    ).rejects.toThrow(/port/i);
  });

  it('closes the durable EventLog it already opened when app.listen() throws synchronously', async () => {
    const original = SqliteModule.openSqliteEventLog;
    const spy = vi
      .spyOn(SqliteModule, 'openSqliteEventLog')
      .mockImplementation((...args: Parameters<typeof original>) => {
        const real = original(...args);
        return { ...real, close: vi.fn(real.close) };
      });
    try {
      const dataDir = makeTempDataDir();
      await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], port: 70_000 })).rejects.toThrow("options.port should be >= 0 and < 65536. Received type number (70000).");

      const created = spy.mock.results[0]?.value as ReturnType<typeof original>;
      const createdJournal = spy.mock.results[1]?.value as ReturnType<typeof original>;
      expect(created.close).toHaveBeenCalledTimes(1);
      expect(createdJournal.close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects when server.address() somehow resolves to null right as 'listening' fires", async () => {
    // Belt-and-braces branch ported verbatim from the origin daemon (see this module's own
    // comment) — genuinely unreachable via any real bind, since a listening TCP server always has
    // a resolvable AddressInfo. `resolveBoundPort` itself already has full branch coverage in
    // isolation above; this only proves the (trivial, two-line) call site actually routes through
    // it. Spying on the shared `net.Server.prototype.address` (which `http.Server` inherits) is
    // the only way to reach this without faking the entire Express surface.
    const addressSpy = vi.spyOn(net.Server.prototype, 'address').mockReturnValue(null);
    try {
      const dataDir = makeTempDataDir();
      await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] })).rejects.toThrow(
        /failed to resolve listening port/,
      );
    } finally {
      addressSpy.mockRestore();
    }
  });

  it('closes the durable EventLog it already opened when the resolved address is unusable', async () => {
    const addressSpy = vi.spyOn(net.Server.prototype, 'address').mockReturnValue(null);
    const original = SqliteModule.openSqliteEventLog;
    const spy = vi
      .spyOn(SqliteModule, 'openSqliteEventLog')
      .mockImplementation((...args: Parameters<typeof original>) => {
        const real = original(...args);
        return { ...real, close: vi.fn(real.close) };
      });
    try {
      const dataDir = makeTempDataDir();
      await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] })).rejects.toThrow("@jini-ai/server: daemon failed to resolve listening port (address=null)");

      const created = spy.mock.results[0]?.value as ReturnType<typeof original>;
      const createdJournal = spy.mock.results[1]?.value as ReturnType<typeof original>;
      expect(created.close).toHaveBeenCalledTimes(1);
      expect(createdJournal.close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      addressSpy.mockRestore();
    }
  });

  it('closes the durable EventLog it already opened when the port bind itself fails', async () => {
    const dataDirA = makeTempDataDir();
    const daemonA = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: dataDirA, packs: [makePingPack()] });
    daemonsToStop.push(daemonA);
    const fixedPort = Number(new URL(daemonA.url).port);

    const original = SqliteModule.openSqliteEventLog;
    const spy = vi
      .spyOn(SqliteModule, 'openSqliteEventLog')
      .mockImplementation((...args: Parameters<typeof original>) => {
        const real = original(...args);
        return { ...real, close: vi.fn(real.close) };
      });
    try {
      const dataDirB = makeTempDataDir();
      await expect(
        createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: dataDirB, packs: [makePingPack()], port: fixedPort }),
      ).rejects.toThrow(`listen EADDRINUSE: address already in use 127.0.0.1:${fixedPort}`);

      const created = spy.mock.results[0]?.value as ReturnType<typeof original>;
      const createdJournal = spy.mock.results[1]?.value as ReturnType<typeof original>;
      expect(created.close).toHaveBeenCalledTimes(1);
      expect(createdJournal.close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  describe('local daemon-registry discovery record', () => {
    it('boots, publishes and removes discovery using the sidecar object contract', async () => {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
      daemonsToStop.push(daemon);
      const registryPath = resolveDaemonRegistryPath({ dataDir });
      expect(await readLiveDaemonRegistryRecord({ registryPath })).toMatchObject({
        url: daemon.url, pid: process.pid, port: Number(new URL(daemon.url).port),
      });
      await daemon.stop();
      expect(existsSync(registryPath)).toBe(false);
      expect(await readLiveDaemonRegistryRecord({ registryPath })).toBeNull();
    });

    it('writes <dataDir>/daemon.json by default once listening, matching the real bound url/host/port/pid', async () => {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
      daemonsToStop.push(daemon);

      const registryPath = resolveDaemonRegistryPath({ dataDir: dataDir });
      const record = await readLiveDaemonRegistryRecord({ registryPath: registryPath });
      expect(record).toEqual({
        url: daemon.url,
        host: '127.0.0.1',
        port: Number(new URL(daemon.url).port),
        pid: process.pid,
        startedAt: expect.any(String),
      });
    });

    it('the record is written (and readable) before createLocalNodeDaemon resolves — no race for an immediate CLI discovery read', async () => {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
      daemonsToStop.push(daemon);

      // No `await` / retry / `vi.waitFor` here on purpose: the whole point of writing the record
      // before resolving `createLocalNodeDaemon`'s own promise is that it's already there by now.
      const record = await readLiveDaemonRegistryRecord({ registryPath: resolveDaemonRegistryPath({ dataDir: dataDir }) });
      expect(record?.url).toBe(daemon.url);
    });

    it("stop() removes the discovery record — a caller that finished shouldn't be discoverable anymore", async () => {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()] });
      const registryPath = resolveDaemonRegistryPath({ dataDir: dataDir });
      expect(existsSync(registryPath)).toBe(true);

      await daemon.stop();

      expect(existsSync(registryPath)).toBe(false);
    });

    it('honors a custom discoveryFile path instead of the dataDir-derived default', async () => {
      const dataDir = makeTempDataDir();
      const customDir = makeTempDataDir();
      const customPath = join(customDir, 'custom-daemon-record.json');
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], discoveryFile: customPath });
      daemonsToStop.push(daemon);

      expect(existsSync(resolveDaemonRegistryPath({ dataDir: dataDir }))).toBe(false);
      const record = await readLiveDaemonRegistryRecord({ registryPath: customPath });
      expect(record?.url).toBe(daemon.url);
    });

    it('discoveryFile: false disables writing a discovery record entirely', async () => {
      const dataDir = makeTempDataDir();
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], discoveryFile: false });
      daemonsToStop.push(daemon);

      expect(existsSync(resolveDaemonRegistryPath({ dataDir: dataDir }))).toBe(false);
    });

    it('two daemons on one machine (two different dataDirs) each get their own, non-colliding discovery record — the multi-daemon-per-machine case', async () => {
      const dataDirA = makeTempDataDir();
      const dataDirB = makeTempDataDir();
      const daemonA = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: dataDirA, packs: [makePingPack()] });
      daemonsToStop.push(daemonA);
      const daemonB = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: dataDirB, packs: [makePingPack()] });
      daemonsToStop.push(daemonB);

      const recordA = await readLiveDaemonRegistryRecord({ registryPath: resolveDaemonRegistryPath({ dataDir: dataDirA }) });
      const recordB = await readLiveDaemonRegistryRecord({ registryPath: resolveDaemonRegistryPath({ dataDir: dataDirB }) });
      expect(recordA?.url).toBe(daemonA.url);
      expect(recordB?.url).toBe(daemonB.url);
      expect(recordA?.url).not.toBe(recordB?.url);
    });

    it('a discovery-record write failure (e.g. an unwritable dataDir) does not fail daemon boot — best-effort by design', async () => {
      const id = 'ERR-AAAA-BBBB-CCCC-0001';
      const { reporter, entries, reports } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
      const { observability } = createRecordingObservability();
      const dataDir = makeTempDataDir();
      // `writeJsonFile`'s `mkdir(dirname(filePath), { recursive: true })` throws ENOTDIR when an
      // ancestor path segment is a regular file rather than a directory — a deterministic,
      // privilege-independent way to force the write to fail (unlike a chmod-based permission
      // test, which does not actually deny access when tests run as root).
      const blockerFile = join(dataDir, 'blocker');
      writeFileSync(blockerFile, 'not a directory');
      const discoveryFile = join(blockerFile, 'daemon.json');

      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], errors: { reporter, observability }, discoveryFile });
      daemonsToStop.push(daemon);

      expect(existsSync(discoveryFile)).toBe(false);
      const res = await fetch(`${daemon.url}/api/ping`);
      expect(res.status).toBe(200);
      await res.text();
      expect(entries.map(entry => entry.meta?.step)).toEqual(['Publish daemon discovery']);
      expect(reports.map(report => report.context.incidentId)).toEqual([id]);
    });

    it('a discovery-record removal failure during stop() does not fail shutdown — best-effort by design', async () => {
      const removeSpy = vi.spyOn(SidecarModule, 'removeDaemonRegistryRecordIfCurrent').mockRejectedValue(new Error('boom'));
      try {
        const id = 'ERR-AAAA-BBBB-CCCC-0001';
      const { reporter, entries, reports } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
      const { observability } = createRecordingObservability();
      const dataDir = makeTempDataDir();
        const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [makePingPack()], errors: { reporter, observability } });

        await expect(daemon.stop()).resolves.toBeUndefined();
        expect(entries.map(entry => entry.meta?.step)).toEqual(['Remove daemon discovery']);
        expect(reports.map(report => report.context.incidentId)).toEqual([id]);
        expect(removeSpy).toHaveBeenCalledWith({ registryPath: resolveDaemonRegistryPath({ dataDir }), pid: process.pid });
      } finally {
        removeSpy.mockRestore();
      }
    });
  });
});

/** Every durable fixture uses the external host's installed SQLite driver. */
function openSqlite(file: string, settings: Database.Options = {}) { return new Database(file, settings); }

describe('L039a preset option forwarding pins', () => {
  it.each([false, true])('keeps default and host-supplied composition options distinct (%s)', async (supplied) => {
    const composeSpy = vi.spyOn(KernelCompositionModule, 'composeJiniKernel');
    const env: NodeJS.ProcessEnv = {};
    const resolver = () => '/pin/workspace';
    const principal = { id: 'pin-principal' };
    const resolveDelegatedPrincipal = () => principal;
    const onRunStarted = vi.fn<RunStartHandler>();
    const resolveRunInput = vi.fn(() => ({ agentId: 'pin', prompt: 'pin', cwd: '/pin' }));
    const agentDetector = vi.fn(async () => []);
    const toolRegistrations = [{ descriptor: { id: 'pin.tool' }, handler: async () => 'ok', policy: { authorize: () => 'allow' as const } }];
    try {
      const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [], env,
        discoveryFile: false,
        ...(supplied ? { profile: 'agent-core-v1' as const, capabilities: { 'host:exec': true },
          features: { terminal: true }, agentDetector, onRunStarted, resolveRunInput,
          resolveWorkspaceRoot: resolver, resolveDelegatedPrincipal,
          toolRegistrations, agentExecutor: { codexDisablePlugins: false, piGracefulShutdownMs: 0 },
          security: { mode: 'sidecar-strict' as const, tokenEnvVar: 'PIN_TOKEN', exemptPaths: ['/api/pin'] },
        } : {}),
      });
      daemonsToStop.push(daemon);
      const forwarded = composeSpy.mock.calls[0]![0];
      const featureOptions = forwarded.featureOptions!;
      // C64: a per-daemon snapshot of the caller's env plus the bind host; the caller's object stays untouched.
      expect(forwarded.env).toEqual({ JINI_BIND_HOST: '127.0.0.1' });
      expect(env).toEqual({});
      expect(forwarded.profile).toBe(supplied ? 'agent-core-v1' : 'local-daemon-v1');
      expect(featureOptions.runs).toEqual(supplied ? { onRunStarted, resolveRunInput } : {});
      expect(featureOptions.hostTools).toEqual(supplied ? { resolveWorkspaceRoot: resolver } : {});
      expect(featureOptions.terminal).toEqual(supplied ? { resolveWorkspaceRoot: resolver } : {});
      if (supplied) {
        expect(forwarded.capabilities).toEqual({ 'host:exec': true });
        expect(forwarded.features).toEqual({ terminal: true });
        expect(forwarded.toolRegistrations).toBe(toolRegistrations);
        expect(forwarded.agentExecutor).toEqual({ codexDisablePlugins: false, piGracefulShutdownMs: 0 });
        expect(featureOptions.agents!.detector).toBe(agentDetector);
        expect(featureOptions.delegatedToolCalls!.resolvePrincipal).toBe(resolveDelegatedPrincipal);
        expect(forwarded.security).toEqual({ mode: 'sidecar-strict', host: '127.0.0.1', tokenEnvVar: 'PIN_TOKEN', exemptPaths: ['/api/pin'] });
      } else {
        expect(forwarded).not.toHaveProperty('features');
        expect(forwarded).not.toHaveProperty('capabilities');
        expect(forwarded).not.toHaveProperty('toolRegistrations');
        expect(forwarded).not.toHaveProperty('agentExecutor');
        expect(forwarded.featureOptions).not.toHaveProperty('agents');
        expect(forwarded.featureOptions).not.toHaveProperty('delegatedToolCalls');
        expect(forwarded.security).toEqual({ mode: 'jini-local', host: '127.0.0.1' });
      }
    } finally { composeSpy.mockRestore(); }
  });
});

it('forwards the opt-in terminal loader without loading the PTY at boot', async () => {
  const compose = vi.spyOn(KernelCompositionModule, 'composeJiniKernel');
  const loadTerminalSpawnPty = vi.fn(async () => { throw new Error('PTY loaded at boot'); });
  const resolveWorkspaceRoot = () => '/host/workspaces/terminal-fixture';
  try {
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [],
      env: {}, discoveryFile: false, loadTerminalSpawnPty, resolveWorkspaceRoot,
    });
    daemonsToStop.push(daemon);
    expect(compose.mock.calls.map(([options]) => options.featureOptions?.terminal)).toEqual([
      { loadSpawnPty: loadTerminalSpawnPty, resolveWorkspaceRoot },
    ]);
    expect(loadTerminalSpawnPty.mock.calls).toEqual([]);
  } finally {
    compose.mockRestore();
  }
});

it('passes the host-selected auth env names to local kernel security', async () => {
  const compose = vi.spyOn(KernelCompositionModule, 'composeJiniKernel');
  try {
    const daemon = await createLocalNodeDaemon({
      ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, packs: [makePingPack()], discoveryFile: false,
      dataDir: makeTempDataDir(), env: {}, apiToken: { tokenEnvVar: 'HOST_TOKEN', disableEnvVar: 'HOST_DISABLE_AUTH' },
    });
    daemonsToStop.push(daemon);
    // Loopback is exempt from the bearer check, so the observable contract here is the policy passed to the kernel.
    expect(compose.mock.calls.map(([options]) => options.security)).toEqual([{
      mode: 'jini-local', host: '127.0.0.1', apiToken: { tokenEnvVar: 'HOST_TOKEN', disableEnvVar: 'HOST_DISABLE_AUTH' },
    }]);
    expect((await fetch(`${daemon.url}/api/ping`)).status).toBe(200);
  } finally {
    compose.mockRestore();
  }
});

it('handles rejected cleanup after a bind failure without discarding a rejection', async () => {
  const cleanupError = new Error('cleanup failed');
  const discarded: unknown[] = [];
  class ObservedCleanup extends Promise<void> {
    override finally(onfinally?: (() => void) | null): Promise<void> {
      const child = super.finally(onfinally);
      void child.catch(error => { discarded.push(error); });
      return child;
    }
  }
  const original = KernelCompositionModule.composeJiniKernel;
  const composeSpy = vi.spyOn(KernelCompositionModule, 'composeJiniKernel').mockImplementation(async (config) => {
    const kernel = await original(config);
    return { ...kernel, close: () => new ObservedCleanup((_resolve, reject) => {
      void kernel.close().then(() => reject(cleanupError), reject);
    }) };
  });
  try {
    await expect(createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [],
      env: {}, discoveryFile: false, port: -1, profile: 'agent-core-v1',
    })).rejects.toThrow(/port/i);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(discarded).toEqual([]);
  } finally { composeSpy.mockRestore(); }
});

it('forwards host bindings and runs them before constructing caller services', async () => {
  const events: string[] = [];
  const pack = definePack({ name: 'pin-bindings', deps: [], services: () => {
    events.push('services'); return {};
  } });
  const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir: makeTempDataDir(), packs: [pack],
    env: {}, discoveryFile: false, profile: 'agent-core-v1',
    bindings: (bound) => { events.push('bindings'); return bound; },
  });
  daemonsToStop.push(daemon);
  expect(events).toEqual(['bindings', 'services']);
});
